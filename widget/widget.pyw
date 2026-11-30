"""Handoff To-Do: a Windows desktop sticky note for your Claude Code handoffs.

Two lists:
  - "Claude jobs": read from INDEX.md in the handoff folder (never modified)
  - "My list": your own to-dos, saved in a Markdown file

Settings are optional: copy config.example.json to config.json, next to this file.
"""

import ctypes
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from datetime import date, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
CONFIG = HERE / "config.json"
STATE = HERE / "state.json"  # window position and size

DEFAULTS = {
    "handoffDir": "~/claude-handoffs",
    "todoFile": "~/claude-todo.md",
    "syncScript": "",  # empty = nothing is run
}

TITLE = "Handoff To-Do"
MUTEX = "ClaudeHandoffToDoWidget"
SYNC_EVERY = 10 * 60  # seconds
PUSH_DELAY = 15  # seconds after the last change
DONE_SHOWN_DAYS = 7
DONE_KEPT_DAYS = 60

log = logging.getLogger("handoff-todo")


def load_config(path=CONFIG):
    cfg = dict(DEFAULTS)
    try:
        user = json.loads(path.read_text(encoding="utf-8-sig"))
        cfg.update({k: v for k, v in user.items() if k in DEFAULTS and isinstance(v, str)})
    except FileNotFoundError:
        pass
    except (OSError, ValueError, AttributeError) as e:
        log.warning("config.json ignored: %s", e)
    return cfg


def expand(p):
    return Path(os.path.expandvars(os.path.expanduser(p.strip())))


def configure(cfg):
    global INDEX, TODO, SYNC_SCRIPT
    INDEX = expand(cfg["handoffDir"] or DEFAULTS["handoffDir"]) / "INDEX.md"
    TODO = expand(cfg["todoFile"] or DEFAULTS["todoFile"])
    SYNC_SCRIPT = expand(cfg["syncScript"]) if cfg["syncScript"].strip() else None


configure(DEFAULTS)

HEADER = """# To-do

<!-- Managed by the Handoff To-Do widget, which rewrites this whole file: other text is not kept.
     One item per line: "- [ ] text" under "To do", "- [x] text · yyyy-mm-dd" under "Done".
     "Hidden jobs" = handoffs removed from the widget: "- file.md date". -->
"""

lock = threading.RLock()  # file reads and writes
sync_lock = threading.Lock()  # one sync at a time


# ---------------------------------------------------------------- to-do file

def read_todo():
    """Returns (todo, done, hidden). done = [(text, date)], hidden = set of (file, date)."""
    todo, done, hidden = [], [], set()
    if not TODO.exists():
        return todo, done, hidden
    section = "todo"
    for line in TODO.read_text(encoding="utf-8-sig").splitlines():
        s = line.strip()
        if s.startswith("## "):
            name = s[3:].strip().lower()
            if name.startswith("done"):
                section = "done"
            elif name.startswith("hidden"):
                section = "hidden"
            else:
                section = "todo"
            continue
        if section == "hidden":
            m = re.match(r"^[-*]\s+(\S+\.md)\s+(\S+)", s)
            if m:
                hidden.add((m.group(1), m.group(2)))
            continue
        m = re.match(r"^[-*]\s+\[( |x|X)\]\s+(.+)$", s)
        if not m:
            plain = re.match(r"^[-*]\s+(.+)$", s)  # item written without a checkbox
            if plain and section == "todo":
                todo.append(plain.group(1).strip())
            continue
        checked, text = m.group(1).lower() == "x", m.group(2).strip()
        if checked or section == "done":
            d = ""
            md = re.match(r"^(.*?)\s+·\s+(\d{4}-\d{2}-\d{2})$", text)
            if md:
                text, d = md.group(1).strip(), md.group(2)
            done.append((text, d or today()))
        else:
            todo.append(text)
    return todo, done, hidden


def write_todo(todo, done, hidden):
    oldest = date.today().toordinal() - DONE_KEPT_DAYS
    done = [(t, d) for t, d in done if ordinal(d) >= oldest]
    lines = [HEADER, "## To do", ""]
    lines += [f"- [ ] {t}" for t in todo]
    lines += ["", "## Done", ""]
    lines += [f"- [x] {t} · {d}" for t, d in done]
    lines += ["", "## Hidden jobs", ""]
    lines += [f"- {f} {d}" for f, d in sorted(hidden)]
    TODO.parent.mkdir(parents=True, exist_ok=True)
    # a file written by someone else is copied aside once, before the first rewrite
    if TODO.exists() and "Managed by the Handoff To-Do widget" not in TODO.read_text(encoding="utf-8-sig"):
        backup = TODO.with_name(TODO.name + ".bak")
        if not backup.exists():
            shutil.copy2(TODO, backup)
    TODO.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    push_soon()


def today():
    return date.today().isoformat()


def ordinal(d):
    """Day number of a yyyy-mm-dd (or dd/mm/yyyy) date; today if it cannot be read."""
    for fmt in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(d[:10], fmt).date().toordinal()
        except ValueError:
            pass
    return date.today().toordinal()


