/**
 * utils/ingestion-log.js
 *
 * Writes a structured JSON audit log for every ingestion run.
 * One file per run, named: {hotelId}_{night}_{startedAt}.json
 *
 * Schema:
 *   startedAt — ISO timestamp when ingestion began
 *   hotel     — hotelId
 *   night     — shift-start date (YYYY-MM-DD)
 *   why       — reason this ingestion was triggered
 *   input     — verbatim request payload, stored as the original source reference
 */

import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { config } from '../config.js';
import { PipelineError } from './errors.js';

/**
 * @typedef {Object} IngestionLogEntry
 * @property {string}    startedAt              - ISO timestamp when ingestion started
 * @property {string}    hotel
 * @property {string}    night
 * @property {string}    why
 * @property {{ structuredEvents: unknown[], freeTextLog: string }} input - Verbatim request payload
 */

/**
 * Writes a structured JSON ingestion log to the logs directory.
 * @param {IngestionLogEntry} entry
 * @returns {Promise<string>} Absolute path of the written log file
 */
export const writeIngestionLog = async (entry) => {
  const logsDir = config.logs.dir;

  try {
    await mkdir(logsDir, { recursive: true });
  } catch (err) {
    throw new PipelineError('ingest', `Failed to create logs directory: ${logsDir}`, err);
  }

  // Sanitise timestamp for use in filename (colons are invalid on some FSes)
  const ts = entry.startedAt.replace(/[:.]/g, '-');
  const filename = `${entry.hotel}_${entry.night}_${ts}.json`;
  const filePath = join(logsDir, filename);

  try {
    await writeFile(filePath, JSON.stringify(entry, null, 2), 'utf8');
  } catch (err) {
    throw new PipelineError('ingest', `Failed to write ingestion log: ${filePath}`, err);
  }

  return filePath;
};
