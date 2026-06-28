/**
 * pipeline/normalize.js  — Stage 2: Normalize
 *
 * Converts raw ingest output into a common NormalizedEvent schema.
 *
 * Two paths:
 *   - Structured events: deterministic coercion, no LLM.
 *     Exception: events whose type isn't in the taxonomy get batch-classified by Haiku.
 *   - Free-text log: Haiku extracts structured events, then each is validated and coerced.
 *
 * The LLM never writes prose here — it only translates messy input into
 * NormalizedEvent shape. Prose generation lives exclusively in generate.js.
 */

import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { config } from '../config.js';
import { PipelineError } from '../utils/errors.js';
import { EVENT_TYPE_DEFINITIONS, VALID_TYPES } from '../utils/event-types.js';

/**
 * @typedef {'open'|'resolved'|'unknown'} EventStatus
 *
 * @typedef {Object} NormalizedEvent
 * @property {string}      id
 * @property {string|null} timestamp   - ISO string or null if unparseable / not present
 * @property {string}      type        - One of VALID_TYPES
 * @property {string|null} room        - Digits only, string format (e.g. "301")
 * @property {string|null} guest       - Guest name if mentioned, otherwise null
 * @property {string}      description - Always English
 * @property {EventStatus} status
 * @property {boolean}     flagged
 * @property {string|null} flagReason
 */

const VALID_STATUSES = new Set(['open', 'resolved', 'unknown']);
const DEFAULT_STATUS = 'open';

// Explicit aliases for status values that appear in the wild but aren't canonical.
const STATUS_ALIASES = { unresolved: 'open', pending: 'open' };

/** @param {unknown} raw @returns {'open'|'resolved'|'unknown'} */
const coerceStatus = (raw) => {
  if (VALID_STATUSES.has(raw)) return raw;
  return STATUS_ALIASES[raw] ?? DEFAULT_STATUS;
};

/**
 * Normalizes all raw shift data into a flat array of NormalizedEvents.
 * @param {import('./ingest.js').RawShiftData} rawData
 * @returns {Promise<NormalizedEvent[]>}
 */
export const normalize = async (rawData) => {
  const { hotelId, structuredEvents, freeTextLog, night } = rawData;

  const [parsedStructured, parsedFreeText] = await Promise.all([
    normalizeStructuredEvents(structuredEvents, hotelId),
    normalizeFreeTextLog(freeTextLog, night, hotelId),
  ]);

  return [...parsedStructured, ...parsedFreeText];
};

// ---------------------------------------------------------------------------
// Structured events — deterministic coercion + optional LLM type resolution
// ---------------------------------------------------------------------------

/**
 * @param {unknown[]} events
 * @param {string} hotelId
 * @returns {Promise<NormalizedEvent[]>}
 */
const normalizeStructuredEvents = async (events, hotelId) => {
  if (!Array.isArray(events)) {
    throw new PipelineError('normalize', 'structuredEvents must be a JSON array');
  }

  const coerced = events.map(coerceStructuredEvent);

  // Events whose input type wasn't in the taxonomy get LLM reclassification
  const untyped = coerced.filter((e) => e.type === 'other');
  if (untyped.length === 0) return coerced;

  const resolved = await classifyUnknownTypes(untyped, hotelId);
  const resolvedMap = new Map(resolved.map((r) => [r.id, r.type]));

  return coerced.map((e) => (resolvedMap.has(e.id) ? { ...e, type: resolvedMap.get(e.id) } : e));
};

/**
 * Deterministic coercion for one structured event.
 * Events with an unrecognised type are tentatively marked 'other' and sent for LLM reclassification.
 * @param {unknown} event
 * @param {number} index
 * @returns {NormalizedEvent}
 */
const coerceStructuredEvent = (event, index) => {
  const flagReasons = [];
  if (!event.description) flagReasons.push('Missing description');
  if (!event.timestamp) flagReasons.push('Missing timestamp');

  const type = VALID_TYPES.has(event.type) ? event.type : 'other';
  const status = coerceStatus(event.status);

  return {
    id: event.id ?? `structured-${index + 1}`,
    timestamp: parseTimestamp(event.timestamp),
    type,
    room: extractRoom(event.roomNumber ?? event.room),
    guest: event.guest ?? event.guestName ?? null,
    description: String(event.description ?? ''),
    status,
    flagged: flagReasons.length > 0,
    flagReason: flagReasons.length > 0 ? flagReasons.join('; ') : null,
  };
};

