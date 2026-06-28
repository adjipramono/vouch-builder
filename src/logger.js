/**
 * logger.js
 * Structured logger built on pino.
 * Always log with context: { hotel, night, stage } so bad handovers are debuggable.
 *
 * Usage:
 *   import { createLogger } from './logger.js';
 *   const log = createLogger({ hotel: 'hotel-001', night: '2024-01-15' });
 *   log.info({ stage: 'ingest', eventsFound: 12 }, 'Ingestion complete');
 */

import pino from 'pino';
import { config } from './config.js';

const baseLogger = pino({
  level: config.log.level,
  transport: config.log.pretty
    ? { target: 'pino-pretty', options: { colorize: true } }
    : undefined,
  base: { service: 'vouch-handover' },
});

/**
 * Creates a child logger pre-bound with hotel/night context.
 * @param {{ hotel?: string, night?: string }} context
 * @returns {import('pino').Logger}
 */
export const createLogger = (context = {}) => baseLogger.child(context);

export const logger = baseLogger;
