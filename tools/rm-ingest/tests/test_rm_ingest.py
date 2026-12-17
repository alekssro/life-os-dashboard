"""Tests for rm_ingest. Run:  python -m unittest discover -s tools/rm-ingest/tests -v

The full-flow tests stub only the page renderer (and use fake Ollama / Life OS
HTTP servers and a fake `ssh`). Set RM_SAMPLE_RM=/path/to/page.rm (and have
`rmc` + `cairosvg` installed) to also run the real rendering test.
"""
import datetime as dt
import io
import json
import os
import stat
import sys
import tarfile
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rm_ingest as rm  # noqa: E402

DOC = "11111111-aaaa-4aaa-8aaa-111111111111"
PDF = "22222222-bbbb-4bbb-8bbb-222222222222"
TRASHED = "33333333-cccc-4ccc-8ccc-333333333333"
FOLDER = "44444444-dddd-4ddd-8ddd-444444444444"
P1, P2 = "aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002"


def make_xochitl(root: Path, page_bytes=(b"page-one-v1", b"page-two-v1"), last_modified="1000"):
    root.mkdir(parents=True, exist_ok=True)

    def meta(uuid, name, typ="DocumentType", parent="", deleted=False, lm=last_modified):
        (root / f"{uuid}.metadata").write_text(json.dumps(
            {"visibleName": name, "type": typ, "parent": parent, "deleted": deleted, "lastModified": lm}))

    meta(FOLDER, "Diario", typ="CollectionType")
    meta(DOC, "Reunión proveedor", parent=FOLDER)
    meta(PDF, "Manual", parent=FOLDER)
    meta(TRASHED, "Borrado", parent="trash")
    # cPages deliberately out of order: idx.value defines the reading order
    (root / f"{DOC}.content").write_text(json.dumps({"fileType": "notebook", "cPages": {"pages": [
        {"id": P2, "idx": {"value": "ba"}}, {"id": P1, "idx": {"value": "aa"}}]}}))
    (root / f"{PDF}.content").write_text(json.dumps({"fileType": "pdf", "pages": ["x"]}))
    (root / f"{TRASHED}.content").write_text(json.dumps({"fileType": "notebook", "pages": ["y"]}))
    (root / DOC).mkdir(exist_ok=True)
    for pid, data in zip((P1, P2), page_bytes):
        (root / DOC / f"{pid}.rm").write_bytes(data)


