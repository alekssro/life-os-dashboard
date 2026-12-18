# Life OS Dashboard

A personal operations dashboard and life management system inspired by the case-study series by **Jerad Hill**. Built with open-source technologies, designed with clean typography suitable for **e-paper tablets** (Boox, Remarkable, Kindle Scribe) and modern screens, and containerized for single-command deployment via Docker Compose.

---

## Key Features

1. **Today Briefing & Smart Triage**
   - **Inline Quick Capture**: Keyboard-first capture bar on Today plus `Cmd+J` / `Cmd+K` modal.
   - **Task Hub & Top 3 Focus**: Star tasks from your master queue to focus your day, filtered by context (`Work`, `Homelab`, `Personal`).
   - **Daily Routines**: Morning, Afternoon, and Evening habits with gentle resilience and streak tracking (avoiding streak guilt/burnout).
   - **Up Next Schedule**: Daily calendar and upcoming appointment agenda.
   - **Inbox Triage ("Needs Review")**: 1-tap triage for `[Task]`, `[Event]`, `[Note]`, and `[Clear]`.

2. **Multi-Modal Quick Capture (`Cmd+J` / `/capture`)**
   - Keyboard quick-capture modal and dedicated full-screen `/capture` route.
   - **Android / Pixel Web Share Target**: Share links, text, or articles from any Android app straight into `/capture`.
   - **Pixel Watch & Home Assistant Assist**: Capture tasks via HA voice (Whisper) into `todo.life_os` or `POST /api/capture`.
   - Inbound Email Webhook at `/api/webhook/email` with automatic Gmail permalink generation.

3. **Bilingual Smart Router (Local Ollama + Offline Fallback)**
   - **Local Ollama** (100% open source & private, bilingual Spanish + English with live domain and date context).
   - **Smart Auto-File with Safety Net**: Unambiguous tasks, events, and notes route automatically; ambiguous or multi-item dumps go to **Needs Review**.
   - **Cloud LLMs** (Gemini, Claude, OpenAI) optionally supported.
   - **Deterministic Bilingual Fallback**: ES/EN rule-based parser that functions with zero cloud dependencies or missing API keys.

4. **Multi-Theme Engine (E-Paper / E-Ink Tablet Optimized)**
   - **Warm Paper**: Warm cream paper aesthetic (`#FAF6F0`) with terracotta accents.
   - **E-Ink Tablet**: Pure high-contrast monochrome mode (`#000000` on `#FFFFFF`), zero blur, zero animations, crisp 1px borders for Boox, Remarkable Paper Pro, and Supernote.
   - **Daylight**: Crisp minimal slate & white for desktop and mobile daylight use.
   - **Midnight OLED**: Deep black for mobile night use.

5. **Integrated Modules**
   - **Tasks**: Full task management with domain filtering, recurring schedules (`↺ WEEKLY`, `↺ MONTHLY`), and due dates.
   - **Routines**: Morning, Afternoon, and Evening anchors.
   - **Domains**: High-level life buckets synced with Superlist lists.
   - **Obsidian Notes Bridge (`NOTES_BRIDGE_URL`)**: Forwards note captures to `alekssro/notes-bridge` (or queues them in Needs Review until configured).

### Streaks follow the habit's own rhythm

A habit's streak is counted in the period its schedule produces, so the number
always means the same thing:

| Habit      | Period    | Streak counts            | "3" means        |
|------------|-----------|--------------------------|------------------|
| `DAILY`    | day       | consecutive days         | 3 days in a row  |
| `WEEKLY`   | week      | consecutive weeks        | 3 weeks in a row |
| `MONTHLY`  | month     | consecutive months       | 3 months in a row |

- One completion per period is enough — a weekly habit counts the week as hit
  with a single completion, matching the one-square-per-week matrix.
- **The running period is protected**: an unfinished period never breaks the
  chain, it is flagged *due* until the period closes. A daily habit therefore
  keeps its streak on the morning you have not done it yet.
- **Grace** (`Grace: missed days/weeks/months`) tolerates that many missed
  periods in a row before the chain breaks, and the UI reports when a chain is
  currently surviving on grace.
