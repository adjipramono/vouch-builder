/**
 * pipeline/normalize.js  — Stage 2: Normalize
 *
 * Converts raw ingest output into a common NormalizedEvent schema.
 *
 * Two paths:
 *   - Structured events (events.json): deterministic parsing, no LLM.
 *   - Free-text log (night-logs.md):   LLM extracts structured events.
 *
 * The LLM never writes prose here — it only translates messy input into the
 * NormalizedEvent schema. This keeps hallucination out of the handover content.
 */

import { PipelineError } from '../utils/errors.js';

/**
 * @typedef {'guest_complaint'|'maintenance'|'security'|'noise'|'access'|'other'} EventType
 * @typedef {'open'|'resolved'|'unknown'} EventStatus
 *
 * @typedef {Object} NormalizedEvent
 * @property {string}      id
 * @property {string|null} timestamp    - ISO string or null if unparseable
 * @property {string}      shiftDate    - Canonical shift-start date (YYYY-MM-DD)
 * @property {EventType}   type
 * @property {string}      description  - Always English
 * @property {string|null} roomNumber
 * @property {EventStatus} status
 * @property {boolean}     flagged      - True if ambiguous, contradictory, or incomplete
 * @property {string|null} flagReason
 * @property {'structured'|'free-text'} source
 */

const VALID_TYPES = new Set(['guest_complaint', 'maintenance', 'security', 'noise', 'access', 'other']);
const VALID_STATUSES = new Set(['open', 'resolved', 'unknown']);

/**
 * Normalizes all raw shift data into a flat array of NormalizedEvents.
 * @param {import('./ingest.js').RawShiftData} rawData
 * @returns {Promise<NormalizedEvent[]>}
 */
export const normalize = async (rawData) => {
  const { structuredEvents, freeTextLog, night } = rawData;

  const [parsedStructured, parsedFreeText] = await Promise.all([
    normalizeStructuredEvents(structuredEvents, night),
    normalizeFreeTextLog(freeTextLog, night),
  ]);

  return [...parsedStructured, ...parsedFreeText];
};

// ---------------------------------------------------------------------------
// Structured events — deterministic parsing
// ---------------------------------------------------------------------------

const normalizeStructuredEvents = (events, shiftDate) => {
  if (!Array.isArray(events)) {
    throw new PipelineError('normalize', 'events.json must be a JSON array');
  }

  return events.map((event, index) => {
    const flagReasons = [];

    if (!event.description) flagReasons.push('Missing description');
    if (!event.timestamp) flagReasons.push('Missing timestamp');

    const type = VALID_TYPES.has(event.type) ? event.type : 'other';
    const status = VALID_STATUSES.has(event.status) ? event.status : 'unknown';

    return {
      id: event.id ?? `structured-${index}`,
      timestamp: parseTimestamp(event.timestamp),
      shiftDate: resolveShiftDate(event.timestamp, shiftDate),
      type,
      description: String(event.description ?? ''),
      roomNumber: event.roomNumber ? String(event.roomNumber) : null,
      status,
      flagged: flagReasons.length > 0,
      flagReason: flagReasons.length > 0 ? flagReasons.join('; ') : null,
      source: 'structured',
    };
  });
};

// ---------------------------------------------------------------------------
// Free-text log — LLM extraction (stub, wired in Phase 1)
// ---------------------------------------------------------------------------

const normalizeFreeTextLog = async (_freeTextLog, _shiftDate) => {
  // TODO (Phase 1): Call LLM with structured extraction prompt.
  // The LLM must return a JSON array matching NormalizedEvent schema.
  // It must never write prose — only translate, translate-if-needed, and flag.
  return [];
};

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

const parseTimestamp = (raw) => {
  if (!raw) return null;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * A shift runs 23:00–07:00, so events in the early hours belong to the previous day's shift.
 * @param {string|undefined} timestamp
 * @param {string} fallback - Shift-start date from request
 * @returns {string} YYYY-MM-DD
 */
const resolveShiftDate = (timestamp, fallback) => {
  if (!timestamp) return fallback;
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return fallback;

  const hour = d.getUTCHours();
  // Events between midnight and 07:00 belong to the previous night's shift
  if (hour < 7) {
    d.setUTCDate(d.getUTCDate() - 1);
  }

  return d.toISOString().slice(0, 10);
};
