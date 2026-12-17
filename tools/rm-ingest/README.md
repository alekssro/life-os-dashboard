# rm-ingest

reMarkable notebooks → Obsidian notes → Life OS Inbox. Everything runs locally.

```
tablet (SSH+tar) → .rm → SVG (rmc) → PNG (cairosvg) → vision model (Ollama)
                                                        │
                       <vault>/Journal-RM/<date>-<title>.md   (new files only)
                                                        │
                       POST /api/ingest/notes  →  Life OS "Needs Review"
```

The model transcribes the page, writes a summary and tags, and proposes
**actions** (task / reminder / event). Actions are never created blindly: they
land in the Needs Review inbox, where `[OWN]` creates the task (mirrored to
Superlist) and `[MEETING]` the calendar event.

## Install

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r tools/rm-ingest/requirements.txt   # rmc + cairosvg (needs libcairo2)
```

## Configure (environment)

| Variable | Default | Meaning |
| --- | --- | --- |
| `RM_VAULT_DIR` | **required** | Obsidian vault root |
| `RM_NOTES_SUBDIR` | `Journal-RM` | folder inside the vault (attachments in `assets/`) |
| `RM_HOST` / `RM_USER` / `RM_SSH_KEY` | – / `root` / – | tablet SSH access (key based, `BatchMode`) |
| `RM_FOLDER` | all | only notebooks inside a folder with this name |
| `OLLAMA_URL` | `http://localhost:11434` | e.g. `http://ollama.ollama.svc.cluster.local:11434` |
| `RM_VISION_MODEL` | `gemma4:e4b` | any vision-capable Ollama model |
| `LIFEOS_URL` / `LIFEOS_API_KEY` | – | dashboard base URL and `API_SECRET_KEY`; empty = notes only, no actions posted |
| `TZ` | `Europe/Madrid` | used to resolve "el viernes" into a date |
| `RM_CACHE_DIR` | `~/.cache/rm-ingest` | synced copy + `state.json` |

## Run

```bash
python tools/rm-ingest/rm_ingest.py --dry-run --limit-docs 1   # prints the JSON, writes/posts nothing
python tools/rm-ingest/rm_ingest.py                            # real run (cron it nightly)
python tools/rm-ingest/rm_ingest.py --source-dir /path/xochitl # skip SSH, use an existing copy
```

Behaviour worth knowing:

- **Idempotent**: a page is processed again only when the sha256 of its `.rm` changes.
- **Tablet asleep** → logged, exit 0, retried next run. A notebook whose pull failed is never marked done.
- **Dashboard down** → the payload stays in `state.json` and is retried; the note is not written twice.
- **Notes are never edited**: an edited page produces a *new* note next to the old one
  (so Syncthing/Obsidian never has to merge). Actions already accepted from the old
  version may be proposed again; discard them in triage.
- Blank pages are skipped. Typed text and handwriting both render via `rmc`.

## Tests

```bash
python -m unittest discover -s tools/rm-ingest/tests -v
# + real rendering test (needs rmc/cairosvg and any v6 .rm page):
RM_SAMPLE_RM=/path/page.rm python -m unittest discover -s tools/rm-ingest/tests -v
```
