/**
 * pipeline/ingest.js  — Stage 1: Ingest
 *
 * Accepts structured events and a free-text log as direct input (from the
 * request body). Persists the raw payload to the logs directory so every
 * run is reproducible for debugging.
 *
 * Nothing is read from disk here. No parsing or interpretation happens here.
 * Parsing logic lives in normalize.js so each concern stays isolated.
 */

import { writeIngestionLog } from '../utils/ingestion-log.js';

/**
 * @typedef {Object} RawShiftData
 * @property {string}    hotelId
 * @property {string}    night             - ISO date string of the shift start (e.g. "2024-01-15")
 * @property {unknown[]} structuredEvents  - JSON array of structured events from the caller
 * @property {string}    freeTextLog       - Free-text shift log (markdown) from the caller
 */

/**
 * Ingests shift data supplied directly by the caller.
 * Writes a structured JSON log so the original payload is always recoverable.
 * @param {string}    hotelId
 * @param {string}    night            - ISO date (YYYY-MM-DD), shift-start date
 * @param {unknown[]} structuredEvents - Structured event array from the request body
 * @param {string}    freeTextLog      - Free-text log from the request body
 * @param {string}    [reason='generate handover report']
 * @returns {Promise<RawShiftData>}
 */
export const ingest = async (
  hotelId,
  night,
  structuredEvents,
  freeTextLog,
  reason = 'generate handover report',
) => {
  const startedAt = new Date().toISOString();

  await writeIngestionLog({
    startedAt,
    hotel: hotelId,
    night,
    why: reason,
    input: { structuredEvents, freeTextLog },
  });

  return { hotelId, night, structuredEvents, freeTextLog };
};
