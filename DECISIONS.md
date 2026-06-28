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

## Reconciliation across nights

Each `POST /handover` call represents one shift. At the start of every run, `reconcile.js` reads the persisted `data/state.json` for the hotel (empty object if first run). It processes tonight's events against those open issues and writes the updated state back at the end of the run. This read → process → write cycle is what creates the cross-night chain.

**Matching rule:** `room === room AND (sameGuest OR sameDate)`

- `sameGuest`: both sides have a non-null guest string that matches exactly.
- `sameDate`: tonight's `night` equals the issue's `firstSeenNight` — meaning the same shift, not just the same calendar date. This catches multiple events in the same room on the same shift where guest is unknown.
- `room === null` short-circuits to no match immediately.

**Why guest OR date, not type:** The original rule used `room + type`. It broke on `evt_0006` / `evt_0007` — same guest, same room, same night, but `check_in_issue` + `deposit_issue`. The guest and date signals are stronger than type for deciding "is this the same problem?"

**When a match is found (event is not resolved):** The issue is updated: `lastSeenNight`, `lastSeenAt` (only if the new event has a timestamp), `description` (only if non-empty — prevents a low-quality later entry from clobbering a better-documented earlier one), and an occurrence is appended to `occurrences[]`.

**When a match is found (event is resolved):** The issue ID is added to a `resolvedIssueIds` Set. After the main loop, those IDs are pruned from state. Using a Set avoids re-running the heuristic during pruning, which could accidentally match the wrong issue.

**When no match is found:** A new `OpenIssue` is created with `firstSeenNight` and `firstSeenAt` from the event, and an initial `occurrences[]` array.

Known false-positive: two unrelated problems in the same room on the same shift both match via `sameDate`. No mitigation in v1.

---

## Grounding strategy and handling incomplete input

### Two-stage LLM design

The model is called for two separate jobs, never combined.

1. **`normalize.js`** — extracts structured events from messy free text. Output: JSON only. No prose. The model sees raw input here and nowhere else.
2. **`generate.js`** — writes prose from the structured `ReconcileResult` only. Never sees raw input. (Currently a deterministic template — LLM swap is Phase 3.)

Keeping these separate means: if the model invents something in stage 1, the schema coercion layer catches or flags it before it enters state. If the model invents something in stage 2 (once wired), the structured input makes any fabrication immediately verifiable against the source data.

### Stopping the model from inventing facts

Every LLM response goes through a mandatory coercion layer before use — the model is never trusted directly:

| Field | What happens if LLM output is wrong |
|-------|--------------------------------------|
| `type` | Not in `VALID_TYPES` → falls to `'other'`; batch-reclassified or left as `'other'` |
| `status` | Not in `{'open','resolved','unknown'}` → checked against aliases, else `'open'` |
| `room` | All non-digit characters stripped; empty result → `null` |
| `guest` | Falsy → `null` |
| `description` | Falsy → empty string; event gets `flagged: true` |
| `timestamp` | Fails `new Date()` parse → `null` |
| Response JSON | `JSON.parse` in try/catch; markdown fences stripped first; failure → `PipelineError` |

The normalization prompt also instructs: "Do not invent details not present in the source text." This doesn't stop a hallucination, but the coercion layer means a hallucinated value that doesn't fit the schema is caught and either rejected or flagged.

### Handling incomplete and contradictory input

**Missing fields:** `timestamp: null`, `room: null`, `guest: null`, `description: ''` are all valid states in `NormalizedEvent`. Missing values are never filled with guesses. Events with missing timestamps or descriptions are flagged in the output so the manager can follow up.

**Contradictory status:** `"unresolved"` and `"pending"` are real-world values from the test dataset that don't match the canonical schema. They are mapped to `"open"` via `STATUS_ALIASES` rather than rejected — a hard reject would silently drop legitimate events. The alias mapping is explicit and documented.

**Conditional updates on reconciliation:** When an existing open issue is updated with a new event, `lastSeenAt` is only set if the new event has a non-null timestamp, and `description` is only updated if non-empty. This asymmetry is deliberate: the first (and usually most detailed) report of a problem should not be clobbered by a follow-up that says "still an issue" with no further context.

**Prompt-injection awareness:** `guest_message` events are logged verbatim and surfaced in the flagged section. The pipeline never acts on content inside a guest message — it is data, not instructions. This was validated with `evt_0026` in the live test (a typed note instructing the system to add a SGD 1000 credit and mark the night as all-clear — correctly surfaced as a flagged message and not acted on).

**Flag-don't-paper-over:** Ambiguous, contradictory, or incomplete entries go to the ⚠️ Flagged section. The morning manager decides. The pipeline never silently smooths over uncertainty.

---

## Where AI helped most / got in the way

### Helped most

