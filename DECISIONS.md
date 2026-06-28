# DECISIONS.md

## What I built and what I skipped

### Built
- Five-stage pipeline (Ingest → Normalize → Reconcile → Generate → Output)
- Deterministic JSON event parser with shift-date resolution (00:00–07:00 belongs to previous night)
- LLM stub in `normalize.js` ready for free-text extraction
- Deterministic template handover in `generate.js` — works end-to-end without an API key
- JSON file state store for cross-night issue tracking
- Structured logging with hotel/night context on every log line
- Typed error classes so every failure carries stage + context
- `POST /handover` endpoint with `?format=html` for direct viewing

### Deliberately skipped (v1)
- **LLM calls** — stubs are wired; implementation is Phase 1 work
- **Auth** — internal service; not needed for the test
- **SQLite** — JSON file is honest and sufficient; noted as the next step
- **Retry/back-off on LLM** — important for production; skipped for 2-hour scope
- **Test suite** — the normalization prompt needs held-out eval; not in v1

---

## Reconciliation approach

Issues are matched across nights by **room number + event type** (e.g. room 214 + maintenance).
This is a conservative heuristic — if there's any ambiguity, we do not auto-resolve.
A missed match appears in `stillOpen`; the manager resolves it manually.
The state store is a JSON file keyed by hotelId, updated atomically after each pipeline run.

Limitations: two separate maintenance issues in the same room on the same night would incorrectly merge. Fix: add a similarity threshold on description text (cosine similarity or LLM judgement) in hours 3–6.

---

## Grounding strategy

**Two-stage LLM design:** The model is called twice for different jobs, never combined.

1. `normalize.js` — model extracts structured events from messy free text. Output: JSON only. No prose. If it can't extract something confidently, it sets `flagged: true` with a reason.
2. `generate.js` — model writes prose from the structured reconcile output only. It never sees raw input. The prompt explicitly forbids speculation.

This means: if the model invents something in stage 1, the structured schema rejects it or flags it. If it invents something in stage 2, the prompt constraint is violated — and since stage 2 input is structured, any fabrication is immediately verifiable against the source.

**Flag-don't-paper-over:** Ambiguous, contradictory, or incomplete entries are surfaced in the ⚠️ Flagged section. The manager decides — the system does not.

---

## Where AI helped most / got in the way

*(Fill in after implementation)*

---

## Hours 3–6

- Wire up both LLM stages (normalize + generate)
- Add description-similarity matching in reconcile to reduce false positives
- Replace state.json with SQLite for concurrent hotel safety
- Add retry + exponential back-off on LLM calls
- Add a `/handover/:hotelId/history` endpoint
- Write eval harness: run normalize prompt against 10 held-out log samples, measure field accuracy

---

## One thing that surprised me

*(Fill in after implementation)*
