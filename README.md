# auto-handoff-todo

A Claude Code mod for long sessions. When you step away, it **keeps the prompt cache warm for almost
2 hours**: come back within that time and you carry on in the same conversation, still reading it from
the cache. If you stay away longer, it writes a short handoff note of the job while the cache is still
warm, and keeps an index of all your jobs so a fresh session can pick any of them up without reloading
the old conversation. (This assumes Claude Code's 1-hour prompt cache, and the session has to stay
open. Keeping it warm [uses a little of your quota](#it-uses-your-quota).)

An Italian version of this page is in [README.it.md](README.it.md).

<img src="docs/widget-open-job.png" width="356" alt="The desktop widget: your own to-do list above, the open Claude jobs below, one of them expanded">

*The optional Windows widget, shown with made-up data. On top, your own to-dos. Below, the open Claude
jobs, each with what is still left to do. Click a job to see the full status and folder, copy the
sentence that resumes it, open its handoff or remove it from the list.*

## Why: one memory, two computers

This is how the author uses it. Two machines, a Windows desktop and a Linux server, work on the same
jobs, often not at the same time. A Claude Code conversation stays on the machine where it happened, so
the other one knows nothing about it. With the handoff notes in a **private** GitHub repository, both
share one memory:

1. You work on machine A. The mod writes the handoff by itself and a small script pushes it to GitHub.
2. You switch it off or walk away.
3. Later, on machine B, you say "continue job X". Claude pulls the notes, reads that one file and
   carries on, without the old conversation.

The widget shows the same list of open jobs, so you can see what is left before you open Claude Code.
It is also useful on a single computer; the sync is optional. How to set it up:
[Sync between two computers](#sync-between-two-computers).

## Install

Needs Claude Code 2.1.287 or later. At the prompt of a terminal session:

```
/plugin install auto-handoff-todo --marketplace Furia7chef/auto-handoff-todo
```

From a shell:

```
claude plugin install auto-handoff-todo --marketplace Furia7chef/auto-handoff-todo
```

Then add this to your `~/.claude/CLAUDE.md`, so that "continue job X" works (change the path if you
change the folder):

```markdown
## Handoffs
When I say "continue job X", read `~/claude-handoffs/INDEX.md`, pick the matching line and read
**only** that file, with the Read tool. Then check the real state (files, git) before acting.
Do not search old conversations if a handoff exists. If more lines match, ask me which one.
```

## What it does

| When | What happens |
|---|---|
| 55 idle minutes | A tiny request re-reads the session's cache, so it does not expire (nothing appears in the chat) |
| 55 more idle minutes | The session writes its handoff |
| While you work | After a reply, if 30 minutes have passed since the last save, it saves quietly |
| `/auto-handoff [what the next session is for]` | Writes the handoff now |
| The cache turns out to be short (5 minutes) | It stops warming it and writes the handoff right away |

Quick jobs (fewer than 5 prompts **and** less than 15 minutes of work) are ignored by the timers.
Timers only run while the session is open: if you close it, nothing more is written. The periodic
save is there for that.

## It uses your quota

Every cache check and every handoff is a real model request on your session. With a large context
this is not free. The idea is that resuming from a short note costs much less than reloading a long
conversation, but whether it pays off depends on how you work. The timings assume a 1-hour prompt cache.

## Privacy and permissions

Mods run with your user's permissions, without a sandbox. Read the code before installing: it is
two short files in `hooks/`. The mod:

- **Writes** `INDEX.md` and one `<job>.md` per job in the handoff folder. `INDEX.md` is managed by
  the mod: only the job lines are kept when it is rewritten.
- **Reads** that index, and the `HOME` / `USERPROFILE` environment variables.
- **Looks at** the paths read with Read and the commands run with Bash, only to notice which handoff
  you resumed. It keeps the job's name, not the path or the command.
- **Sends** nothing anywhere except the model requests of your own Claude Code session.
- **Runs no program** unless you set `afterSaveScript`.

Handoff notes can contain private details of your work. The model is asked to leave out passwords
and tokens, but **nothing checks or filters the result**. Check the notes before you sync or share
the folder, and never put it in a public repository.

## Options

You are asked for these at install time, and can change them later in `/config`.

| Option | Default | Meaning |
|---|---|---|
| `handoffDir` | `~/claude-handoffs` | Where the notes are saved |
| `keepCacheWarm` | on | Off: no cache check, the handoff is written at the first 55-minute mark |
| `periodicSaveMinutes` | `30` | `0` turns the periodic save off |
| `afterSaveScript` | empty | A bash script run after each save as `bash <script> <folder>`, for example your own backup. It runs with your permissions |

## Desktop widget (Windows, optional)

`widget/` is a small sticky note for your desktop. It lists your open jobs, showing what is still left
(the status after the first `;`), next to a to-do list of your own. It works without the mod too, as
long as something writes `INDEX.md` in the format below.

Jobs are colored by age: up to 2 days, up to a week, older. The `◐` button switches between four
themes: Warm, Cyberpunk, RGB and Signal.

![The widget in its four themes: Warm, Cyberpunk, RGB and Signal](docs/widget-themes.png)

It needs Python 3.10 or later, [pywebview](https://pywebview.flowrl.com/) and the Microsoft Edge
WebView2 runtime. Clone this repository (installing the mod does not start the widget), then:

```
pip install pywebview
pythonw widget/widget.pyw
```

To start it with Windows, press Win+R, type `shell:startup` and put a shortcut to `widget.pyw` there.
The widget has no taskbar icon: after hiding it with `–`, launch it again to bring it back.

- **Copy "continue job"** copies the sentence to paste into Claude Code.
- **Remove from list** hides a job. It comes back if its line gets a newer date (the mod writes dates
  without the time, so an update on the same day does not bring it back).
- A job whose status says `nothing open` is not shown.

Settings are optional. Copy `widget/config.example.json` to `widget/config.json`:

| Key | Default | Meaning |
|---|---|---|
| `handoffDir` | `~/claude-handoffs` | Use the same folder as the mod |
| `todoFile` | `~/claude-todo.md` | Your to-do list and the hidden jobs. Created at the first change |
| `syncScript` | empty | Empty = nothing is run. A bash script (Git for Windows), run as `bash <script> pull` at start, every 10 minutes and on refresh, and `bash <script> push` after your changes |

The widget never changes `INDEX.md` or the handoff files. It **rewrites the whole `todoFile`**, so give
it a file of its own: other text is not kept (a file it did not create is copied to `.bak` before the
first rewrite). Done items are dropped after 60 days. The page loads its theme fonts from Google Fonts,
so your IP address reaches Google; delete the three `<link>` lines in `widget/page.html` to stay
offline, and system fonts are used instead.

## Sync between two computers

The notes travel through git; nothing is synced unless you set this up. You need git on both machines
(on Windows, Git for Windows), signed in so that it can push without asking for a password.

1. Create a **private** repository on GitHub and clone it to `~/claude-sync` on both machines. Do this
   first commit on one of them, before cloning the other:

   ```bash
   cd ~/claude-sync
   mkdir -p handoffs
   printf 'handoffs/INDEX.md merge=union\ntodo.md merge=union\n' > .gitattributes
   git add -A && git commit -m "start" && git push -u origin HEAD
   ```

   `merge=union` keeps the lines of both machines when both changed the list. Now and then this leaves
   a line twice, or brings a finished to-do back. The widget shows each job once, and the mod removes
   the extra lines of a job the next time it saves that job.

2. Save this as `~/claude-sync.sh` on both machines:

   ```bash
   #!/usr/bin/env bash
   # "pull" only brings the notes in. Anything else (the mod passes the folder) also pushes.
   cd "$HOME/claude-sync" || exit 1
   git add -A
   git diff --cached --quiet || git commit -qm "handoff update" || exit 1
   git pull -q --rebase || { git rebase --abort 2>/dev/null; exit 1; }
   [ "$1" = pull ] || git push -q
   ```

3. Mod options: `handoffDir` = `~/claude-sync/handoffs`, `afterSaveScript` = `~/claude-sync.sh`.

4. Widget, if you use it, in `config.json`:

   ```json
   {
     "handoffDir": "~/claude-sync/handoffs",
     "todoFile": "~/claude-sync/todo.md",
     "syncScript": "~/claude-sync.sh"
   }
   ```

5. The mod only pushes after a save, so pull before resuming. In `~/.claude/CLAUDE.md` on both
   machines, use this instead of the block under [Install](#install):

   ```markdown
   ## Handoffs
   When I say "continue job X", first run `bash ~/claude-sync.sh pull`. Then read
   `~/claude-sync/handoffs/INDEX.md`, pick the matching line and read **only** that file, with the
   Read tool. Then check the real state (files, git) before acting. If more lines match, ask me which one.
   ```

A script that fails does so silently. If the other machine does not see a job, run
`bash ~/claude-sync.sh` by hand and read the error. If both machines changed the same note before
syncing, the script keeps your local text and every sync fails until you merge them by hand
(`git pull --rebase` in `~/claude-sync`). The notes carry the knowledge of a job, not its
files: your code travels the way it did before, and folder paths can differ between the two machines.

## Index format

Other tools can read `INDEX.md`. One line per job, newest first:

```
- [Title](job-name.md) — 2026-11-10 · ~/code/my-app — what is done; what is left
```

The part after the date and folder is the status. A finished job says `nothing open`. The model
writes these lines, so a tool reading them should cope with a line that does not follow the format.

## Development

```
claude plugin validate .
claude plugin test .
python -m unittest discover widget
```

The mod API is young and can change between Claude Code releases.

## License

MIT
