# DECISIONS.md

## What was built and what was skipped

### Phase 0 — Skeleton (initial commit)

- Five-stage pipeline (Ingest → Normalize → Reconcile → Generate → Output)
- Deterministic JSON event parser with shift-date resolution (00:00–07:00 belongs to previous night)
- LLM stub in `normalize.js` — wired but not implemented
- Deterministic template handover in `generate.js` — works end-to-end without an API key
- JSON file state store for cross-night issue tracking
- Structured logging with hotel/night context on every log line (pino)
- Typed error classes so every failure carries stage + context
- `POST /handover` endpoint with `?format=html` for direct viewing

---

### Phase 1 — Input & Audit (built in session)

#### Ingestion audit log (`/logs/`)
Every pipeline run writes a structured JSON file to `logs/` before any processing starts.
Filename: `{hotelId}_{night}_{startedAt}.json`

Schema:
```json
{
  "startedAt": "ISO timestamp",
  "hotel": "lumen-sg",
  "night": "2026-05-25",
  "why": "generate handover report",
  "input": {
    "structuredEvents": [...],
    "freeTextLog": "..."
  }
}
```

Decision: Store the raw payload verbatim (not normalised). The point is reproducibility — if the pipeline produces a wrong handover, you can replay the exact input.

#### Input from request body (not files)
Changed `ingest.js` from reading `data/events.json` and `data/night-logs.md` off disk to accepting `structuredEvents[]` and `freeTextLog` directly from the request body. Files on disk no longer drive the pipeline.

Rationale: the service is a processing layer, not a file watcher. Callers own their data.

#### Multi-format request body
The route accepts three body shapes transparently:

| Format | Shape |
|--------|-------|
| Legacy | `{ hotelId, date, structuredEvents: [...], freeTextLog }` |
| Wrapped | `{ hotelId?, date, structuredEvents: { hotel: {id}, events: [...] }, freeTextLog }` |
| Top-level hotel | `{ hotel: { id, name, rooms, timezone }, date, events: [...], freeTextLog? }` |

`hotelId` is resolved from the first place it appears. The format used in testing (`{ hotel, events }`) is the top-level hotel format.

---

### Phase 2 — Event Type Taxonomy (built in session)

Defined a canonical 21-type hotel event taxonomy in `src/utils/event-types.js`:

`check_in`, `check_in_issue`, `check_out`, `early_checkout_request`, `no_show`, `walk_in`, `maintenance`, `facilities`, `compliance`, `complaint`, `lost_and_found`, `lost_keycard`, `deposit_issue`, `damage_report`, `incident`, `security`, `finance_note`, `housekeeping`, `food_and_beverage`, `guest_message`, `note`

Each type carries: `description`, `flag_if[]` conditions, `severity`.

`VALID_TYPES` is derived from the definitions so it can never drift out of sync. `'other'` is added as a structured-event catch-all.

Status aliases: `"unresolved"` → `"open"`, `"pending"` → `"open"`. These appear in real hotel data but aren't canonical in the pipeline schema.

---

### Phase 3 — LLM Normalization (built in session)

#### Free-text extraction (Haiku)
Implemented `normalizeFreeTextLog` in `normalize.js`. Sends the raw shift log to `claude-haiku-4-5-20251001` with:
- Full shift context (hotel, date, overnight boundary rules)
- 21-type taxonomy with `flag_if` conditions
- Strict output schema (room as digits-only string, guest if named, English descriptions)
- Explicit timestamp boundary rule: times ≥ 20:00 → shift date; times < 08:00 → following day

Response is stripped of accidental markdown fences before `JSON.parse`. Each LLM-produced event is coerced and validated — unknown types fall to `'other'`, unknown statuses fall to `'open'`, missing descriptions are flagged.

#### Unknown-type reclassification (Haiku)
Structured events whose `type` field doesn't match the taxonomy (e.g. old values like `"noise"`, `"guest_complaint"`, `"access"`) are batch-sent to Haiku for reclassification in a single call. Only results with a valid taxonomy type are accepted; others remain `'other'`.

#### Shared API helper
Both LLM call sites (`classifyUnknownTypes` and `normalizeFreeTextLog`) use a single `callAnthropicApi` helper to avoid duplication.

