#!/usr/bin/env python3
"""rm-ingest: reMarkable notebooks -> Obsidian notes + Life OS Inbox actions.

Pipeline (everything local, no cloud):
  1. sync     pull changed notebooks from the tablet over SSH (tar), or read an
              already-synced xochitl directory (--source-dir)
  2. render   .rm page -> SVG (rmc) -> PNG (cairosvg)
  3. distill  vision model in Ollama -> transcription, summary, tags, actions (JSON)
  4. write    <vault>/<subdir>/<date>-<slug>.md   (new files only, never edits notes)
  5. post     actions -> Life OS  POST /api/ingest/notes  (lands in "Needs Review")

Idempotent: every page is tracked by the sha256 of its .rm file; a page is only
processed again when it changes. If the dashboard is down, the payload is kept
in the state file and retried on the next run (the note is not written twice).

Config is read from environment variables, see README.md.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unicodedata
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional
from zoneinfo import ZoneInfo

XOCHITL_DEFAULT = "/home/root/.local/share/remarkable/xochitl"
WEEKDAYS_ES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]


# --------------------------------------------------------------------------- config
@dataclass
class Config:
    vault_dir: Path
    notes_subdir: str = "Journal-RM"
    cache_dir: Path = Path("~/.cache/rm-ingest").expanduser()
    host: str = ""
    user: str = "root"
    ssh_key: str = ""
    ssh_bin: str = "ssh"
    xochitl_dir: str = XOCHITL_DEFAULT
    folder: str = ""  # only notebooks inside a folder with this name ("" = all)
    ollama_url: str = "http://localhost:11434"
    vision_model: str = "gemma4:e4b"
    ollama_timeout: int = 300
    lifeos_url: str = ""
    lifeos_key: str = ""
    tz: str = "Europe/Madrid"
    rmc_bin: str = "rmc"

    @staticmethod
    def from_env(env=os.environ) -> "Config":
        vault = env.get("RM_VAULT_DIR", "")
        if not vault:
            raise SystemExit("RM_VAULT_DIR is required (path of the Obsidian vault)")
        c = Config(vault_dir=Path(vault).expanduser())
        c.notes_subdir = env.get("RM_NOTES_SUBDIR", c.notes_subdir)
        c.cache_dir = Path(env.get("RM_CACHE_DIR", str(c.cache_dir))).expanduser()
        c.host = env.get("RM_HOST", "")
        c.user = env.get("RM_USER", c.user)
        c.ssh_key = env.get("RM_SSH_KEY", "")
        c.ssh_bin = env.get("RM_SSH_BIN", c.ssh_bin)
        c.xochitl_dir = env.get("RM_XOCHITL_DIR", c.xochitl_dir)
        c.folder = env.get("RM_FOLDER", "")
        c.ollama_url = env.get("OLLAMA_URL", c.ollama_url).rstrip("/")
        c.vision_model = env.get("RM_VISION_MODEL", c.vision_model)
        c.ollama_timeout = int(env.get("RM_OLLAMA_TIMEOUT", c.ollama_timeout))
        c.lifeos_url = env.get("LIFEOS_URL", "").rstrip("/")
        c.lifeos_key = env.get("LIFEOS_API_KEY", "")
        c.tz = env.get("TZ", c.tz)
        c.rmc_bin = env.get("RMC_BIN", c.rmc_bin)
        return c


def log(msg: str) -> None:
    print(f"[rm-ingest] {msg}", flush=True)


# --------------------------------------------------------------------------- notebooks
@dataclass
class Notebook:
    uuid: str
    name: str
    parent: str
    last_modified: int
    pages: list[str] = field(default_factory=list)
    path: list[str] = field(default_factory=list)  # folder names, outermost first


def _read_json(p: Path) -> dict:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _page_ids(content: dict) -> list[str]:
    """Page ids in reading order. Supports the old `pages` list and the newer `cPages`."""
    c_pages = (content.get("cPages") or {}).get("pages")
    if isinstance(c_pages, list) and c_pages:
        alive = [p for p in c_pages if isinstance(p, dict) and p.get("id") and not p.get("deleted")]
        if all(isinstance((p.get("idx") or {}).get("value"), str) for p in alive):
            alive.sort(key=lambda p: p["idx"]["value"])
        return [p["id"] for p in alive]
    pages = content.get("pages")
    return [p for p in pages if isinstance(p, str)] if isinstance(pages, list) else []


def scan_notebooks(src: Path) -> list[Notebook]:
    """Notebooks (not PDFs/EPUBs, not trashed) found in a synced xochitl directory."""
    meta: dict[str, dict] = {}
    for f in src.glob("*.metadata"):
        m = _read_json(f)
        if m:
            meta[f.stem] = m

    def folder_path(parent: str) -> list[str]:
        out: list[str] = []
        seen: set[str] = set()
        while parent and parent not in ("trash",) and parent in meta and parent not in seen:
            seen.add(parent)
            out.append(meta[parent].get("visibleName", ""))
            parent = meta[parent].get("parent", "")
        return list(reversed(out))

    result: list[Notebook] = []
    for uuid, m in meta.items():
        if m.get("type") != "DocumentType" or m.get("deleted") or m.get("parent") == "trash":
            continue
        content = _read_json(src / f"{uuid}.content")
        if content.get("fileType", "notebook") not in ("notebook", ""):
            continue
        try:
            last = int(m.get("lastModified", 0))
        except (TypeError, ValueError):
            last = 0
        result.append(
            Notebook(
                uuid=uuid,
                name=m.get("visibleName") or uuid[:8],
                parent=m.get("parent", ""),
                last_modified=last,
                pages=_page_ids(content),
                path=folder_path(m.get("parent", "")),
            )
        )
    return sorted(result, key=lambda n: n.name.lower())


def in_folder(nb: Notebook, folder: str) -> bool:
    if not folder:
        return True
    return any(p.strip().lower() == folder.strip().lower() for p in nb.path)


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# --------------------------------------------------------------------------- state
def load_state(path: Path) -> dict:
    s = _read_json(path) if path.exists() else {}
    s.setdefault("pages", {})  # "<doc>/<page>" -> sha256 already processed
    s.setdefault("docs", {})  # doc uuid -> lastModified already processed
    s.setdefault("pending", {})  # sourceId -> payload waiting to be POSTed
    return s


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


# --------------------------------------------------------------------------- sync (SSH + tar)
def _ssh_base(cfg: Config) -> list[str]:
    cmd = [cfg.ssh_bin, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15"]
    if cfg.ssh_key:
        cmd += ["-i", cfg.ssh_key, "-o", "IdentitiesOnly=yes"]
    return cmd + [f"{cfg.user}@{cfg.host}"]


def _safe_extract(stream, dest: Path) -> int:
    """Extract a tar stream refusing absolute paths, `..` and non-regular members."""
    n = 0
    with tarfile.open(fileobj=stream, mode="r|") as tf:
        for member in tf:
            name = member.name[2:] if member.name.startswith("./") else member.name
            if not name or name.startswith("/") or ".." in Path(name).parts:
                continue
            if member.isdir():
                (dest / name).mkdir(parents=True, exist_ok=True)
                continue
            if not member.isreg():
                continue
            target = dest / name
            target.parent.mkdir(parents=True, exist_ok=True)
            src = tf.extractfile(member)
            if src is None:
                continue
            with target.open("wb") as out:
                shutil.copyfileobj(src, out)
            n += 1
    return n


def _remote_tar(cfg: Config, remote_args: str, dest: Path) -> int:
    remote = f"cd '{cfg.xochitl_dir}' && tar cf - {remote_args}"
    proc = subprocess.Popen(_ssh_base(cfg) + [remote], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        try:
            n = _safe_extract(proc.stdout, dest)
        except tarfile.ReadError:  # empty/truncated stream: the tablet did not answer
            n = 0
    finally:
        err = proc.stderr.read().decode("utf-8", "replace").strip() if proc.stderr else ""
        rc = proc.wait()
        for pipe in (proc.stdout, proc.stderr):
            if pipe:
                pipe.close()
    if rc != 0 and n == 0:
        raise RuntimeError(f"ssh/tar failed (rc={rc}): {err[:300]}")
    return n


def sync_from_device(cfg: Config, dest: Path, state: dict, wanted: Callable[[Notebook], bool]) -> set[str]:
    """Pull metadata of everything, then only the notebooks that changed.

    Returns the uuids whose pull failed: they must not be processed (nor marked
    as done) in this run, or a stale local copy would hide the new pages.
    """
    if not cfg.host:
        raise SystemExit("RM_HOST is required to sync (or pass --source-dir)")
    dest.mkdir(parents=True, exist_ok=True)
    log(f"syncing metadata from {cfg.user}@{cfg.host}")
    _remote_tar(cfg, "*.metadata *.content", dest)

    changed = [
        nb
        for nb in scan_notebooks(dest)
        if wanted(nb) and state["docs"].get(nb.uuid) != nb.last_modified
    ]
    log(f"{len(changed)} notebook(s) changed")
    failed: set[str] = set()
    for nb in changed:
        try:
            _remote_tar(cfg, f"'{nb.uuid}'", dest)
        except RuntimeError as e:
            log(f"  skip '{nb.name}': {e}")
            failed.add(nb.uuid)
    return failed


# --------------------------------------------------------------------------- render
class RenderError(RuntimeError):
    pass


def render_png(cfg: Config, rm_file: Path, out_png: Path) -> bool:
    """Render one .rm page to PNG. Returns False when the page is blank."""
    try:
        import cairosvg  # type: ignore
    except ImportError as e:  # pragma: no cover
        raise RenderError("cairosvg is not installed (pip install -r requirements.txt)") from e

    with tempfile.TemporaryDirectory() as tmp:
        svg = Path(tmp) / "page.svg"
        proc = subprocess.run(
            [cfg.rmc_bin, "-t", "svg", "-o", str(svg), str(rm_file)],
            capture_output=True, text=True, timeout=120,
        )
        if proc.returncode != 0 or not svg.exists():
            raise RenderError(f"rmc failed on {rm_file.name}: {proc.stderr.strip()[-200:]}")
        text = svg.read_text(encoding="utf-8", errors="replace")
        if not re.search(r"<polyline|<text[^>]*>\s*\S", text):
            return False
        out_png.parent.mkdir(parents=True, exist_ok=True)
        cairosvg.svg2png(url=str(svg), write_to=str(out_png), output_width=1404, background_color="white")
    return True


# --------------------------------------------------------------------------- distill (Ollama vision)
ACTION_SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": ["task", "reminder", "event"]},
        "text": {"type": "string"},
        "date": {"type": ["string", "null"]},
        "time": {"type": ["string", "null"]},
        "endTime": {"type": ["string", "null"]},
        "location": {"type": ["string", "null"]},
        "confidence": {"type": "number"},
    },
    "required": ["kind", "text"],
}
PAGE_SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "transcription": {"type": "string"},
        "summary": {"type": "string"},
        "tags": {"type": "array", "items": {"type": "string"}},
        "actions": {"type": "array", "items": ACTION_SCHEMA},
    },
    "required": ["title", "transcription", "summary", "tags", "actions"],
}


def build_prompt(today: dt.date) -> str:
    return (
        "Eres el asistente de notas de una persona que escribe a mano en español. "
        "Te paso la imagen de una página de su libreta.\n"
        f"Hoy es {WEEKDAYS_ES[today.weekday()]} {today.isoformat()} (YYYY-MM-DD).\n\n"
        "Devuelve SOLO un JSON con:\n"
        '- "title": título corto de la página (máx. 8 palabras)\n'
        '- "transcription": transcripción fiel del texto, en Markdown\n'
        '- "summary": resumen de 1-3 frases\n'
        '- "tags": 1-5 etiquetas en minúsculas, sin espacios (usa guiones)\n'
        '- "actions": lista de acciones SOLO si la persona las escribió explícitamente '
        '(p. ej. "llamar a X", "cita dentista jueves 10:00"). No inventes ninguna. Cada acción: '
        '"kind" = "task" (hacer algo), "reminder" (recordar algo a una hora) o "event" '
        '(algo que ocurre en una fecha/hora concreta); "text"; "date" YYYY-MM-DD resolviendo '
        'fechas relativas desde hoy, o null si no hay fecha clara; "time" HH:MM 24h o null; '
        '"endTime" o null; "location" o null; "confidence" 0-1.\n'
        "Si la página está vacía o es ilegible devuelve transcription vacía y actions []."
    )


def _post_json(url: str, payload: dict, headers: dict, timeout: int) -> dict:
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", **headers}, method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code} from {url}: {e.read().decode('utf-8', 'replace')[:300]}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"cannot reach {url}: {e.reason}") from e


def distill_page(cfg: Config, png: Path, today: dt.date) -> dict:
    body = {
        "model": cfg.vision_model,
        "stream": False,
        "format": PAGE_SCHEMA,
        "options": {"temperature": 0},
        "messages": [
            {
                "role": "user",
                "content": build_prompt(today),
                "images": [base64.b64encode(png.read_bytes()).decode("ascii")],
            }
        ],
    }
    resp = _post_json(f"{cfg.ollama_url}/api/chat", body, {}, cfg.ollama_timeout)
    raw = (resp.get("message") or {}).get("content", "")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as e:
        raise RuntimeError(f"vision model returned invalid JSON: {raw[:200]!r}") from e
    return clean_page(data)


DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def _hhmm(v) -> Optional[str]:
    """'9:05' -> '09:05'; anything that is not a 24h time -> None."""
    m = TIME_RE.match(v) if isinstance(v, str) else None
    return f"{int(m.group(1)):02d}:{m.group(2)}" if m else None


def clean_page(data: dict) -> dict:
    """Defensive normalisation of the model output (never trust it)."""
    actions = []
    for a in data.get("actions") or []:
        if not isinstance(a, dict):
            continue
        kind = str(a.get("kind", "")).lower()
        text = str(a.get("text", "")).strip()
        if kind not in ("task", "reminder", "event") or not text:
            continue
        date = a.get("date") if isinstance(a.get("date"), str) and DATE_RE.match(a["date"]) else None
        time, end = _hhmm(a.get("time")), _hhmm(a.get("endTime"))
        conf = a.get("confidence")
        actions.append({
            "kind": kind, "text": text[:300], "date": date, "time": time, "endTime": end,
            "location": (str(a["location"]).strip()[:200] or None) if a.get("location") else None,
            "confidence": conf if isinstance(conf, (int, float)) and 0 <= conf <= 1 else None,
        })
    tags = [re.sub(r"[^\w-]", "", str(t).lower().replace(" ", "-")) for t in (data.get("tags") or [])]
    return {
        "title": str(data.get("title") or "").strip(),
        "transcription": str(data.get("transcription") or "").strip(),
        "summary": str(data.get("summary") or "").strip(),
        "tags": [t for t in tags if t][:5],
        "actions": actions,
    }


def merge_pages(pages: list[dict]) -> dict:
    seen: set[tuple] = set()
    actions = []
    for p in pages:
        for a in p["actions"]:
            key = (a["kind"], a["text"].lower(), a["date"], a["time"])
            if key not in seen:
                seen.add(key)
                actions.append(a)
    tags: list[str] = []
    for p in pages:
        for t in p["tags"]:
            if t not in tags:
                tags.append(t)
    title = next((p["title"] for p in pages if p["title"]), "")
    return {
        "title": title,
        "summary": " ".join(p["summary"] for p in pages if p["summary"]),
        "transcription": "\n\n---\n\n".join(p["transcription"] for p in pages if p["transcription"]),
        "tags": tags[:8],
        "actions": actions,
    }


# --------------------------------------------------------------------------- obsidian
def slugify(text: str, max_len: int = 50) -> str:
    s = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    s = re.sub(r"[^a-zA-Z0-9]+", "-", s).strip("-").lower()
    return s[:max_len].strip("-") or "nota"


def _yaml(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)


def action_line(a: dict) -> str:
    icon = {"task": "☐", "reminder": "⏰", "event": "📅"}[a["kind"]]
    when = " ".join(x for x in (a["date"], a["time"]) if x)
    return f"- {icon} {a['text']}" + (f" ({when})" if when else "") + (f" @ {a['location']}" if a["location"] else "")


def write_note(cfg: Config, nb: Notebook, merged: dict, image_names: list[str],
               source_id: str, now: dt.datetime) -> Path:
    folder = cfg.vault_dir / cfg.notes_subdir
    folder.mkdir(parents=True, exist_ok=True)
    title = merged["title"] or nb.name
    base = f"{now.date().isoformat()}-{slugify(title)}"
    path = folder / f"{base}.md"
    n = 2
    while path.exists():  # never overwrite or edit an existing note
        path = folder / f"{base}-{n}.md"
        n += 1

    tags = ["journal-rm"] + merged["tags"]
    lines = [
        "---",
        f"title: {_yaml(title)}",
        f"created: {now.isoformat(timespec='minutes')}",
        "source: remarkable",
        f"notebook: {_yaml(nb.name)}",
        f"source_id: {source_id}",
        "tags: [" + ", ".join(tags) + "]",
        f"actions: {len(merged['actions'])}",
        "---",
        "",
        f"# {title}",
        "",
    ]
    if merged["summary"]:
        lines += ["## Resumen", "", merged["summary"], ""]
    if merged["actions"]:
        lines += ["## Acciones propuestas", "",
                  "_Enviadas a la bandeja «Needs Review» de Life OS; allí se aceptan o descartan._", ""]
        lines += [action_line(a) for a in merged["actions"]] + [""]
    if merged["transcription"]:
        lines += ["## Transcripción", "", merged["transcription"], ""]
    lines += ["## Original", ""] + [f"![[assets/{name}]]" for name in image_names] + [""]
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


# --------------------------------------------------------------------------- Life OS
def build_payload(nb: Notebook, merged: dict, source_id: str, note_rel: str) -> dict:
    return {
        "sourceId": source_id,
        "title": merged["title"] or nb.name,
        "summary": merged["summary"],
        "notePath": note_rel,
        "origin": "REMARKABLE",
        "actions": merged["actions"],
    }


def post_to_lifeos(cfg: Config, payload: dict) -> dict:
    headers = {"Authorization": f"Bearer {cfg.lifeos_key}"} if cfg.lifeos_key else {}
    return _post_json(f"{cfg.lifeos_url}/api/ingest/notes", payload, headers, 30)


def flush_pending(cfg: Config, state: dict, dry_run: bool) -> None:
    if not cfg.lifeos_url:
        return
    for source_id, payload in list(state["pending"].items()):
        if dry_run:
            continue
        try:
            res = post_to_lifeos(cfg, payload)
            log(f"posted {source_id}: created={res.get('created')} skipped={res.get('skipped')}")
            del state["pending"][source_id]
        except RuntimeError as e:
            log(f"post of {source_id} failed, will retry next run: {e}")


# --------------------------------------------------------------------------- main flow
def process_notebook(cfg: Config, nb: Notebook, src: Path, state: dict, now: dt.datetime, dry_run: bool) -> bool:
    todo: list[tuple[str, Path, str]] = []
    for page in nb.pages:
        rm = src / nb.uuid / f"{page}.rm"
        if not rm.exists():
            continue
        sha = sha256_file(rm)
        if state["pages"].get(f"{nb.uuid}/{page}") != sha:
            todo.append((page, rm, sha))
    if not todo:
        state["docs"][nb.uuid] = nb.last_modified
        return True

    log(f"'{nb.name}': {len(todo)} new/changed page(s)")
    results: list[dict] = []
    images: list[tuple[Path, str]] = []
    processed: list[tuple[str, str]] = []
    with tempfile.TemporaryDirectory() as tmp:
        for page, rm, sha in todo:
            png = Path(tmp) / f"{page}.png"
            try:
                has_ink = render_png(cfg, rm, png)
            except RenderError as e:
                log(f"  page {page[:8]}: {e}")
                return False  # retry next run, keep state untouched
            processed.append((f"{nb.uuid}/{page}", sha))
            if not has_ink:
                log(f"  page {page[:8]}: blank, skipped")
                continue
            try:
                page_result = distill_page(cfg, png, now.date())
            except RuntimeError as e:
                log(f"  page {page[:8]}: {e}")
                return False
            results.append(page_result)
            keep = Path(tmp) / f"keep-{page}.png"
            shutil.copyfile(png, keep)
            images.append((keep, sha))

        if results:
            merged = merge_pages(results)
            source_id = "rm-" + nb.uuid[:8] + "-" + hashlib.sha256("".join(s for _, s in processed).encode()).hexdigest()[:10]
            if dry_run:
                print(json.dumps({"notebook": nb.name, "sourceId": source_id, **merged}, ensure_ascii=False, indent=2))
                return True
            assets = cfg.vault_dir / cfg.notes_subdir / "assets"
            assets.mkdir(parents=True, exist_ok=True)
            names = []
            for idx, (png, sha) in enumerate(images, 1):
                name = f"{nb.uuid[:8]}-{sha[:8]}.png"
                shutil.copyfile(png, assets / name)
                names.append(name)
            note = write_note(cfg, nb, merged, names, source_id, now)
            log(f"  wrote {note.relative_to(cfg.vault_dir)}")
            if merged["actions"] and cfg.lifeos_url:
                state["pending"][source_id] = build_payload(
                    nb, merged, source_id, str(note.relative_to(cfg.vault_dir))
                )

    if not dry_run:
        for key, sha in processed:
            state["pages"][key] = sha
        state["docs"][nb.uuid] = nb.last_modified
    return True


def run(cfg: Config, source_dir: Optional[Path], no_sync: bool, dry_run: bool, limit_docs: int) -> int:
    state_path = cfg.cache_dir / "state.json"
    state = load_state(state_path)
    now = dt.datetime.now(ZoneInfo(cfg.tz))
    wanted = lambda nb: in_folder(nb, cfg.folder)  # noqa: E731
    failed: set[str] = set()

    if source_dir:
        src = source_dir
    else:
        src = cfg.cache_dir / "xochitl"
        if not no_sync:
            try:
                failed = sync_from_device(cfg, src, state, wanted)
            except (RuntimeError, OSError) as e:
                # The tablet sleeps a lot: not an error worth a crash loop.
                log(f"sync failed: {e}")
                flush_pending(cfg, state, dry_run)
                save_state(state_path, state)
                return 0

    notebooks = [nb for nb in scan_notebooks(src) if wanted(nb)]
    done = 0
    for nb in notebooks:
        if state["docs"].get(nb.uuid) == nb.last_modified or nb.uuid in failed:
            continue
        if limit_docs and done >= limit_docs:
            break
        process_notebook(cfg, nb, src, state, now, dry_run)
        done += 1
        if not dry_run:
            save_state(state_path, state)  # progress survives a crash

    flush_pending(cfg, state, dry_run)
    if not dry_run:
        save_state(state_path, state)
    log(f"done: {done} notebook(s) examined, {len(state['pending'])} payload(s) pending")
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source-dir", type=Path, help="already synced xochitl dir (skips the SSH sync)")
    ap.add_argument("--no-sync", action="store_true", help="reuse the cached copy, do not touch the tablet")
    ap.add_argument("--dry-run", action="store_true", help="print the distilled JSON; write/post/save nothing")
    ap.add_argument("--limit-docs", type=int, default=0, help="process at most N notebooks")
    args = ap.parse_args(argv)
    return run(Config.from_env(), args.source_dir, args.no_sync, args.dry_run, args.limit_docs)


if __name__ == "__main__":
    sys.exit(main())