- **Consistency** is the completion rate over the trailing window of closed
  periods (28 days / 8 weeks / 6 months), so it is comparable across habits.
- Streak, personal best and consistency are all derived from the same log
  history on every read (`src/lib/streaks.ts`), so they can never disagree and
  a day that passes without a completion decays the streak immediately.
  `scripts/verify-streaks.ts` checks the engine against fixed scenarios.

> **Note**: the standalone **Projects** and **People** screens were removed from the dashboard — project health still surfaces through *Attention* and *Weekly Review*, and contacts are tracked in Obsidian (a future sync is planned). The underlying `/api/projects`, `/api/contacts` and `/api/interactions` endpoints and their database tables remain in place for that sync.

---

## Architecture & Security

- **Frontend / Backend**: Next.js 14 App Router (React 18, Tailwind CSS, TypeScript).
- **Database**: PostgreSQL 16 Alpine via Prisma ORM.
- **Security by Default**:
  - Container runs as an unprivileged, non-root user (`USER nextjs`, UID 1001).
  - API endpoints protected with `API_SECRET_KEY` via `Authorization: Bearer <token>` or `x-api-key`.
  - In-memory rate limiting on public endpoints.
  - Hardened HTTP response headers (CSP, HSTS, X-Frame-Options: DENY, X-Content-Type-Options: nosniff).
  - Multi-stage Dockerfile that discards source code and build tools in the final runner stage.

---

## Quick Start with Docker Compose

### 1. Clone & Configure Environment

```bash
cp .env.example .env
```

Edit `.env` to configure your passwords, secret key, and AI provider:
```bash
POSTGRES_PASSWORD=your_secure_db_password
API_SECRET_KEY=your_generated_secret_token
AI_PROVIDER=auto
```

For web push reminders, generate VAPID keys once (`node -e "const w=require('web-push');console.log(w.generateVAPIDKeys())"`)
and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` in `.env` (placeholders are provided).
Reminders are scheduled server-side and configured in Settings → Reminder Notifications.

### 2. Launch Services

```bash
docker compose up -d
```

The database will be initialized, the schema pushed via Prisma, and starter seed data loaded automatically.

Visit [http://localhost:3000](http://localhost:3000) in your browser.

---

## Quick Capture Integration

### Pixel (PWA Web Share Target) & `/capture`

1. Install the Life OS PWA in Chrome on Android / Pixel.
2. Share any link, text, or article from Android directly to **Life OS** — it opens `/capture` pre-filled for 1-tap routing.

### Pixel Watch & Home Assistant Assist (Voice)

1. Use the Home Assistant app on Pixel Watch with HA Assist (backed by your Whisper server) to add items to `todo.life_os` (imported when `HA_IMPORT_NEW_ITEMS=true`).
2. Or call `POST /api/capture` from a Home Assistant `rest_command` with `Authorization: Bearer YOUR_API_SECRET_KEY` for bilingual ES/EN task, event, and note routing.

### Obsidian Notes Bridge (`alekssro/notes-bridge`)

Set `NOTES_BRIDGE_URL` (and optional `NOTES_BRIDGE_TOKEN`, defaulting to `API_SECRET_KEY`) to forward `NOTE` captures to `POST <NOTES_BRIDGE_URL>/notes`:

```json
{
  "title": "Idea para el homelab",
  "content": "Probar nuevo nodo...",
  "tags": ["homelab"],
  "target": "daily",
  "source": "QUICK_CAPTURE",
  "url": null,
  "createdAt": "2026-12-18T12:00:00.000Z"
}
```

When `NOTES_BRIDGE_URL` is unset or unreachable, notes queue safely in **Needs Review**.

---

## Google Calendar OAuth (Two-Way Sync)

In addition to read-only iCal feeds, Life OS supports two-way sync with Google Calendar via OAuth 2.0 so newly captured and triaged events are pushed straight to your Google Calendar (and appear on your phone and Home Assistant Calendar Card Pro).

1. In Google Cloud Console, enable the **Google Calendar API** and create **OAuth 2.0 Web Client** credentials.
2. Add the authorized redirect URI:
   `https://<your-lifeos-domain>/api/integrations/google-calendar/oauth`
   (or `http://localhost:3000/api/integrations/google-calendar/oauth` locally).
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (and optionally `GOOGLE_REDIRECT_URI`).
4. Open **Settings → Google Calendar Integration → Connect Google Calendar** and pick your **Default write calendar**.

