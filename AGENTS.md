# AGENTS.md

Notes for AI agents (Claude, Cursor, Copilot, etc.) working on this codebase.
The canonical rules live in `CLAUDE.md` — read that first.

---

## What this service does

Generates morning hotel shift handovers. Takes `hotelId` + `date`, returns a structured
report with four sections: immediate, still open, resolved, flagged. Every claim must
trace back to a source event — this is the non-negotiable constraint.

## Codebase navigation

- **Add a new pipeline stage?** Create `src/pipeline/your-stage.js`, wire it into `src/pipeline/index.js`.
- **Modify the LLM prompt?** It lives in `normalize.js` (extraction) and `generate.js` (prose). Keep them separate.
- **Add a new route?** Create `src/routes/your-route.js`, register it in `src/app.js`.
- **Add an env var?** Add to `src/config.js` and `.env.example`. Never read `process.env` elsewhere.

## Before changing anything

1. Run `npm run lint` — fix all errors before proceeding.
2. Check `CLAUDE.md` for the rule that applies to what you're changing.
3. If you're touching the LLM prompts, re-read the grounding rules section.

## Common mistakes to avoid

- Don't merge the normalize and generate LLM calls into one. They must stay separate.
- Don't add `console.log` — use `createLogger` from `src/logger.js`.
- Don't read `process.env` outside `src/config.js`.
- Don't throw plain strings or generic `Error` — use the typed classes in `src/utils/errors.js`.
- Don't forget `.js` extensions on local imports (ESM requires them).

## Testing a change

```bash
npm run dev
curl -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{"hotelId":"hotel-001","date":"2024-01-15"}'
```

Check the structured log output for `stage` fields to trace what happened.
