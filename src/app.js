/**
 * app.js
 * Express application factory.
 * Separated from server.js so tests can import the app without binding a port.
 */

import express from 'express';
import { logger } from './logger.js';
import handoverRouter from './routes/handover.js';

const app = express();

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

app.use(express.json());

// Minimal request logging
app.use((req, _res, next) => {
  logger.info({ method: req.method, path: req.path }, 'Request received');
  next();
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'vouch-handover', ts: new Date().toISOString() });
});

app.use('/handover', handoverRouter);

// ---------------------------------------------------------------------------
// Error handler — must be last
// ---------------------------------------------------------------------------

// Express requires exactly 4 parameters for error-handler middleware to be recognised.
// _next is intentionally unused but must be declared.
app.use((err, _req, res, _next) => {
  const statusCode = err.statusCode ?? 500;
  const isServerError = statusCode >= 500;

  if (isServerError) {
    logger.error({ err, stage: err.stage }, err.message);
  } else {
    logger.warn({ err }, err.message);
  }

  res.status(statusCode).json({
    ok: false,
    error: {
      message: err.message,
      ...(err.stage && { stage: err.stage }),
    },
  });
});

export default app;
