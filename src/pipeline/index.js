/**
 * pipeline/index.js  — Pipeline orchestrator
 *
 * Runs all five stages in sequence:
 *   Ingest → Normalize → Reconcile → Generate → Output
 *
 * Attaches structured logging at each stage boundary so any bad handover
 * can be traced back to the exact stage and input that caused it.
 */

import { ingest } from './ingest.js';
import { normalize } from './normalize.js';
import { reconcile } from './reconcile.js';
import { generate } from './generate.js';
import { createLogger } from '../logger.js';
import { PipelineError } from '../utils/errors.js';

/**
 * @typedef {import('./generate.js').HandoverReport} HandoverReport
 */

/**
 * Runs the full handover pipeline for a hotel and night.
 * @param {string}    hotelId
 * @param {string}    night            - ISO date (YYYY-MM-DD), shift-start date
 * @param {unknown[]} structuredEvents - Structured event array from the caller
 * @param {string}    freeTextLog      - Free-text shift log from the caller
 * @param {string}    [reason='generate handover report']
 * @returns {Promise<HandoverReport>}
 */
export const runPipeline = async (
  hotelId,
  night,
  structuredEvents,
  freeTextLog,
  reason = 'generate handover report',
) => {
  const log = createLogger({ hotel: hotelId, night });
  const started = Date.now();

  log.info({ stage: 'pipeline' }, 'Pipeline started');

  try {
    // Stage 1 — Ingest
    log.info({ stage: 'ingest' }, 'Persisting raw input and building shift data');
    const rawData = await ingest(hotelId, night, structuredEvents, freeTextLog, reason);
    log.info(
      { stage: 'ingest', structuredEventCount: rawData.structuredEvents.length },
      'Ingest complete',
    );

    // Stage 2 — Normalize
    log.info({ stage: 'normalize' }, 'Normalizing events');
    const events = await normalize(rawData);
    log.info(
      { stage: 'normalize', normalizedCount: events.length, flaggedCount: events.filter((e) => e.flagged).length },
      'Normalization complete',
    );

    // Stage 3 — Reconcile
    log.info({ stage: 'reconcile' }, 'Reconciling with historical state');
    const reconciled = await reconcile(hotelId, night, events);
    log.info(
      {
        stage: 'reconcile',
        newTonight: reconciled.newTonight.length,
        stillOpen: reconciled.stillOpen.length,
        resolved: reconciled.resolvedTonight.length,
        flagged: reconciled.flagged.length,
      },
      'Reconciliation complete',
    );

    // Stage 4 — Generate
    log.info({ stage: 'generate' }, 'Generating handover report');
    const report = await generate(hotelId, night, reconciled);
    log.info({ stage: 'generate' }, 'Report generated');

    // Stage 5 — Done
    log.info({ stage: 'pipeline', durationMs: Date.now() - started }, 'Pipeline complete');

    return report;
  } catch (err) {
    const durationMs = Date.now() - started;
    log.error({ stage: err.stage ?? 'unknown', durationMs, err }, 'Pipeline failed');
    throw err instanceof PipelineError ? err : new PipelineError('pipeline', err.message, err);
  }
};
