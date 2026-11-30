"""Tests for the file logic. Run: python -m unittest discover widget"""

import importlib.util
import re
import tempfile
import unittest
from datetime import date
from importlib.machinery import SourceFileLoader
from pathlib import Path

HERE = Path(__file__).resolve().parent
_loader = SourceFileLoader("widget", str(HERE / "widget.pyw"))
widget = importlib.util.module_from_spec(importlib.util.spec_from_loader("widget", _loader))
_loader.exec_module(widget)


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        widget.configure({"handoffDir": str(self.dir), "todoFile": str(self.dir / "todo.md"), "syncScript": ""})
        self.api = widget.Api()

    def index(self, *lines):
        widget.INDEX.write_text("# Handoff index\n\n" + "\n".join(lines) + "\n", encoding="utf-8")


class Jobs(Base):
    def test_nothing_there_yet(self):
        d = self.api.data()
        self.assertEqual((d["jobs"], d["mine"], d["done"]), ([], [], []))
        self.assertFalse(widget.TODO.exists(), "reading must not create files")

    def test_line_format(self):
        self.index("- [Shop](shop.md) — 2026-11-10 · ~/code/shop — layout done; mobile left")
        (job,) = self.api.data()["jobs"]
        self.assertEqual(job["title"], "Shop")
        self.assertEqual(job["where"], "~/code/shop")
        self.assertEqual(job["left"], "mobile left")

    def test_lines_that_do_not_follow_the_format(self):
        self.index(
            "- [No folder](a.md) — 2026-11-10 — just a status",
            "- [No status](b.md) — 2026-11-10",
            "- [Closed](c.md) — 2026-11-10 — Nothing open",
            "- [Twice](a.md) — 2026-11-01 — older copy",
            "free text",
        )
        jobs = {j["file"]: j for j in self.api.data()["jobs"]}
        self.assertEqual(sorted(jobs), ["a.md", "b.md"])
        self.assertEqual(jobs["a.md"]["left"], "just a status")
        self.assertEqual(jobs["b.md"]["date"], "2026-11-10")

    def test_hidden_job_comes_back_with_a_newer_date(self):
        self.index("- [Shop](shop.md) — 2026-11-10 — a; b")
        self.assertEqual(self.api.hide_job("shop.md", "2026-11-10")["jobs"], [])
        self.index("- [Shop](shop.md) — 2026-11-11 — a; c")
        self.assertEqual(len(self.api.data()["jobs"]), 1)

    def test_the_index_is_never_modified(self):
        self.index("- [Shop](shop.md) — 2026-11-10 — a; b")
        before = widget.INDEX.read_bytes()
        self.api.add("x")
        self.api.hide_job("shop.md", "2026-11-10")
        self.assertEqual(widget.INDEX.read_bytes(), before)


class Todo(Base):
    def test_add_edit_check_reopen_delete(self):
        self.api.add("  buy   milk ")
        self.assertEqual(self.api.edit("buy milk", "buy bread")["mine"], ["buy bread"])
        d = self.api.check("buy bread")
        self.assertEqual(d["done"], [{"text": "buy bread", "date": date.today().isoformat()}])
        self.assertEqual(self.api.reopen("buy bread")["mine"], ["buy bread"])
        self.assertEqual(self.api.delete("buy bread")["mine"], [])

    def test_a_foreign_file_is_backed_up_before_the_first_rewrite(self):
        widget.TODO.write_text("# My notes\n\nimportant text\n- one\n", encoding="utf-8")
        self.api.add("two")
        self.api.add("three")
        self.assertEqual(self.api.data()["mine"], ["one", "two", "three"])
        backup = widget.TODO.with_name("todo.md.bak").read_text(encoding="utf-8")
        self.assertIn("important text", backup)


class Settings(unittest.TestCase):
    def test_config_is_optional_and_tolerant(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "config.json"
            self.assertEqual(widget.load_config(p), widget.DEFAULTS)
            p.write_text('{"handoffDir": "~/x", "syncScript": 3, "other": "y"}', encoding="utf-8-sig")
            self.assertEqual(widget.load_config(p), {**widget.DEFAULTS, "handoffDir": "~/x"})
            p.write_text("[1]", encoding="utf-8")
            self.assertEqual(widget.load_config(p), widget.DEFAULTS)


class Page(unittest.TestCase):
    def test_the_page_only_calls_methods_that_exist(self):
        page = (HERE / "page.html").read_text(encoding="utf-8")
        called = set(re.findall(r"\bapi\.([a-z_]+)\b", page))
        self.assertTrue(called)
        self.assertEqual({c for c in called if not hasattr(widget.Api, c)}, set())

    def test_every_id_used_by_the_script_exists(self):
        page = (HERE / "page.html").read_text(encoding="utf-8")
        used = set(re.findall(r'\$\("([\w-]+)"\)', page))
        self.assertEqual(used - set(re.findall(r'id="([\w-]+)"', page)), set())


if __name__ == "__main__":
    unittest.main()