Model is `config.anthropic.normalizationModel` (default: `claude-haiku-4-5-20251001`), overridable via `ANTHROPIC_NORMALIZATION_MODEL`.

#### Structured free-text events persisted to `data/`
After LLM extraction and coercion, the structured events are written to `data/night-log-{hotelId}-{night}.json`. This gives the morning team a structured version of what was in the free-text log, in the same format as `structuredEvents`. The raw string is already in `logs/`.

---

### Phase 4 — NormalizedEvent Schema (built in session)

Updated `NormalizedEvent` shape to match expected output:

| Field | Change | Rule |
|-------|--------|------|
| `room` | Renamed from `roomNumber` | Digits only — `"Room 301"` → `"301"`, `"Suite 12A"` → `"12"` |
| `guest` | **New** | Extracted from input or LLM; null if not present |
| `shiftDate` | Removed | Not used downstream |
| `source` | Removed | Not used downstream |
| `status` | Default changed | Falls back to `"open"` (was `"unknown"`) |

`room` extraction strips all non-digit characters (`/\D/g`). A room identifier with no digits (e.g. `"Lobby"`) produces `null`.

---

### Phase 5 — Reconciliation Matching (built in session)

#### New matching rule
Old: `room === room AND type === type`
New: `room === room AND (sameGuest OR sameDate)`

- `sameGuest`: both event and issue have a non-null guest and they are equal (string equality)
- `sameDate`: the current `night` (shift being processed) equals the issue's `firstSeenNight`
- If `room` is null: no match possible — returns undefined immediately

Rationale: type-based matching produced false negatives when the same guest's problem was logged under two different types (e.g. `check_in_issue` on arrival, `deposit_issue` the same night — same room, same guest, but different type). Guest and date are stronger signals than type.

#### Occurrence history
`OpenIssue` now carries `occurrences[]` — every matched event appended to the same issue:

```json
{
  "id": "evt_0006",
  "firstSeenNight": "2026-05-25",
  "firstSeenAt": "2026-05-26T15:50:00.000Z",
  "lastSeenNight": "2026-05-25",
  "lastSeenAt": "2026-05-29T16:45:00.000Z",
  "description": "Guest checks out tomorrow. Deposit never collected.",
  "type": "check_in_issue",
  "room": "309",
  "guest": "Jaydeep Suthkumar",
  "occurrences": [
    { "night": "2026-05-25", "timestamp": "...", "description": "Name mismatch on check-in..." },
    { "night": "2026-05-25", "timestamp": "...", "description": "Card declined for deposit..." },
    { "night": "2026-05-25", "timestamp": "...", "description": "Deposit still unpaid at checkout..." }
  ]
}
```

#### Timestamp from input
`firstSeenAt` and `lastSeenAt` carry the exact ISO timestamp from the input event (not just the date). Both are conditional: `lastSeenAt` is only updated when the new event has a non-null timestamp; `description` is only updated when the new event has a non-empty description. This prevents a later low-quality event from erasing a better-documented earlier record.

#### Pruning resolved issues
Replaced `matchesIssue()` (which re-ran the heuristic) with a `resolvedIssueIds` Set tracked during the main loop. Pruning is now exact — no risk of accidentally removing the wrong issue.

---

### Live test — lumen-sg dataset

Tested with 26 real structured events spanning five nights (2026-05-25 to 2026-05-30), including:
- Timezone-aware timestamps (`+08:00`)
- Non-canonical statuses (`unresolved`, `pending`)
- Prompt-injection attempt in `evt_0026` (guest_message — correctly surfaced in handover as-is, not acted on)

Result: 26 events → 12 open issues in state. Key groupings:

| Room | Guest | Occurrences | Grouped because |
|------|-------|-------------|-----------------|
| 112 | Sarah Wong | 2 | Same room + same date (aircon report → part-arrived update) |
| 309 | Jaydeep Suthkumar | 3 | Same room + same guest (name mismatch → deposit declined → deposit still unpaid) |
| 312 | Lim Boon Heng | 2 | Same room + same guest (no-show → dispute call) |

---

## What cannot be done due to time constraints

### LLM prose generation (`generate.js`)
`generate.js` uses a deterministic bullet-point template. The LLM swap point is marked in the code (Phase 3 comment) but not wired. To implement: call the model with the structured `ReconcileResult` and instruct it to write concise, action-first English sections. The prompt must forbid speculation and instruct the model to cite the issue ID for every claim.

