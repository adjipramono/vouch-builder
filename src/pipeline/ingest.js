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

/**
 * @typedef {Object} RawShiftData
 * @property {string} hotelId
 * @property {string} night          - ISO date string of the shift start (e.g. "2024-01-15")
 * @property {unknown[]} structuredEvents - Parsed JSON array from events.json
 * @property {string} freeTextLog    - Raw markdown string from night-logs.md
 */

/**
 * Ingests all data sources for a given hotel and night.
 * @param {string} hotelId
 * @param {string} night - ISO date (YYYY-MM-DD), represents shift-start date
 * @returns {Promise<RawShiftData>}
 */
export const ingest = async (hotelId, night) => {
  const dataDir = config.data.dir;

  const [eventsRaw, freeTextLog] = await Promise.all([
    readJsonFile(join(dataDir, 'events.json')),
    readTextFile(join(dataDir, 'night-logs.md')),
  ]);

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