/**
 * Sends a batch of unknown-typed events to Haiku for type classification.
 * Returns only the results where the LLM chose a valid taxonomy type.
 * @param {NormalizedEvent[]} events
 * @param {string} hotelId
 * @returns {Promise<{ id: string, type: string }[]>}
 */
const classifyUnknownTypes = async (events, hotelId) => {
  const taxonomy = JSON.stringify(
    EVENT_TYPE_DEFINITIONS.map(({ type, description }) => ({ type, description })),
    null,
    2,
  );

  const prompt = `Classify hotel events into the correct type from the taxonomy below.

Return ONLY a JSON array — no preamble, no markdown fences.
Each element: { "id": "<event id>", "type": "<type from taxonomy>" }

Hotel: ${hotelId}

TAXONOMY:
${taxonomy}

EVENTS TO CLASSIFY:
${JSON.stringify(events.map((e) => ({ id: e.id, description: e.description })), null, 2)}`;

  const raw = await callAnthropicApi(prompt);

  if (!Array.isArray(raw)) {
    throw new PipelineError('normalize', 'LLM type classification did not return a JSON array');
  }

  // Discard any result where the LLM hallucinated a type outside the taxonomy
  return raw.filter((r) => r.id && VALID_TYPES.has(r.type));
};

// ---------------------------------------------------------------------------
// Free-text log — LLM extraction
// ---------------------------------------------------------------------------

/**
 * @param {string} freeTextLog
 * @param {string} shiftDate
 * @param {string} hotelId
 * @returns {Promise<NormalizedEvent[]>}
 */
const normalizeFreeTextLog = async (freeTextLog, shiftDate, hotelId) => {
  if (!freeTextLog?.trim()) return [];

  const prompt = buildExtractionPrompt(freeTextLog, shiftDate, hotelId);
  const rawEvents = await callAnthropicApi(prompt);

  if (!Array.isArray(rawEvents)) {
    throw new PipelineError('normalize', 'LLM did not return a JSON array for free-text extraction');
  }

  const events = rawEvents.map((raw, index) => coerceFreeTextEvent(raw, index));

  await persistStructuredFreeText(events, hotelId, shiftDate);

  return events;
};

/**
 * Writes the LLM-structured free-text events to data/ so they are stored
 * in the same format as the caller-supplied structuredEvents.
 * File is overwritten on each run for the same hotel+night.
 * @param {NormalizedEvent[]} events
 * @param {string} hotelId
 * @param {string} night
 */
const persistStructuredFreeText = async (events, hotelId, night) => {
  const dataDir = config.data.dir;

  try {
    await mkdir(dataDir, { recursive: true });
  } catch (err) {
    throw new PipelineError('normalize', `Failed to create data directory: ${dataDir}`, err);
  }

  const filePath = join(dataDir, `night-log-${hotelId}-${night}.json`);

  try {
    await writeFile(filePath, JSON.stringify(events, null, 2), 'utf8');
  } catch (err) {
    throw new PipelineError('normalize', `Failed to write structured free-text events: ${filePath}`, err);
  }
};

/**
 * Builds the Haiku extraction prompt.
 * Instructs the model to output a raw JSON array only — no prose, no fences.
 * @param {string} freeTextLog
 * @param {string} shiftDate
 * @param {string} hotelId
 * @returns {string}
 */