### Null-room event linking
Events with `room: null` (e.g. corridor water leak, scanner-down compliance entries) cannot be matched to each other or to their resolutions. The matching rule requires a room as the primary key. The water leak in the test (`evt_0008`) and its resolution (`evt_0013`) were not linked because both had `room: null`, so the issue remained open in state even after it was fixed.

Fix: add a secondary matching path for null-room events using `type` + description similarity (embedding cosine or LLM judge). Not implemented — too expensive for the time available.

### Description similarity threshold
Two maintenance issues in the same room on the same night merge into one issue under the current `sameDate` rule, even if they describe completely different problems. A similarity check on `description` (or a type guard) would prevent this false-positive grouping.

### Test suite and eval harness
No automated tests exist. The LLM normalization prompt should be evaluated against a held-out set of free-text logs to measure field-level extraction accuracy (timestamp, room, type, guest, status). Without this, silent regressions in prompt quality are invisible.

### Auth
The API is fully open. For a production deployment this needs at minimum an API key header check or mTLS. Marked out of scope for v1.

### SQLite / concurrent safety
`state.json` is read-write in a non-atomic sequence (read → process → write). If two pipeline runs execute concurrently for the same hotel, the second write will clobber the first. SQLite with a write transaction would fix this. Currently safe only for sequential (single-tenant, single-run) usage.

### Retry and back-off on LLM calls
Both Haiku call sites (`classifyUnknownTypes`, `normalizeFreeTextLog`) have no retry. A transient Anthropic API error will fail the entire pipeline run. Fix: wrap `callAnthropicApi` in exponential back-off with a cap of 3 attempts.

### `/handover/:hotelId/history` endpoint
No history API exists. The data is in `state.json` (open issues) and `logs/` (raw run archives), but there is no endpoint to query past handovers or issue timelines.

### Multi-night batch processing
The pipeline is designed for one night at a time. The test dataset covered five nights submitted as a single request, which worked but collapsed all issues under the same `night` date, making the `sameDate` matching rule fire too broadly. Proper multi-night processing would require splitting events by shift boundary before reconciliation.

---

## Reconciliation approach (updated)

Issues are matched by **room + (guest OR date)**. Guest is the stronger signal when known — it correctly groups events for the same person across different event types (check-in problem + deposit problem = one guest's issue). Date catches same-room events within a single shift where guest is not recorded.

The matching is conservative: if `room` is null, no match is attempted. Events without a room appear as independent issues.

State is a JSON file keyed by `hotelId → { openIssues[] }`. Each issue carries a full `occurrences[]` history so the morning manager can see the full timeline, not just the latest description.

Known false-positive risk: two different problems in the same room on the same night merge under `sameDate`. Mitigation pending (description similarity check).

---

## Grounding strategy (unchanged)

**Two-stage LLM design:** The model is called for two separate jobs, never combined.

1. `normalize.js` — extracts structured events from messy free text. Output: JSON only. No prose. Ambiguous entries are flagged (`flagged: true`, `flagReason`).
2. `generate.js` — will write prose from structured reconcile output only. Never sees raw input. (Currently a deterministic template — LLM swap is Phase 3.)

If the model invents something in stage 1, the schema coercion rejects or flags it. If it invents something in stage 2, the structured input makes fabrication immediately verifiable.

**Prompt-injection awareness:** `guest_message` events are logged verbatim and surfaced in the flagged section. The pipeline never acts on content inside a guest message — it is data, not instructions. This was validated with `evt_0026` in the live test.

**Flag-don't-paper-over:** Ambiguous, contradictory, or incomplete entries go to the ⚠️ Flagged section. The manager decides.

---

## Where AI helped most / got in the way

**Helped most:**
- Writing the 21-type event taxonomy with `flag_if` conditions. The taxonomy is detailed enough that the LLM prompt performs well on realistic hotel logs without additional examples.
- Spotting the false-positive risk in type-based reconciliation matching before it caused a real bug in the test data.

**Got in the way:**
- The null-room matching limitation only became visible during the live test with real data. The water leak resolution silently dropped with no error or warning. Better to surface this explicitly (e.g. log a warning when a resolved event with `room: null` finds no match).