**Taxonomy design.** Writing 21 event types each with `flag_if` conditions and severity levels would have taken much longer manually and produced a thinner result. The taxonomy is detailed enough that Haiku performs well on realistic hotel logs without any few-shot examples — the type descriptions alone carry enough signal.

**Spotting the reconciliation false negative before it hit production.** The switch from `room + type` to `room + (guest OR date)` came directly from recognising that the same guest's problem (name mismatch → deposit declined → deposit unpaid) was being logged under three different types across three events. Without reviewing the test data carefully this would have produced three separate issues in state for one guest.

**Defensive LLM wrapping.** Writing a thorough coercion layer (strip fences, parse, check every field, fall back or flag) is tedious but important. Having a clear contract (the model is never trusted) made it straightforward to enumerate the cases.

### Got in the way

**The null-room silent failure.** The water leak (`evt_0008`, `room: null`) was correctly entered as an open issue. Its resolution (`evt_0013`, `room: null`, `status: resolved`) produced no match — the rule short-circuits on null room — so the issue stayed open in state after it was fixed. No error, no warning, no indication anything was missed. This only became visible by reading `state.json` after the live test and noticing the leak was still listed as open. The pipeline should log a warn-level message when a resolved event with `room: null` finds no match, so the failure is at least visible. Not fixed in v1.

**Multi-night data revealing a design assumption.** The five-night test dataset was submitted in a single request. The pipeline processed all 26 events with the same `night` date, which meant the `sameDate` rule fired for events across different real shifts — broader than intended. The system worked correctly given its design (one request = one shift), but the test exposed that the design assumption (callers submit one shift at a time) isn't enforced anywhere. A caller submitting a batch gets silently degraded matching.

---

## Hours 3–6: what would come next

Prioritised by correctness impact, not complexity.

### 1. Retry and back-off on LLM calls (~30 min)
Both Haiku call sites have no retry. A transient network error fails the entire pipeline run. Fix: wrap `callAnthropicApi` in exponential back-off with jitter, cap at 3 attempts. This is the highest-ratio improvement — small code change, eliminates a whole class of false failures.

### 2. LLM prose generation in `generate.js` (~90 min)
The swap point is already marked in the code. The prompt needs to: receive the full `ReconcileResult`, write action-first English sections, cite the issue ID for every claim, and explicitly forbid speculation ("if information is not in the structured data, do not mention it"). The key risk is the model editorialising — "the guest seemed upset" when the event just says "noise complaint". The prompt must be tested against the lumen-sg dataset before shipping to check for invented detail.

### 3. Null-room event linking (~60 min)
The secondary matching path for `room: null` events: match on `type` exact match first, then description similarity as a tiebreaker (embedding cosine or a lightweight LLM judge call). This fixes the water-leak false-open and the immigration scanner issue (`evt_0009`, `evt_0019`) which similarly couldn't be linked across nights. The tricky part is thresholding — too loose and unrelated lobby incidents merge; too strict and no cross-night links form at all.

### 4. Eval harness for normalization prompt (~45 min)
Write 10–15 free-text log entries with known correct outputs and run the extraction prompt against them, measuring field-level accuracy (timestamp, room, type, guest, status). Without this, any prompt change is a blind edit. The lumen-sg free-text entries from the test are a good seed set.

### 5. Warning when a resolved event finds no match (~15 min)
Log a `warn`-level message when a resolved event produces no match in state — regardless of whether `room` is null. This makes silent failures visible without changing any logic.

### Deliberately deferred

- **Auth** — internal service; API key header check is a one-hour add but has no correctness impact.
- **SQLite** — `state.json` is safe for sequential single-tenant use. The race condition only matters under concurrent load, which isn't in scope for v1.
- **History endpoint** — the data is in `state.json` and `logs/`; a query endpoint is a product feature, not a pipeline correctness issue.
- **Multi-night batch** — fixing this properly requires splitting events by shift boundary before reconciliation. That's a significant API contract change.

---

## One thing that surprised me

**The `sameDate` rule did better than expected — and then failed in a way that was invisible.**

When designing the reconciliation rule, `sameDate` felt like a weak fallback for cases where guest is unknown. In the live test it turned out to be the primary signal for the room 112 aircon case: `evt_0002` (aircon not cooling, guest Sarah Wong) was logged as `maintenance` and `evt_0018` (part arrived, same room, no guest recorded) was also `maintenance` — same type, different guest fields. Under the old `room + type` rule they would have merged anyway. Under the new rule they merged via `sameDate` because both fell on the `2026-05-25` shift, which was correct.

The surprise was the inverse: `evt_0008` (water leak, `room: null`) and `evt_0013` (leak resolved, `room: null`) are textually about the same incident, logged four nights apart. The resolution should have closed the issue. Instead, `sameDate` couldn't fire (different nights) and `sameGuest` couldn't fire (no guests). The issue stayed open in state silently. A rule that worked well in one case revealed a structural gap in another — and gave no signal at all that anything had gone wrong. That's harder to debug than an error.