# ---------------------------------------------------------------- handoffs

INDEX_LINE = re.compile(r"^-\s+\[(.+?)\]\(([^)]+\.md)\)\s+—\s+(.+)$")


def read_jobs(hidden):
    jobs, seen = [], set()
    if not INDEX.exists():
        return jobs
    for line in INDEX.read_text(encoding="utf-8-sig", errors="replace").splitlines():
        m = INDEX_LINE.match(line.strip())
        if not m:
            continue
        title, file, rest = m.groups()
        if file in seen:  # after a merge the index can hold two lines for one job
            continue
        seen.add(file)
        meta, sep, status = rest.partition(" — ")
        if not sep:  # a line without a status
            status = ""
        when, _, where = meta.partition(" · ")
        when = when.strip()
        if "nothing open" in status.lower() or (file, when) in hidden:
            continue
        parts = [p.strip() for p in status.split(";") if p.strip()]
        left = "; ".join(parts[1:]) if len(parts) > 1 else status.strip()
        jobs.append({
            "title": title.strip(),
            "file": file,
            "date": when,
            "days": date.today().toordinal() - ordinal(when),
            "where": where.strip(),
            "status": status.strip(),
            "left": left,
        })
    jobs.sort(key=lambda j: j["days"])
    return jobs


# ---------------------------------------------------------------- optional sync

_push_timer = None


def find_bash():
    # Git Bash first: on Windows a plain "bash" in PATH can be the WSL one
    git_bash = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Git" / "bin" / "bash.exe"
    return str(git_bash) if git_bash.exists() else shutil.which("bash")


def sync(action):
    """Runs `bash <syncScript> pull|push`, only if a script is configured."""
    if not SYNC_SCRIPT:
        return
    bash = find_bash()
    if not (bash and SYNC_SCRIPT.exists()):
        log.warning("sync %s skipped: bash or script not found", action)
        return
    with sync_lock:
        try:
            r = subprocess.run(
                [bash, SYNC_SCRIPT.as_posix(), action],
                timeout=60,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                capture_output=True,
            )
            if r.returncode:
                log.warning("sync %s: exit code %s", action, r.returncode)
        except Exception as e:  # noqa: BLE001
            log.warning("sync %s: %s", action, e)


def push_soon():
    global _push_timer
    if not SYNC_SCRIPT:
        return
    if _push_timer:
        _push_timer.cancel()
    _push_timer = threading.Timer(PUSH_DELAY, sync, args=("push",))
    _push_timer.daemon = True
    _push_timer.start()


def pull_loop():
    while True:
        sync("pull")
        time.sleep(SYNC_EVERY)


# ---------------------------------------------------------------- bridge to the page

class Api:
    def data(self):
        with lock:
            todo, done, hidden = read_todo()
            since = date.today().toordinal() - DONE_SHOWN_DAYS
            recent = [{"text": t, "date": d} for t, d in reversed(done) if ordinal(d) >= since]
            return {"jobs": read_jobs(hidden), "mine": todo, "done": recent, "version": version()}

    def version(self):
        return version()

    def add(self, text):
        text = " ".join(str(text).split())
        if not text:
            return self.data()
        with lock:
            todo, done, hidden = read_todo()
            todo.append(text)
            write_todo(todo, done, hidden)
        return self.data()

    def check(self, text):
        with lock:
            todo, done, hidden = read_todo()
            if text in todo:
                todo.remove(text)
                done.append((text, today()))
                write_todo(todo, done, hidden)
        return self.data()

    def reopen(self, text):
        with lock:
            todo, done, hidden = read_todo()
            for i in range(len(done) - 1, -1, -1):
                if done[i][0] == text:
                    del done[i]
                    todo.append(text)
                    write_todo(todo, done, hidden)
                    break
        return self.data()

    def delete(self, text):
        with lock:
            todo, done, hidden = read_todo()
            if text in todo:
                todo.remove(text)
                write_todo(todo, done, hidden)
        return self.data()

    def edit(self, old, new):
        new = " ".join(str(new).split())
        with lock:
            todo, done, hidden = read_todo()
            if old in todo and new:
                todo[todo.index(old)] = new
                write_todo(todo, done, hidden)
        return self.data()

    def hide_job(self, file, when):
        with lock:
            todo, done, hidden = read_todo()
            hidden.add((file, when))
            write_todo(todo, done, hidden)
        return self.data()

    def open_handoff(self, file):
        p = INDEX.parent / Path(file).name
        if p.suffix == ".md" and p.exists():
            os.startfile(str(p))

    def refresh(self):
        sync("pull")
        return self.data()

    def close(self):
        save_position()
        if _push_timer and _push_timer.is_alive():
            _push_timer.cancel()
            sync("push")
        window.destroy()

    def hide(self):
        # with no taskbar icon a minimized window would end up in a corner of the screen:
        # hide it instead, and launching the widget again brings it back
        save_position()
        hwnd = find_window()
        if hwnd:
            ctypes.windll.user32.ShowWindow(hwnd, 0)  # SW_HIDE

    # --- resize handles (a frameless window has none of its own)
    def geometry(self):
        return geometry()

    def resize(self, x, y, w, h):
        hwnd = find_window()
        if not hwnd:
            return
        w, h = max(280, int(w)), max(300, int(h))
        # SWP_NOZORDER | SWP_NOACTIVATE: size and position in one step, no flicker
        ctypes.windll.user32.SetWindowPos(hwnd, 0, int(x), int(y), w, h, 0x0004 | 0x0010)

    def resize_end(self):
        save_position()


