/**
 * pipeline/generate.js  — Stage 4: Generate
 *
 * Produces the handover report from the reconciled data.
 * The LLM receives ONLY structured data (output of reconcile.js) — never raw input.
 * This is the grounding guarantee: every sentence traces back to a NormalizedEvent.
 *
 * Current implementation: deterministic template (no LLM) so the skeleton works
 * end-to-end without an API key. The LLM enhancement is a drop-in swap in Phase 3.
 */

/**
 * @typedef {import('./reconcile.js').ReconcileResult} ReconcileResult
 *
 * @typedef {Object} HandoverReport
 * @property {string} hotelId
 * @property {string} night
 * @property {string} generatedAt   - ISO timestamp
 * @property {Object} sections
 * @property {string} sections.immediate   - 🔴 Needs immediate attention
 * @property {string} sections.stillOpen   - 🟡 Carried from prior nights
 * @property {string} sections.resolved    - ✅ Resolved overnight
 * @property {string} sections.flagged     - ⚠️  Incomplete / contradictory entries
 * @property {string} html           - Rendered HTML for direct viewing
 */

/**
 * Generates the morning handover report.
 * @param {string} hotelId
 * @param {string} night
 * @param {ReconcileResult} reconciled
 * @returns {Promise<HandoverReport>}
 */
export const generate = async (hotelId, night, reconciled) => {
  const sections = buildSections(reconciled);
  const html = renderHtml({ hotelId, night, sections });

  return {
    hotelId,
    night,
    generatedAt: new Date().toISOString(),
    sections,
    html,
  };
};

// ---------------------------------------------------------------------------
// Section builders — deterministic template (LLM swap point)
// ---------------------------------------------------------------------------

const buildSections = ({ stillOpen, resolvedTonight, newTonight, flagged }) => ({
  immediate: buildImmediateSection(newTonight),
  stillOpen: buildStillOpenSection(stillOpen),
  resolved: buildResolvedSection(resolvedTonight),
  flagged: buildFlaggedSection(flagged),
});

const buildImmediateSection = (events) => {
  if (events.length === 0) return 'No new issues overnight. ✓';
  return events
    .map((e) => `• Room ${e.roomNumber ?? 'N/A'} — ${e.description} [${e.type}]`)
    .join('\n');
};

const buildStillOpenSection = (issues) => {
  if (issues.length === 0) return 'No carried-over issues. ✓';
  return issues
    .map((i) => `• Room ${i.roomNumber ?? 'N/A'} — ${i.description} (open since ${i.firstSeenNight})`)
    .join('\n');
};

const buildResolvedSection = (events) => {
  if (events.length === 0) return 'Nothing resolved overnight.';
  return events
    .map((e) => `• Room ${e.roomNumber ?? 'N/A'} — ${e.description}`)
    .join('\n');
};

const buildFlaggedSection = (events) => {
  if (events.length === 0) return 'No flagged entries.';
  return events
    .map((e) => `• [${e.flagReason}] ${e.description}`)
    .join('\n');
};

// ---------------------------------------------------------------------------
// HTML renderer
// ---------------------------------------------------------------------------

const renderHtml = ({ hotelId, night, sections }) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Handover — ${hotelId} — ${night}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; }
    h1 { font-size: 1.25rem; margin-bottom: 0.25rem; }
    .meta { color: #666; font-size: 0.875rem; margin-bottom: 2rem; }
    section { margin-bottom: 1.5rem; }
    h2 { font-size: 1rem; margin-bottom: 0.5rem; }
    pre { white-space: pre-wrap; margin: 0; font-family: inherit; }
    .immediate { border-left: 4px solid #e53e3e; padding-left: 1rem; }
    .still-open { border-left: 4px solid #d69e2e; padding-left: 1rem; }
    .resolved   { border-left: 4px solid #38a169; padding-left: 1rem; }
    .flagged    { border-left: 4px solid #718096; padding-left: 1rem; }
  </style>
</head>
<body>
  <h1>Night-shift handover</h1>
  <p class="meta">Hotel: ${hotelId} &nbsp;·&nbsp; Night: ${night} &nbsp;·&nbsp; Generated: ${new Date().toUTCString()}</p>

  <section class="immediate">
    <h2>🔴 Needs immediate attention</h2>
    <pre>${sections.immediate}</pre>
  </section>

  <section class="still-open">
    <h2>🟡 Still open from prior nights</h2>
    <pre>${sections.stillOpen}</pre>
  </section>

  <section class="resolved">
    <h2>✅ Resolved overnight</h2>
    <pre>${sections.resolved}</pre>
  </section>

  <section class="flagged">
    <h2>⚠️  Flagged entries</h2>
    <pre>${sections.flagged}</pre>
  </section>
</body>
</html>`;
