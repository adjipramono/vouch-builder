# CLAUDE.md — Vouch Handover Service

This file is the source of truth for AI-assisted development on this codebase.
Read it before every request. Follow every rule without exception.

---

## Project overview

A Node.js backend service that automatically generates night-shift hotel handover
reports for morning managers. It ingests structured JSON events and free-text
markdown logs, reconciles issues across multiple nights, and produces action-first
handover reports grounded entirely in the source data.

**The one rule that overrides everything else:**
> Every statement in the handover must trace back to a source event.
> The LLM must never invent, infer, or extrapolate. Flag gaps; never fill them.

---

## Stack

| Concern        | Choice           | Why                                     |
|----------------|------------------|-----------------------------------------|
| Runtime        | Node.js ≥ 20     | Native ESM, `--watch` for dev           |
| Framework      | Express 4        | Minimal, well-understood                |
| Logging        | pino             | Structured JSON, fast, child loggers    |
| Linter         | ESLint 9 (flat)  | Catches real bugs, not just style       |
| Module system  | ESM (`"type":"module"`) | No CJS, no `.cjs` exceptions      |
| LLM client     | Native `fetch`   | No SDK overhead; call `api.anthropic.com` directly |

---

## Project structure

```
src/
  server.js          Entry point — binds port only
  app.js             Express setup, middleware, error handler
  config.js          All env vars — import this, never process.env directly
  logger.js          Pino logger factory
  pipeline/
    index.js         Orchestrator — runs all stages, emits structured logs
    ingest.js        Stage 1: accept request-body data, write ingestion log
    normalize.js     Stage 2: deterministic parse + LLM free-text extraction
    reconcile.js     Stage 3: compare tonight vs state store
    generate.js      Stage 4: produce handover report
  routes/
    handover.js      POST /handover
  utils/
    errors.js        Typed error classes
    ingestion-log.js Writes per-run JSON audit log to logs/
data/
  state.json                          Persisted issue state (gitignored)
  night-log-{hotelId}-{night}.json   Structured free-text events extracted by LLM (gitignored)
logs/
  *.json             Per-run ingestion audit logs (gitignored); contain the raw input payload
```

---

## JavaScript rules

### Module system
- **ESM only.** Every file uses `import`/`export`. No `require()`, no `module.exports`.
- Every import must include the `.js` extension: `import { x } from './utils/errors.js'`.
- No dynamic `import()` unless absolutely necessary (and comment why).

### Variables and scope
- **`const` by default.** Use `let` only when the variable is reassigned.
- Never use `var`.
- Destructure where it reduces noise: `const { hotelId, date } = req.body`.

### Functions
- Prefer named function expressions or arrow functions. Avoid anonymous callbacks in async flows.
- All async functions must be `async`/`await`. No raw `.then()` chains.
- Never `return await` — just `return` the promise unless you need the value in a `try/catch` in the same function.
- Handle all promise rejections — either `try/catch` or pass to `next(err)` in route handlers.

### Error handling
- **Always throw typed errors.** Use the classes in `src/utils/errors.js`.
- Never throw a plain string: ~~`throw 'something went wrong'`~~.
- Never catch and silently swallow errors.
- In Express routes, all errors go through `next(err)` — never call `res.json()` in a catch block.

### Naming
- Files: `kebab-case.js`
- Variables and functions: `camelCase`
- Classes and types: `PascalCase`
- Constants (true compile-time constants): `SCREAMING_SNAKE_CASE`
- Private helpers within a module: prefix with `const` at module scope — no underscore prefix needed since ESM handles visibility

### JSDoc
- Every exported function must have a JSDoc comment with `@param` and `@returns`.
- Use `@typedef` for shared data shapes; prefer inline object types for one-off shapes.
- Do not document the obvious — document the *why*, not the *what*.

### Logging
- **Never use `console.log`.** Always use the pino logger.
- Import `createLogger` and bind hotel/night context: `const log = createLogger({ hotel, night })`.
- Every log entry that crosses a stage boundary must include `{ stage }`.
- Log at `info` for stage transitions, `warn` for flagged/unexpected data, `error` for failures.

### Config
- **Never read `process.env` outside `src/config.js`.**
- If you need a new env var, add it to `config.js` and document it in `.env.example`.

---

## Pipeline rules

The five-stage pipeline is the core of the service. Each stage has one job:

| Stage       | File             | What it does                          | What it must NOT do                  |
|-------------|------------------|---------------------------------------|--------------------------------------|
| Ingest      | `ingest.js`      | Accept request-body data, write audit log | Parse, interpret, call any API   |
| Normalize   | `normalize.js`   | Parse into NormalizedEvent schema; LLM-extract freeTextLog and persist to data/ | Write prose, call generate |
| Reconcile   | `reconcile.js`   | Compare tonight vs state              | Read input files, call LLM           |
| Generate    | `generate.js`    | Write handover from structured data   | Read raw input, guess missing data   |
| Orchestrate | `pipeline/index.js` | Run stages, log transitions        | Contain business logic               |

