/**
 * pipeline/ingest.js  — Stage 1: Ingest
 *
 * Reads events.json and night-logs.md from disk.
 * Returns raw content only; no parsing or interpretation happens here.
 * Parsing logic lives in normalize.js so each concern stays isolated.
 */

import { readFile } from 'fs/promises';
import { join } from 'path';
import { config } from '../config.js';
import { PipelineError } from '../utils/errors.js';
import { writeIngestionLog } from '../utils/ingestion-log.js';

/**
 * @typedef {Object} RawShiftData
 * @property {string} hotelId
 * @property {string} night          - ISO date string of the shift start (e.g. "2024-01-15")
 * @property {unknown[]} structuredEvents - Parsed JSON array from events.json
 * @property {string} freeTextLog    - Raw markdown string from night-logs.md
 */

/**
 * Ingests all data sources for a given hotel and night.
 * Also writes a structured JSON audit log to the logs directory.
 * @param {string} hotelId
 * @param {string} night   - ISO date (YYYY-MM-DD), represents shift-start date
 * @param {string} [reason='generate handover report'] - Why this ingestion was triggered
 * @returns {Promise<RawShiftData>}
 */
export const ingest = async (hotelId, night, reason = 'generate handover report') => {
  const startedAt = new Date().toISOString();
  const dataDir = config.data.dir;

  const eventsPath = join(dataDir, 'events.json');
  const nightLogPath = join(dataDir, 'night-logs.md');

  const [eventsRaw, freeTextLog] = await Promise.all([
    readJsonFile(eventsPath),
    readTextFile(nightLogPath),
  ]);

  await writeIngestionLog({
    startedAt,
    sources: {
      structuredEvents: eventsPath,
      freeTextLog: nightLogPath,
    },
    hotel: hotelId,
    night,
    why: reason,
  });

  return {
    hotelId,
    night,
    structuredEvents: eventsRaw,
    freeTextLog,
  };
};

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

const readJsonFile = async (filePath) => {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    throw new PipelineError('ingest', `Failed to read JSON file: ${filePath}`, err);
  }
};

const readTextFile = async (filePath) => {
  try {
    return await readFile(filePath, 'utf8');
  } catch (err) {
    throw new PipelineError('ingest', `Failed to read text file: ${filePath}`, err);
  }
};