class FakeServers:
    """Ollama + Life OS on localhost."""

    def __init__(self):
        self.ollama_calls, self.lifeos_calls = [], []
        self.lifeos_up = True
        outer = self

        class OllamaH(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.ollama_calls.append(body)
                n = len(outer.ollama_calls)
                page = {"title": "Reunión proveedor" if n == 1 else "", "transcription": f"texto página {n}",
                        "summary": f"resumen {n}", "tags": ["Proveedor", "Compras ES"],
                        "actions": [
                            {"kind": "task", "text": "Pedir presupuesto", "date": "2026-12-20", "confidence": 0.9},
                            {"kind": "event", "text": "Dentista", "date": "20/12/2026", "time": "10:00"},
                            {"kind": "idea", "text": "descartada"},
                        ]}
                out = json.dumps({"message": {"content": json.dumps(page)}}).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
                self.wfile.write(out)

        class LifeH(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.lifeos_calls.append((self.path, self.headers.get("Authorization"), body))
                code = 200 if outer.lifeos_up else 503
                out = json.dumps({"success": True, "created": len(body["actions"]), "skipped": 0}).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers()
                self.wfile.write(out)

        self.o = HTTPServer(("127.0.0.1", 0), OllamaH)
        self.l = HTTPServer(("127.0.0.1", 0), LifeH)
        for s in (self.o, self.l):
            threading.Thread(target=s.serve_forever, daemon=True).start()
        self.ollama_url = f"http://127.0.0.1:{self.o.server_port}"
        self.lifeos_url = f"http://127.0.0.1:{self.l.server_port}"

    def close(self):
        for s in (self.o, self.l):
            s.shutdown(); s.server_close()


def fake_render(cfg, rm_file, out_png):
    out_png.write_bytes(b"\x89PNG fake " + rm_file.read_bytes())
    return True


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.src = self.tmp / "xochitl"
        make_xochitl(self.src)
        self.srv = FakeServers()
        self.cfg = rm.Config(vault_dir=self.tmp / "vault", cache_dir=self.tmp / "cache",
                             ollama_url=self.srv.ollama_url, lifeos_url=self.srv.lifeos_url, lifeos_key="k3y",
                             folder="Diario")
        p = mock.patch.object(rm, "render_png", fake_render); p.start(); self.addCleanup(p.stop)
        self.addCleanup(self.srv.close)

    def run_once(self, **kw):
        return rm.run(self.cfg, kw.get("source_dir", self.src), False, kw.get("dry_run", False), 0)

    def notes(self):
        d = self.cfg.vault_dir / self.cfg.notes_subdir
        return sorted(d.glob("*.md")) if d.exists() else []


class ScanTests(unittest.TestCase):
    def test_filters_and_order(self):
        tmp = Path(tempfile.mkdtemp()); make_xochitl(tmp)
        nbs = rm.scan_notebooks(tmp)
        self.assertEqual([n.uuid for n in nbs], [DOC])  # no pdf, no trash, no folder entry
        self.assertEqual(nbs[0].pages, [P1, P2])  # idx order, not array order
        self.assertEqual(nbs[0].path, ["Diario"])
        self.assertEqual(nbs[0].last_modified, 1000)
        self.assertTrue(rm.in_folder(nbs[0], "diario"))
        self.assertFalse(rm.in_folder(nbs[0], "Otra"))
        self.assertTrue(rm.in_folder(nbs[0], ""))

    def test_old_pages_format(self):
        self.assertEqual(rm._page_ids({"pages": ["a", "b"]}), ["a", "b"])
        self.assertEqual(rm._page_ids({"cPages": {"pages": [{"id": "a", "deleted": {"value": 1}}, {"id": "b"}]}}), ["b"])


class CleanTests(unittest.TestCase):
    def test_clean_page_drops_garbage(self):
        out = rm.clean_page({"title": " T ", "tags": ["Compras ES", "ok!"], "actions": [
            {"kind": "task", "text": "a", "date": "2026-12-20", "time": "9:00", "confidence": 5},
            {"kind": "idea", "text": "x"}, {"kind": "task", "text": " "}, "str",
            {"kind": "event", "text": "b", "date": "20/12/2026", "time": "99:99"}]})
        self.assertIsNone(out["actions"][1]["time"])
        self.assertEqual(out["tags"], ["compras-es", "ok"])
        self.assertEqual([a["text"] for a in out["actions"]], ["a", "b"])
        self.assertEqual(out["actions"][0]["time"], "09:00")   # padded to HH:MM
        self.assertEqual(out["actions"][0]["confidence"], None)
        self.assertEqual(out["actions"][1]["date"], None)      # dd/mm/yyyy refused

    def test_merge_dedups_actions(self):
        a = {"kind": "task", "text": "Pedir", "date": None, "time": None, "endTime": None, "location": None, "confidence": None}
        m = rm.merge_pages([{"title": "", "summary": "s1", "transcription": "t1", "tags": ["x"], "actions": [a]},
                            {"title": "T", "summary": "s2", "transcription": "t2", "tags": ["x", "y"], "actions": [dict(a, text="pedir")]}])
        self.assertEqual(len(m["actions"]), 1); self.assertEqual(m["title"], "T"); self.assertEqual(m["tags"], ["x", "y"])

    def test_slugify(self):
        self.assertEqual(rm.slugify("Reunión: proveedor / ñandú"), "reunion-proveedor-nandu")
        self.assertEqual(rm.slugify("???"), "nota")


class FlowTests(Base):
    def test_full_flow(self):
        self.run_once()
        notes = self.notes()
        self.assertEqual(len(notes), 1)
        text = notes[0].read_text()
        self.assertIn("source: remarkable", text)
        self.assertIn("tags: [journal-rm, proveedor, compras-es]", text)
        self.assertIn("texto página 1", text); self.assertIn("texto página 2", text)
        self.assertLess(text.index("texto página 1"), text.index("texto página 2"))
        self.assertEqual(text.count("![[assets/"), 2)
        self.assertEqual(len(list((self.cfg.vault_dir / "Journal-RM" / "assets").glob("*.png"))), 2)
        # vision request carries the image and a JSON schema
        call = self.srv.ollama_calls[0]
        self.assertIn("images", call["messages"][0]); self.assertIn("properties", call["format"])
        # one POST, auth header, only valid actions, deduped across the 2 pages
        self.assertEqual(len(self.srv.lifeos_calls), 1)
        path, auth, body = self.srv.lifeos_calls[0]
        self.assertEqual((path, auth), ("/api/ingest/notes", "Bearer k3y"))
        self.assertEqual([a["kind"] for a in body["actions"]], ["task", "event"])
        self.assertEqual(body["notePath"], f"Journal-RM/{notes[0].name}")
        self.assertTrue(body["sourceId"].startswith("rm-11111111-"))
        state = json.loads((self.cfg.cache_dir / "state.json").read_text())
        self.assertEqual(state["pending"], {}); self.assertEqual(state["docs"][DOC], 1000)

    def test_idempotent_second_run(self):
        self.run_once(); calls = (len(self.srv.ollama_calls), len(self.srv.lifeos_calls))
        self.run_once()
        self.assertEqual((len(self.srv.ollama_calls), len(self.srv.lifeos_calls)), calls)
        self.assertEqual(len(self.notes()), 1)

    def test_only_changed_page_is_reprocessed_and_note_never_overwritten(self):
        self.run_once()
        first = self.notes()[0]; before = first.read_text()
        make_xochitl(self.src, page_bytes=(b"page-one-v1", b"page-two-v2"), last_modified="2000")
        n_before = len(self.srv.ollama_calls)
        self.run_once()
        self.assertEqual(len(self.srv.ollama_calls) - n_before, 1)   # only page two
        self.assertEqual(first.read_text(), before)                  # old note untouched
        self.assertEqual(len(self.notes()), 2)                       # new note next to it
        self.assertEqual(len(self.srv.lifeos_calls), 2)
        self.assertNotEqual(self.srv.lifeos_calls[0][2]["sourceId"], self.srv.lifeos_calls[1][2]["sourceId"])

    def test_dashboard_down_is_retried_without_duplicating_the_note(self):
        self.srv.lifeos_up = False
        self.run_once()
        state = json.loads((self.cfg.cache_dir / "state.json").read_text())
        self.assertEqual(len(state["pending"]), 1); self.assertEqual(len(self.notes()), 1)
        self.srv.lifeos_up = True
        self.run_once()
        state = json.loads((self.cfg.cache_dir / "state.json").read_text())
        self.assertEqual(state["pending"], {}); self.assertEqual(len(self.notes()), 1)
        self.assertEqual(self.srv.lifeos_calls[-1][2]["sourceId"], self.srv.lifeos_calls[0][2]["sourceId"])

    def test_dry_run_changes_nothing(self):
        self.run_once(dry_run=True)
        self.assertEqual(self.notes(), []); self.assertFalse((self.cfg.cache_dir / "state.json").exists())
        self.assertEqual(self.srv.lifeos_calls, [])

    def test_vision_failure_keeps_pages_pending(self):
        with mock.patch.object(rm, "distill_page", side_effect=RuntimeError("boom")):
            self.run_once()
        state = json.loads((self.cfg.cache_dir / "state.json").read_text())
        self.assertEqual(state["pages"], {}); self.assertNotIn(DOC, state["docs"]); self.assertEqual(self.notes(), [])
        self.run_once()  # recovers
        self.assertEqual(len(self.notes()), 1)

    def test_blank_pages_are_skipped(self):
        with mock.patch.object(rm, "render_png", lambda c, f, o: False):
            self.run_once()
        self.assertEqual(self.notes(), []); self.assertEqual(self.srv.ollama_calls, [])
        state = json.loads((self.cfg.cache_dir / "state.json").read_text())
        self.assertEqual(len(state["pages"]), 2)  # remembered as processed


class SyncTests(Base):
    def make_fake_ssh(self, device: Path) -> str:
        """A `ssh` that runs the remote command locally, with the xochitl dir remapped."""
        script = self.tmp / "fakessh"
        script.write_text('#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n')
        script.chmod(script.stat().st_mode | stat.S_IEXEC)
        return str(script)

    def test_sync_over_ssh_tar_then_process(self):
        device = self.tmp / "device"; make_xochitl(device)
        self.cfg.ssh_bin = self.make_fake_ssh(device); self.cfg.host = "tablet"; self.cfg.xochitl_dir = str(device)
        rc = rm.run(self.cfg, None, False, False, 0)
        self.assertEqual(rc, 0)
        self.assertTrue((self.cfg.cache_dir / "xochitl" / DOC / f"{P1}.rm").exists())
        self.assertFalse((self.cfg.cache_dir / "xochitl" / PDF / "x.rm").exists())
        self.assertEqual(len(self.notes()), 1)
        # second sync: nothing changed on the tablet -> nothing is pulled or processed
        n = len(self.srv.ollama_calls); rm.run(self.cfg, None, False, False, 0)
        self.assertEqual(len(self.srv.ollama_calls), n)

    def test_unreachable_tablet_is_not_a_crash(self):
        self.cfg.ssh_bin = "false"; self.cfg.host = "tablet"
        self.assertEqual(rm.run(self.cfg, None, False, False, 0), 0)
        self.assertEqual(self.notes(), [])

    def test_failed_notebook_pull_is_retried_not_marked_done(self):
        device = self.tmp / "device"; make_xochitl(device)
        self.cfg.host = "tablet"; self.cfg.xochitl_dir = str(device); self.cfg.ssh_bin = self.make_fake_ssh(device)
        real = rm._remote_tar
        def flaky(cfg, args, dest):
            if DOC in args: raise RuntimeError("connection reset")
            return real(cfg, args, dest)
        with mock.patch.object(rm, "_remote_tar", flaky):
            rm.run(self.cfg, None, False, False, 0)
        state = json.loads((self.cfg.cache_dir / "state.json").read_text())
        self.assertNotIn(DOC, state["docs"]); self.assertEqual(self.notes(), [])
        rm.run(self.cfg, None, False, False, 0)   # tablet answers this time
        self.assertEqual(len(self.notes()), 1)

    def test_tar_extraction_refuses_traversal(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as tf:
            for name in ("../evil.txt", "/abs.txt", "ok/fine.rm"):
                data = b"x"; ti = tarfile.TarInfo(name); ti.size = 1; tf.addfile(ti, io.BytesIO(data))
            link = tarfile.TarInfo("ok/link"); link.type = tarfile.SYMTYPE; link.linkname = "/etc/passwd"; tf.addfile(link)
        buf.seek(0)
        dest = self.tmp / "out"; dest.mkdir()
        self.assertEqual(rm._safe_extract(buf, dest), 1)
        self.assertTrue((dest / "ok" / "fine.rm").exists())
        self.assertFalse((self.tmp / "evil.txt").exists()); self.assertFalse((dest / "ok" / "link").exists())


@unittest.skipUnless(os.environ.get("RM_SAMPLE_RM"), "set RM_SAMPLE_RM to a real .rm page to run")
class RealRenderTest(unittest.TestCase):
    def test_real_rm_page_renders_to_png(self):
        cfg = rm.Config(vault_dir=Path("/tmp"), rmc_bin=os.environ.get("RMC_BIN", "rmc"))
        out = Path(tempfile.mkdtemp()) / "p.png"
        self.assertTrue(rm.render_png(cfg, Path(os.environ["RM_SAMPLE_RM"]), out))
        self.assertEqual(out.read_bytes()[:8], b"\x89PNG\r\n\x1a\n"); self.assertGreater(out.stat().st_size, 5000)


if __name__ == "__main__":
    unittest.main()
