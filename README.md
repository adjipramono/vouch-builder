# vouch-handover

Automated hotel night-shift handover service. Ingests structured events and free-text logs, reconciles issues across nights, and generates action-first morning reports.

---

## Setup

```bash
npm install
cp .env.example .env
```

Open `.env` and set your Anthropic API key:

```
ANTHROPIC_API_KEY=sk-ant-...
```

The key is only required when the pipeline needs to call the LLM — specifically when `freeTextLog` is non-empty, or when a structured event carries an unrecognised `type`. The rest of the pipeline runs without it.

Start the server:

```bash
npm run dev       # auto-restarts on file change
```

---

## Testing

### 1. Health check

```bash
curl http://localhost:3000/health
```

Expected:

```json
{ "ok": true, "service": "vouch-handover", "ts": "..." }
```

---

### 2. Minimal structured-only request (no API key needed)

The simplest test — a single night, two events, no free text. No LLM is called.

```bash
curl -s -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotelId": "hotel-001",
    "date": "2024-01-15",
    "structuredEvents": [
      {
        "id": "evt-001",
        "timestamp": "2024-01-15T23:45:00Z",
        "type": "complaint",
        "room": "301",
        "guest": null,
        "description": "Noise complaint from guests on floor 3.",
        "status": "open"
      },
      {
        "id": "evt-002",
        "timestamp": "2024-01-16T01:30:00Z",
        "type": "maintenance",
        "room": "214",
        "guest": "Sarah Wong",
        "description": "Hot water not working in room 214.",
        "status": "open"
      }
    ],
    "freeTextLog": ""
  }' | python3 -m json.tool
```

What to check:
- `ok: true`
- `sections.immediate` lists both events
- `sections.stillOpen` is empty on first run (no prior state), non-empty on second run
- `data/state.json` is created / updated with the open issues
- `logs/` contains a new audit file with the raw payload

---

### 3. Run a second night — see issue carry-over

Send a follow-up night for the same hotel. The maintenance issue from night 1 should move to `stillOpen`.

```bash
curl -s -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotelId": "hotel-001",
    "date": "2024-01-16",
    "structuredEvents": [
      {
        "id": "evt-003",
        "timestamp": "2024-01-17T02:10:00Z",
        "type": "maintenance",
        "room": "214",
        "guest": "Sarah Wong",
        "description": "Hot water still not fixed. Plumber coming at 08:00.",
        "status": "open"
      }
    ],
    "freeTextLog": ""
  }' | python3 -m json.tool
```

What to check:
- Room 214 / Sarah Wong matches the issue from night 1 (same room + same guest)
- `state.json` now shows 2 occurrences on that issue

---

### 4. Resolve an issue

```bash
curl -s -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotelId": "hotel-001",
    "date": "2024-01-17",
    "structuredEvents": [
      {
        "id": "evt-004",
        "timestamp": "2024-01-17T23:55:00Z",
        "type": "maintenance",
        "room": "214",
        "guest": "Sarah Wong",
        "description": "Hot water repaired and confirmed working.",
        "status": "resolved"
      }
    ],
    "freeTextLog": ""
  }' | python3 -m json.tool
```

What to check:
- `sections.resolved` lists room 214
- `sections.stillOpen` no longer shows room 214
- The issue is pruned from `state.json`

---

### 5. Free-text log extraction (requires API key)

Sends a raw shift log alongside structured events. Haiku extracts structured events from the free text and stores them in `data/night-log-{hotelId}-{night}.json`.

```bash
curl -s -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotelId": "hotel-001",
    "date": "2024-01-15",
    "structuredEvents": [],
    "freeTextLog": "00:10 — Room 301 still noisy after two warnings.\n01:55 — Room 418 aircon making loud banging noise. Told guest maintenance in morning.\n04:30 — Early checkout room 209. Guest left key at desk."
  }' | python3 -m json.tool
```

What to check:
- `sections.immediate` lists events extracted from the free text
- `data/night-log-hotel-001-2024-01-15.json` is created with the structured version
- Timestamps are in ISO format and placed on the correct calendar date (entries before 08:00 → following day)

---

### 6. Top-level hotel format (real-world data shape)

The route also accepts the full hotel-document format — `hotelId` is resolved from `hotel.id` and events are taken from the top-level `events` array.