def version():
    """Changes when one of the two files changes: the page then reloads itself."""
    v = []
    for p in (INDEX, TODO):
        try:
            v.append(p.stat().st_mtime_ns)
        except OSError:
            v.append(0)
    return f"{v[0]}-{v[1]}"


# ---------------------------------------------------------------- window

window = None


def load_state():
    try:
        s = json.loads(STATE.read_text(encoding="utf-8"))
        if s["x"] > -10000 and s["y"] > -10000 and s["w"] >= 200:
            return s
    except (OSError, ValueError, KeyError):
        pass
    # first run: top right of the main screen, almost as tall as the screen
    width = ctypes.windll.user32.GetSystemMetrics(0)
    height = ctypes.windll.user32.GetSystemMetrics(1)
    return {"x": max(0, width - 400), "y": 40, "w": 360, "h": max(640, height - 120)}


class RECT(ctypes.Structure):
    _fields_ = [("l", ctypes.c_long), ("t", ctypes.c_long), ("r", ctypes.c_long), ("b", ctypes.c_long)]


_hwnd = None


def find_window():
    global _hwnd
    if not _hwnd or not ctypes.windll.user32.IsWindow(_hwnd):
        _hwnd = ctypes.windll.user32.FindWindowW(None, TITLE)
    return _hwnd


def geometry():
    """Real position and size of the window, in screen pixels."""
    hwnd = find_window()
    if hwnd:
        r = RECT()
        ctypes.windll.user32.GetWindowRect(hwnd, ctypes.byref(r))
        return {"x": r.l, "y": r.t, "w": r.r - r.l, "h": r.b - r.t}
    return {"x": window.x, "y": window.y, "w": window.width, "h": window.height}


GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x80  # "tool" window: no taskbar icon, not in Alt+Tab
WS_EX_APPWINDOW = 0x40000


def remove_from_taskbar():
    hwnd = find_window()
    if not hwnd:
        return
    u = ctypes.windll.user32
    u.GetWindowLongPtrW.restype = ctypes.c_ssize_t
    u.GetWindowLongPtrW.argtypes = [ctypes.c_void_p, ctypes.c_int]
    u.SetWindowLongPtrW.restype = ctypes.c_ssize_t
    u.SetWindowLongPtrW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_ssize_t]
    style = u.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
    new = (style | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW
    if new == style:
        return
    # the taskbar notices the change only if the window disappears and comes back
    u.ShowWindow(hwnd, 0)  # SW_HIDE
    u.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new)
    u.ShowWindow(hwnd, 4)  # SW_SHOWNOACTIVATE


def show_running_copy():
    """A second launch brings the first window back."""
    hwnd = ctypes.windll.user32.FindWindowW(None, TITLE)
    if hwnd:
        ctypes.windll.user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        ctypes.windll.user32.ShowWindow(hwnd, 5)  # SW_SHOW
        ctypes.windll.user32.SetForegroundWindow(hwnd)


def save_position():
    g = geometry()
    # a minimized window is moved to -32000: do not remember that
    if g["x"] <= -10000 or g["y"] <= -10000 or g["w"] < 200:
        return
    try:
        STATE.write_text(json.dumps(g), encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        log.warning("position: %s", e)


def single_instance():
    ctypes.windll.kernel32.CreateMutexW(None, False, MUTEX)
    return ctypes.windll.kernel32.GetLastError() != 183  # 183 = already exists


def main():
    global window
    import webview  # here, so the file logic can be tested without pywebview

    logging.basicConfig(
        filename=HERE / "widget.log",
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        encoding="utf-8",
    )
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:  # noqa: BLE001
        pass
    if not single_instance():
        show_running_copy()
        return
    configure(load_config())
    s = load_state()
    window = webview.create_window(
        TITLE,
        url=str(HERE / "page.html"),
        js_api=Api(),
        x=s["x"], y=s["y"], width=s["w"], height=s["h"],
        min_size=(280, 300),
        frameless=True,
        easy_drag=False,
        resizable=True,
        background_color="#1d1915",
    )

    # pywebview subtracts a border that a frameless window does not have: as soon as it is
    # visible, restore the exact position and size, or it shrinks at every launch
    def on_shown(*a):
        Api().resize(s["x"], s["y"], s["w"], s["h"])
        remove_from_taskbar()

    window.events.shown += on_shown
    window.events.moved += lambda *a: save_position()
    window.events.resized += lambda *a: save_position()
    if SYNC_SCRIPT:
        threading.Thread(target=pull_loop, daemon=True).start()
    webview.start(private_mode=False, storage_path=str(HERE / ".webview"))


if __name__ == "__main__":
    main()
