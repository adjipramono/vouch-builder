# vouch-handover

Automated hotel night-shift handover service. Ingests structured events and free-text logs, reconciles issues across nights, and generates action-first morning reports.

## Quick start

```bash
npm install
cp .env.example .env   # fill in ANTHROPIC_API_KEY
npm run dev
```

## API

### Generate a handover

```bash
# JSON response
curl -X POST http://localhost:3000/handover \
  -H "Content-Type: application/json" \
  -d '{"hotelId":"hotel-001","date":"2024-01-15"}'

# HTML response (view in browser)
curl "http://localhost:3000/handover?format=html" \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{"hotelId":"hotel-001","date":"2024-01-15"}'
```

### Health check

```bash
curl http://localhost:3000/health
```

## Scripts

```bash
npm run dev       # start with --watch (auto-restart)
npm run start     # production start
npm run lint      # ESLint check
npm run lint:fix  # ESLint auto-fix
```

## Architecture

See `CLAUDE.md` for full rules and `DECISIONS.md` for design decisions.

Pipeline: **Ingest → Normalize → Reconcile → Generate → Output**