### cURL Test Command

```bash
curl -X POST http://localhost:3000/api/capture \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_SECRET_KEY" \
  -d '{"text": "Check oil Ford Ranger due Friday #Home"}'
```

---

## Superlist Integration

Two ways to get Superlist tasks into the dashboard:

### 1. Push (agents, MCP, scripts)

`POST /api/integrations/superlist` with a task payload. Batching several
tasks keeps Superlist's task IDs and lists in sync:

```bash
curl -X POST http://localhost:3000/api/integrations/superlist \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_SECRET_KEY" \
  -d '{
    "action": "SYNC_BATCH",
    "listId": "47fc98d0-0372-44e2-a5fe-b7b81381ce4e",
    "tasks": [
      { "id": "250a4226-e265-4550-987f-425160c7ae6a", "title": "Task title", "listId": "47fc98d0-0372-44e2-a5fe-b7b81381ce4e" }
    ]
  }'
```

Tasks synced this way get canonical list-scoped links:

```
https://app.superlist.com/lists/<listId>/tasks/<taskId>
```

### 2. On-demand pull (Settings → "Sync now")

The dashboard can also pull tasks from Superlist itself. Open
**Settings → Superlist Integration → Connect to Superlist** and log in with
your Superlist account in the browser. The dashboard registers an OAuth (PKCE)
client against Superlist, stores the resulting tokens in the database, and
then **Sync now** pulls open tasks from all your lists and upserts them
(existing tasks are updated, including completion status; already-completed
tasks are not re-created).

Access tokens are refreshed automatically using the stored refresh token, so
you only need to reconnect if you revoke access or the refresh token expires.
Use **Reconnect** to authorize a different account and **Disconnect** to clear
stored tokens.

#### Lists map to Life OS Domains

Each Superlist list is synced to a **Life OS Domain** (not a Project):

- A list already linked to a domain is reused (so renames follow the list).
- Otherwise an existing domain with the **same name** (case-insensitive) is
  adopted and linked.
- Otherwise a new domain is created with the list's name and a unique slug.

Tasks inherit the domain of their list on sync. A domain you have manually
reassigned a task to is preserved unless the task moves to a different list.
Linked domains show a red **Superlist list** deep link on the Domains page, and
the Settings panel reports how many domains are linked.

> Note: matching is by exact (case-insensitive) name. A Superlist list called
> `Home` will not automatically adopt an existing domain named `Life / Home`;
> either rename the domain to match the list or delete/rename the list.

If you prefer a static token for automated setups, you can instead set a
Superlist MCP OAuth access token in your environment:

```
SUPERLIST_MCP_TOKEN=your_superlist_mcp_oauth_token
```

The env token is used only when no token has been stored via the in-app
**Connect** flow, and it cannot be auto-refreshed — when it expires you must
replace it and restart. The in-app connect flow is recommended.

#### Recurring tasks map to Life OS Routines

Superlist tasks that have a **recurring due date** are synced as **Life OS
Routines** instead of Tasks, so habits and repeating chores live on the Routines
page. On each sync:

- A recurring task upserts a Routine (matched by its Superlist task id) and any
  Task row previously created for it is removed.
- The first time a routine is created, its **time of day** (Morning / Afternoon
  / Evening) is derived from the task's due time in your Superlist timezone;
  otherwise it defaults to Morning.
- If a task stops repeating in Superlist, its Routine is deactivated (history is
  kept) and the task is synced normally again.
- Routines created from Superlist show a red **Superlist** deep link on the
  Routines page.

Repeat rules are mapped best-effort onto Life OS routines, which only support
Daily / Weekly (weekdays) / Monthly (day of month):