**Grounding rule (non-negotiable):**
The LLM in `normalize.js` extracts structured data only — no prose.
The LLM in `generate.js` writes prose from structured data only — no raw input.
These two stages must never merge.

**Flag, never paper over:**
If an event is ambiguous, contradictory, or incomplete → set `flagged: true` with a `flagReason`.
The handover must surface flagged items explicitly. Never silently drop or smooth over them.

---

## LLM usage

### Where the LLM is used
1. `normalize.js` — extracting structured events from free-text logs (possibly non-English)
2. `generate.js` — writing prose handover sections from structured reconciled data

### How to call the API
Use native `fetch` against `https://api.anthropic.com/v1/messages`.
Model: always `config.anthropic.model` (default: `claude-sonnet-4-6`).
Never hardcode the model string in call sites.

### Prompt discipline
- Normalization prompt: must request JSON array output only, no preamble, no markdown fences.
- Generation prompt: must instruct the model to use only the provided data, flag uncertainty
  explicitly, never speculate.
- Parse LLM responses defensively — wrap `JSON.parse` in try/catch and treat parse failures
  as `PipelineError`.

### Validation after LLM call
After any LLM JSON response, validate the shape before using it.
Reject or flag any event that doesn't conform to `NormalizedEvent` — don't trust the model.

---

## API contract

### `POST /handover`
```
Body: {
  "hotelId":          "string",          // required
  "date":             "YYYY-MM-DD",      // required — shift-start date
  "structuredEvents": [ ...objects ],    // required — array of raw event objects
  "freeTextLog":      "string"           // optional — free-text shift log (markdown); defaults to ""
}
Success: { "ok": true, "data": { hotelId, night, generatedAt, sections } }
Error:   { "ok": false, "error": { "message": "...", "stage": "..." } }
```

Add `?format=html` to get the rendered HTML handover instead of JSON.

The raw payload is persisted verbatim to `logs/` on every request for debugging.

### `GET /health`
```
{ "ok": true, "service": "vouch-handover", "ts": "<ISO>" }
```

### Sample curl
```bash
curl -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotelId": "hotel-001",
    "date": "2024-01-15",
    "structuredEvents": [
      { "id": "evt-001", "timestamp": "2024-01-15T23:45:00Z",
        "type": "noise", "description": "Noise complaint floor 3",
        "roomNumber": "301", "status": "open" }
    ],
    "freeTextLog": "00:10 — Room 301 still noisy after two warnings."
  }'

# HTML view — add ?format=html
curl "http://localhost:3000/handover?format=html" \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{ "hotelId":"hotel-001", "date":"2024-01-15", "structuredEvents":[], "freeTextLog":"" }'
```

---

## ESLint rules (summary)

See `eslint.config.js` for the full config. Key rules:

| Rule                    | Setting  | Reason                                     |
|-------------------------|----------|--------------------------------------------|
| `no-var`                | error    | Only `const`/`let`                         |
| `prefer-const`          | error    | Default to immutable                       |
| `no-unused-vars`        | error    | Dead code is noise                         |
| `eqeqeq`               | error    | Never `==`                                 |
| `no-return-await`       | error    | Redundant and wastes microtask             |
| `no-console`            | warn     | Use pino                                   |
| `semi`                  | error    | Always semicolons                          |
| `quotes`                | error    | Single quotes                              |
| `comma-dangle`          | error    | Trailing commas in multiline               |

Run before every commit: `npm run lint`
Auto-fix where possible: `npm run lint:fix`

---

## Development workflow

```bash
# Install
npm install

# Copy env
cp .env.example .env
# Fill in ANTHROPIC_API_KEY

# Run (auto-restarts on change)
npm run dev

# Lint
npm run lint
```

---

## What is deliberately out of scope (v1)

- **Auth / API keys** — the service is internal; add in v2
- **Multi-tenant isolation** — single hotel for now; state.json is keyed by hotelId
- **Database** — state.json is sufficient; swap for SQLite when concurrency matters
- **Retry logic on LLM calls** — add in hours 3–6
- **Test suite** — the LLM extraction prompt needs eval on held-out examples; not in v1
- **File watching / real-time ingestion** — pull model (curl) only for now

---

## Commit discipline

- Commit after each pipeline stage is working, not at the end.
- Commit message format: `[stage] what changed` (e.g. `[normalize] add LLM free-text extraction`)
- Never squash history — Vouch reads commit history as part of evaluation.
- `DECISIONS.md`, `AGENTS.md`, and `CLAUDE.md` must be present from the first commit.