```bash
curl -s -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{
    "date": "2026-05-25",
    "freeTextLog": "",
    "hotel": {
      "id": "lumen-sg",
      "name": "Lumen Boutique Hotel",
      "rooms": 40,
      "timezone": "+08:00"
    },
    "events": [
      {
        "id": "evt_0001",
        "timestamp": "2026-05-25T23:14:00+08:00",
        "type": "check_in",
        "room": "204",
        "guest": "Tan Wei Ming",
        "description": "Late check-in, smooth. Keycard issued. Deposit SGD 100 taken on card.",
        "status": "resolved"
      },
      {
        "id": "evt_0002",
        "timestamp": "2026-05-26T00:20:00+08:00",
        "type": "maintenance",
        "room": "112",
        "guest": "Sarah Wong",
        "description": "Aircon not cooling. Guest moved to room 115. Room 112 OUT OF ORDER.",
        "status": "unresolved"
      },
      {
        "id": "evt_0003",
        "timestamp": "2026-05-26T00:35:00+08:00",
        "type": "compliance",
        "room": "204",
        "guest": "Tan Wei Ming",
        "description": "Passport not scanned — scanner offline. Must be submitted.",
        "status": "unresolved"
      }
    ]
  }' | python3 -m json.tool
```

What to check:
- `hotelId` in the response is `"lumen-sg"` (resolved from `hotel.id`)
- Status values `"unresolved"` and `"pending"` are treated as `"open"` without errors
- Timezone-offset timestamps (`+08:00`) are normalised to UTC in state

---

### 7. HTML output

Append `?format=html` to any request and open in a browser for a formatted handover view:

```bash
curl -s "http://localhost:3000/handover?format=html" \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{
    "hotelId": "hotel-001",
    "date": "2024-01-15",
    "structuredEvents": [
      {
        "id": "evt-001",
        "timestamp": "2024-01-15T23:45:00Z",
        "type": "incident",
        "room": "301",
        "guest": "James Lee",
        "description": "Guest fell in bathroom. Declined ambulance, said he was fine.",
        "status": "open"
      }
    ],
    "freeTextLog": ""
  }' > /tmp/handover.html && open /tmp/handover.html
```

---

### 8. Error cases

**Missing date:**
```bash
curl -s -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{"hotelId":"hotel-001","structuredEvents":[]}' | python3 -m json.tool
```
Expected: `{ "ok": false, "error": { "message": "date is required..." } }`

**Missing events:**
```bash
curl -s -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{"hotelId":"hotel-001","date":"2024-01-15"}' | python3 -m json.tool
```
Expected: `{ "ok": false, "error": { "message": "events are required..." } }`

---

## Verifying state and logs

After any successful run, check:

```bash
# All open issues currently tracked
cat data/state.json | python3 -m json.tool

# Most recent ingestion audit log
ls -lt logs/ | head -3
cat logs/<latest-file>.json | python3 -m json.tool

# Structured free-text events (if freeTextLog was non-empty)
cat data/night-log-hotel-001-2024-01-15.json | python3 -m json.tool
```

To reset state between test runs:

```bash
rm -f data/state.json
```

---

## Input formats

### Supported body shapes

| Format | When to use |
|--------|-------------|
| `{ hotelId, date, structuredEvents: [...] }` | Standard / legacy |
| `{ hotelId?, date, structuredEvents: { hotel: {id}, events: [...] } }` | Wrapped object |
| `{ hotel: { id, name }, date, events: [...] }` | Full hotel-document format |

### Accepted status values

| Input value | Treated as |
|-------------|------------|
| `"open"` | open |
| `"resolved"` | resolved |
| `"unknown"` | unknown |
| `"unresolved"` | open |
| `"pending"` | open |

### Event types

See `src/utils/event-types.js` for the full 21-type taxonomy. Any unrecognised type triggers an LLM reclassification call; if that also fails, the event is typed as `"other"`.

---

## Scripts

```bash
npm run dev        # start with --watch (auto-restart on file change)
npm run start      # production start
npm run lint       # ESLint check
npm run lint:fix   # ESLint auto-fix
```

---

## Architecture

See `CLAUDE.md` for coding rules and `DECISIONS.md` for design decisions and known limitations.

Pipeline: **Ingest → Normalize → Reconcile → Generate → Output**

| Stage | File | What it does |
|-------|------|-------------|
| Ingest | `pipeline/ingest.js` | Accepts request data, writes audit log to `logs/` |
| Normalize | `pipeline/normalize.js` | Coerces structured events; LLM-extracts and persists free-text events |
| Reconcile | `pipeline/reconcile.js` | Matches events to open issues, appends occurrences, prunes resolved |
| Generate | `pipeline/generate.js` | Builds four-section handover report from reconciled data |