| Superlist `repetition.type` | Life OS Routine |
| --- | --- |
| `daily` | Daily |
| `weekly` | Weekly on `day_of_week` |
| `days_of_week` | Weekly on the selected weekdays |
| `monthly` | Monthly on `day` (0 = last day of month) |
| `nth_weekday_of_month` | Monthly anchored to the next due date's day (approximation) |

Intervals (`every > 1`, e.g. every 2 weeks or every 3 months) are not
representable and are ignored.

#### Completion sync (two-way)

- **Superlist → dashboard:** running **Sync now** marks tasks completed in
  Superlist as Done in the dashboard and refreshes their completion time.
- **dashboard → Superlist:** completing a task in the dashboard immediately
  calls Superlist's `complete_task`, so it is completed in Superlist too.
  Completing a **Routine** created from a recurring Superlist task rolls that
  task forward to its next occurrence.

Superlist's API can complete a task but **cannot reopen** one, so un-completing
a task (or routine) in the dashboard is local-only and never changes Superlist.
If the push fails (not connected, expired token, offline), the local completion
still succeeds and the failure is logged.

#### OAuth endpoints used

| Purpose | Endpoint |
| --- | --- |
| Discovery | `https://app.superlist.com/.well-known/oauth-authorization-server` |
| Authorize | `https://app.superlist.com/oauth/authorize` (PKCE S256) |
| Token | `https://app.superlist.com/oauth/token` (`authorization_code` + `refresh_token`) |
| Register | `https://app.superlist.com/oauth/register` (dynamic client registration) |

---

## Home Assistant Integration

The dashboard can mirror its tasks into a Home Assistant `todo.*` list, so the
tablet dashboard shows the same tasks as Superlist/Life OS, 100% on the local
network. With Superlist connected the chain is
`Superlist -> Life OS -> Home Assistant`.

### Setup

1. In Home Assistant add a **Local To-do** list (Settings → Devices & services →
   Add integration → *Local To-do*), e.g. named `Life OS` (`todo.life_os`). Other
   `todo` providers work only if they support descriptions (the item identity
   is stored in the description as `[lifeos:<task id>]`) and due dates.
2. Create a Long-Lived Access Token (Profile → Security).
3. Set `HA_URL`, `HA_TOKEN` and `HA_TODO_ENTITY` (see `.env.example`, or the
   `lifeos-config` ConfigMap / `lifeos-secrets` Secret in `k8s/`). The sync
   starts at boot and then every `HA_SYNC_INTERVAL_SECONDS`.
4. Optional: `SUPERLIST_AUTOSYNC=true` makes the **server** pull Superlist
   (otherwise it is only pulled while a dashboard tab is open and visible).

### Rules

| Situation | Result |
| --- | --- |
| Open task in scope, not in HA | Added to HA (title, due date, notes) |
| Title / due date / notes changed in the dashboard | HA is updated (dashboard wins) |
| Task linked to Superlist | The HA item description shows `Superlist: <url>` (added or fixed on the next tick) |
| Task completed in the dashboard | HA item set to completed |
| Item completed in HA | Task completed in the dashboard and in Superlist |
| Item deleted in HA | Never re-added (tombstone), so there are no loops |
| Task leaves the scope window or is deleted | Item removed from HA |
| Item created in HA (voice, UI) | Ignored, or imported as a task + Superlist task when `HA_IMPORT_NEW_ITEMS=true` |

Scope: `HA_TODO_SCOPE=due` (default) mirrors overdue tasks, tasks due within
`HA_TODO_HORIZON_DAYS` days and Top 3; `all` mirrors every open task.
Superlist cannot reopen tasks, so reopening one in HA only changes HA.

### API

```bash
# status + result of the last run
curl -H "Authorization: Bearer $API_SECRET_KEY" http://localhost:3000/api/integrations/homeassistant

# run a sync now
curl -X POST -H "Authorization: Bearer $API_SECRET_KEY" http://localhost:3000/api/integrations/homeassistant
```

To make HA changes show up immediately instead of waiting for the next tick,
add a `rest_command` to Home Assistant's `configuration.yaml` and an automation
that calls it. `API_SECRET_KEY` is sent in the `x-api-key` header, read from the `LIFEOS_API_KEY`
environment variable of the Home Assistant container (a default such as `unset`
is required: without one, a missing variable makes Home Assistant reject the
whole configuration):