const buildExtractionPrompt = (freeTextLog, shiftDate, hotelId) => {
  const d = new Date(`${shiftDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  const followingDay = d.toISOString().slice(0, 10);

  const taxonomy = JSON.stringify(
    EVENT_TYPE_DEFINITIONS.map(({ type, description, flag_if }) => ({ type, description, flag_if })),
    null,
    2,
  );

  return `You are extracting structured hotel shift events from a free-text night log.

Return ONLY a JSON array — no preamble, no explanation, no markdown fences.

SHIFT CONTEXT
Hotel:         ${hotelId}
Shift date:    ${shiftDate}
Following day: ${followingDay} (times before 08:00 in the log fall on this calendar day)

OUTPUT SCHEMA — one object per event:
{
  "id":          "ft-1",
  "timestamp":   "<ISO-8601 datetime>|null",
  "type":        "<type from taxonomy>",
  "room":        "<digits only, e.g. \\"301\\">|null",
  "guest":       "<guest name if mentioned>|null",
  "description": "<concise English description>",
  "status":      "open|resolved|unknown",
  "flagged":     true|false,
  "flagReason":  "<reason>|null"
}

TIMESTAMP RULES
- Times ≥ 20:00 belong to ${shiftDate} → "${shiftDate}T<HH:MM>:00Z"
- Times < 08:00 belong to ${followingDay} → "${followingDay}T<HH:MM>:00Z"
- Times between 08:00 and 19:59 are unusual for a night shift — include the timestamp but set flagged: true
- If no time is mentioned, set timestamp to null

ROOM NUMBER RULES
- Extract digits only. "Room 301" → "301". "Suite 12A" → "12". No letters or symbols.
- If no room is mentioned, set room to null

EVENT TYPE TAXONOMY
${taxonomy}

RULES
- Every distinct entry in the log must produce at least one event object.
- Translate any non-English text to English in the description field.
- If status is not stated, use "open".
- If any flag_if condition applies, set flagged: true and summarise the condition in flagReason.
- If an entry is ambiguous, use type "note", set flagged: true with an explanation.
- Do not invent details not present in the source text.
- Return ONLY the raw JSON array. Nothing else.

FREE-TEXT LOG
${freeTextLog}`;
};

/**
 * Validates and coerces one LLM-produced event into a clean NormalizedEvent.
 * The LLM is untrusted — every field is checked and sanitised here.
 * @param {unknown} raw
 * @param {number} index
 * @returns {NormalizedEvent}
 */
const coerceFreeTextEvent = (raw, index) => {
  const extraFlags = [];
  if (!raw.description) extraFlags.push('Missing description');

  const type = VALID_TYPES.has(raw.type) ? raw.type : 'other';
  const status = coerceStatus(raw.status);

  const llmFlagReason = raw.flagged === true && raw.flagReason ? String(raw.flagReason) : null;
  const allFlagReasons = [...(llmFlagReason ? [llmFlagReason] : []), ...extraFlags];

  return {
    id: raw.id ? String(raw.id) : `ft-${index + 1}`,
    timestamp: parseTimestamp(raw.timestamp),
    type,
    room: extractRoom(raw.room ?? raw.roomNumber),
    guest: raw.guest ? String(raw.guest) : null,
    description: String(raw.description ?? ''),
    status,
    flagged: allFlagReasons.length > 0,
    flagReason: allFlagReasons.length > 0 ? allFlagReasons.join('; ') : null,
  };
};

// ---------------------------------------------------------------------------
// Shared Anthropic API helper
// ---------------------------------------------------------------------------

/**
 * Makes a single call to the Anthropic normalization model (Haiku).
 * Strips accidental markdown fences and parses the response as JSON.
 * @param {string} prompt
 * @returns {Promise<unknown>}
 */
const callAnthropicApi = async (prompt) => {
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.anthropic.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.anthropic.normalizationModel,
        max_tokens: 4096,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
  } catch (err) {
    throw new PipelineError('normalize', 'Failed to reach Anthropic API', err);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new PipelineError('normalize', `Anthropic API returned ${res.status}: ${errText}`);
  }

  const body = await res.json();
  const text = body.content?.[0]?.text;

  if (!text) throw new PipelineError('normalize', 'LLM returned empty content');

  // Strip markdown fences if the model wrapped the output despite instructions
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');

  try {
    return JSON.parse(cleaned);
  } catch (parseErr) {
    throw new PipelineError(
      'normalize',
      `LLM response was not valid JSON. Excerpt: ${cleaned.slice(0, 300)}`,
      parseErr,
    );
  }
};

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Strips all non-digit characters from a room identifier.
 * "Room 301" → "301", "Suite 12A" → "12", null/undefined → null
 * @param {unknown} raw
 * @returns {string|null}
 */
const extractRoom = (raw) => {
  if (raw === null || raw === undefined) return null;
  const digits = String(raw).replace(/\D/g, '');
  return digits || null;
};

const parseTimestamp = (raw) => {
  if (!raw) return null;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d.toISOString();
};
