/**
 * pipeline/reconcile.js  — Stage 3: Reconcile
 *
 * Compares tonight's normalized events against the persisted state store
 * to produce three buckets:
 *   - stillOpen:      carried from prior nights, not mentioned tonight
 *   - resolvedTonight: was open, explicitly resolved or closed overnight
 *   - newTonight:     first appearance, never seen before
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
 * @typedef {Object} OpenIssue
 * @property {string} id
 * @property {string} firstSeenNight
 * @property {string} lastSeenNight
 * @property {string} description
 * @property {string} type
 * @property {string|null} roomNumber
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

  for (const event of actionable) {
    const matchedIssue = findMatchingOpenIssue(state.openIssues, event);

    if (matchedIssue) {
      touchedIssueIds.add(matchedIssue.id);
      if (event.status === 'resolved') {
        resolvedTonight.push(event);
      } else {
        // Still open but updated — refresh lastSeenNight
        matchedIssue.lastSeenNight = night;
      }
    } else if (event.status !== 'resolved') {
      newTonight.push(event);
      state.openIssues.push(toOpenIssue(event, night));
    }
  }

  // Issues not touched tonight and not resolved remain "still open"
  const stillOpen = state.openIssues.filter(
    (issue) => !touchedIssueIds.has(issue.id) && !resolvedTonight.some((e) => e.id === issue.id),
  );

  // Prune resolved issues from state
  state.openIssues = state.openIssues.filter(
    (issue) => !resolvedTonight.some((e) => matchesIssue(issue, e)),
  );

  await saveState(hotelId, state);

  return { stillOpen, resolvedTonight, newTonight, flagged };
};

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Determines whether a normalized event matches an existing open issue.
 * Matching heuristic: same room number + same type is a strong signal.
 * If uncertain, we do NOT auto-resolve — we let it appear in both buckets
 * so the manager can decide.
 *
 * @param {OpenIssue[]} openIssues
 * @param {NormalizedEvent} event
 * @returns {OpenIssue|undefined}
 */
const findMatchingOpenIssue = (openIssues, event) => {
  if (!event.roomNumber) return undefined;

  return openIssues.find(
    (issue) => issue.roomNumber === event.roomNumber && issue.type === event.type,
  );
};

const matchesIssue = (issue, event) =>
  issue.roomNumber === event.roomNumber && issue.type === event.type;

/** @param {NormalizedEvent} event @param {string} night @returns {OpenIssue} */
const toOpenIssue = (event, night) => ({
  id: event.id,
  firstSeenNight: night,
  lastSeenNight: night,
  description: event.description,
  type: event.type,
  roomNumber: event.roomNumber,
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
