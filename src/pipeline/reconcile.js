/**
 * pipeline/reconcile.js  — Stage 3: Reconcile
 *
 * Compares tonight's normalized events against the persisted state store
 * to produce three buckets:
 *   - stillOpen:      carried from prior nights, not mentioned tonight
 *   - resolvedTonight: was open, explicitly resolved or closed overnight
 *   - newTonight:     first appearance, never seen before
 *
 * Matching rule — an event is considered the SAME issue as an existing open
 * issue when ALL of the following hold:
 *   1. Same room
 *   2. Same guest (both non-null and equal)  OR  same shift date (night)
 *
 * When matched, the new occurrence is appended to the issue's history rather
 * than creating a duplicate entry. Any other combination creates a new issue.
 *
 * The state store is a JSON file keyed by hotelId.
 * (Swap for SQLite in hours 3–6 — the interface stays the same.)
 */

import { readFile, writeFile } from 'fs/promises';
import { config } from '../config.js';
import { PipelineError } from '../utils/errors.js';

/**
 * @typedef {import('./normalize.js').NormalizedEvent} NormalizedEvent
 *
 * @typedef {Object} Occurrence
 * @property {string}      night
 * @property {string|null} timestamp
 * @property {string}      description
 *
 * @typedef {Object} OpenIssue
 * @property {string}       id
 * @property {string}       firstSeenNight  - Shift date of first occurrence (YYYY-MM-DD)
 * @property {string|null}  firstSeenAt     - ISO timestamp of first occurrence, if present in input
 * @property {string}       lastSeenNight   - Shift date of most recent occurrence
 * @property {string|null}  lastSeenAt      - ISO timestamp of most recent occurrence, if present in input
 * @property {string}       description     - Most recent occurrence description
 * @property {string}       type
 * @property {string|null}  room
 * @property {string|null}  guest
 * @property {Occurrence[]} occurrences     - Full history of matched events
 *
 * @typedef {Object} ReconcileResult
 * @property {OpenIssue[]}       stillOpen
 * @property {NormalizedEvent[]} resolvedTonight
 * @property {NormalizedEvent[]} newTonight
 * @property {NormalizedEvent[]} flagged
 */

/**
 * Reconciles tonight's events against historical state.
 * @param {string} hotelId
 * @param {string} night
 * @param {NormalizedEvent[]} events
 * @returns {Promise<ReconcileResult>}
 */
export const reconcile = async (hotelId, night, events) => {
  const state = await loadState(hotelId);

  const flagged = events.filter((e) => e.flagged);
  const actionable = events.filter((e) => !e.flagged);

  const resolvedTonight = [];
  const newTonight = [];
  const touchedIssueIds = new Set();
  const resolvedIssueIds = new Set();

  for (const event of actionable) {
    const matchedIssue = findMatchingOpenIssue(state.openIssues, event, night);

    if (matchedIssue) {
      touchedIssueIds.add(matchedIssue.id);

      if (event.status === 'resolved') {
        resolvedTonight.push(event);
        resolvedIssueIds.add(matchedIssue.id);
      } else {
        // Append the new occurrence to the existing issue's history.
        // Only overwrite description and timestamp when the input provides them.
        matchedIssue.lastSeenNight = night;
        if (event.timestamp) matchedIssue.lastSeenAt = event.timestamp;
        if (event.description) matchedIssue.description = event.description;
        if (event.guest && !matchedIssue.guest) matchedIssue.guest = event.guest;
        matchedIssue.occurrences.push(toOccurrence(event, night));
      }
    } else if (event.status !== 'resolved') {
      newTonight.push(event);
      state.openIssues.push(toOpenIssue(event, night));
    }
  }

  // Issues not touched tonight remain "still open"
  const stillOpen = state.openIssues.filter(
    (issue) => !touchedIssueIds.has(issue.id) && !resolvedIssueIds.has(issue.id),
  );

  // Prune resolved issues from state by the IDs we tracked above
  state.openIssues = state.openIssues.filter((issue) => !resolvedIssueIds.has(issue.id));

  await saveState(hotelId, state);

  return { stillOpen, resolvedTonight, newTonight, flagged };
};

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/**
 * Finds an existing open issue that matches the incoming event.
 *
 * Match criteria (both must pass):
 *   - Same room
 *   - Same guest (both known and equal)  OR  same shift date
 *
 * If room is null we cannot safely match — return undefined.
 *
 * @param {OpenIssue[]} openIssues
 * @param {NormalizedEvent} event
 * @param {string} night  - Current shift date (YYYY-MM-DD)
 * @returns {OpenIssue|undefined}
 */
const findMatchingOpenIssue = (openIssues, event, night) => {
  if (!event.room) return undefined;

  return openIssues.find((issue) => {
    if (issue.room !== event.room) return false;

    const sameGuest =
      event.guest !== null &&
      issue.guest !== null &&
      event.guest === issue.guest;

    const sameDate = night === issue.firstSeenNight;

    return sameGuest || sameDate;
  });
};

// ---------------------------------------------------------------------------
// State shape builders
// ---------------------------------------------------------------------------

/** @param {NormalizedEvent} event @param {string} night @returns {OpenIssue} */
const toOpenIssue = (event, night) => ({
  id: event.id,
  firstSeenNight: night,
  firstSeenAt: event.timestamp ?? null,
  lastSeenNight: night,
  lastSeenAt: event.timestamp ?? null,
  description: event.description,
  type: event.type,
  room: event.room,
  guest: event.guest,
  occurrences: [toOccurrence(event, night)],
});

/** @param {NormalizedEvent} event @param {string} night @returns {Occurrence} */
const toOccurrence = (event, night) => ({
  night,
  timestamp: event.timestamp,
  description: event.description,
});

// ---------------------------------------------------------------------------
// State persistence
// ---------------------------------------------------------------------------

const loadState = async (hotelId) => {
  try {
    const raw = await readFile(config.data.stateFile, 'utf8');
    const all = JSON.parse(raw);
    return all[hotelId] ?? { openIssues: [] };
  } catch {
    // First run — no state file yet
    return { openIssues: [] };
  }
};

const saveState = async (hotelId, hotelState) => {
  let all = {};
  try {
    const raw = await readFile(config.data.stateFile, 'utf8');
    all = JSON.parse(raw);
  } catch {
    // First write — start fresh
  }

  all[hotelId] = hotelState;

  try {
    await writeFile(config.data.stateFile, JSON.stringify(all, null, 2), 'utf8');
  } catch (err) {
    throw new PipelineError('reconcile', 'Failed to write state file', err);
  }
};