```yaml
rest_command:
  lifeos_sync:
    url: "https://life-os.example.com/api/integrations/homeassistant"
    method: POST
    headers:
      x-api-key: !env_var LIFEOS_API_KEY unset
    timeout: 30
```

```yaml
alias: Life OS - sync todo
triggers:
  - trigger: todo.item_added
    target: { entity_id: todo.life_os }
  - trigger: todo.item_completed
    target: { entity_id: todo.life_os }
  - trigger: todo.item_removed
    target: { entity_id: todo.life_os }
actions:
  - action: rest_command.lifeos_sync
mode: queued
max: 5
```

A sync that overlaps with a running one answers `502` with
`"A sync is already running"`; that is harmless, the next tick converges.

### Pixel Watch & HA Assist (Voice + Whisper)

1. Set `HA_IMPORT_NEW_ITEMS=true` so tasks spoken on your Pixel Watch into `todo.life_os` (via HA Assist + Whisper) are automatically parsed with the bilingual ES/EN router (due dates, times, priority, `#domain` tags), mirrored to Superlist, and updated back in Home Assistant.
2. Optionally add a `rest_command.lifeos_capture` + HA Assist sentence-trigger automation for direct `/api/capture` routing (tasks, events, and notes):

```yaml
rest_command:
  lifeos_capture:
    url: "https://life-os.example.com/api/capture"
    method: POST
    content_type: application/json
    headers:
      x-api-key: !env_var LIFEOS_API_KEY unset
    payload: '{"text": "{{ text }}", "details": {"source": "HA_ASSIST"}}'
    timeout: 20
```

### Calendar Card Pro Example

Timed tasks (`due_datetime`) and synced Google Calendar events render together in **Calendar Card Pro**:

```yaml
type: custom:calendar-card-pro
entities:
  - entity: calendar.personal
  - entity: todo.life_os
days_to_show: 7
show_past_events: false
```

### Verification

```bash
npx tsc scripts/verify-ha-todo.ts --outDir /tmp/ha-check --module commonjs \
  --target es2020 --moduleResolution node --skipLibCheck
node /tmp/ha-check/scripts/verify-ha-todo.js
```

---

## Note Ingestion (handwritten / digital notes -> Inbox)

`POST /api/ingest/notes` receives the actions found in a processed note (for
example a reMarkable page distilled by a local job) and files each one in the
**Needs Review** inbox instead of creating things blindly. Triage works as
usual: `[OWN]` creates a task (a `reminder` keeps its time of day and the task is
mirrored to Superlist), `[MEETING]` creates a calendar event with the date,
time and place found in the note.

Re-sending the same note is safe: every action has the idempotency key
`<sourceId>:<index>`.

```bash
curl -X POST http://localhost:3000/api/ingest/notes \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_SECRET_KEY" \
  -d '{
    "sourceId": "rm-3f9a1c",
    "title": "Reunión proveedor",
    "summary": "Hablamos de precios",
    "notePath": "Journal-RM/2026-12-16-reunion-proveedor.md",
    "origin": "REMARKABLE",
    "actions": [
      { "kind": "task",     "text": "Pedir presupuesto", "date": "2026-12-20" },
      { "kind": "reminder", "text": "Llamar a Ana", "date": "2026-12-18", "time": "09:30" },
      { "kind": "event",    "text": "Dentista", "date": "2026-12-22", "time": "10:00", "endTime": "10:45" }
    ]
  }'
```

Dates are `YYYY-MM-DD`, times `HH:MM`; invalid actions are reported in
`warnings` and the rest are kept. Validation checks:
`scripts/verify-note-ingest.ts` (same `tsc` + `node` recipe as the other
`verify-*` scripts).

---

## Local Development (Without Docker)

If you have a local PostgreSQL instance running:

```bash
# 1. Install dependencies
npm install

# 2. Push schema and seed database
npm run db:push
npm run db:seed

# 3. Start development server
npm run dev
```

---

## License

MIT License. Open-source technology designed for self-hosting and personal data ownership.
