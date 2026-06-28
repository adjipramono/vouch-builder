/**
 * routes/handover.js
 *
 * POST /handover
 *
 * Accepts three body shapes:
 *
 *  1. Legacy flat array
 *     { hotelId, date, structuredEvents: [...], freeTextLog? }
 *
 *  2. Wrapped events object
 *     { hotelId?, date, structuredEvents: { hotel: { id }, events: [...] }, freeTextLog? }
 *
 *  3. Top-level hotel format
 *     { hotel: { id, name, ... }, date, events: [...], note?, freeTextLog? }
 *
 * hotelId is resolved from the first place it is found:
 *   explicit hotelId → structuredEvents.hotel.id → hotel.id
 *
 * Returns JSON by default. Add ?format=html to get the rendered HTML handover.
 */

import { Router } from 'express';
import { runPipeline } from '../pipeline/index.js';
import { ValidationError } from '../utils/errors.js';

const router = Router();

/**
 * Resolves hotelId and the flat events array from any supported body format.
 * @param {Record<string, unknown>} body
 * @returns {{ hotelId: unknown, structuredEvents: unknown }}
 */
const resolveInput = (body) => {
  // Format 3 — top-level hotel + events
  if (body.hotel && Array.isArray(body.events)) {
    return { hotelId: body.hotel?.id, structuredEvents: body.events };
  }

  // Format 2 — structuredEvents is a wrapped object
  const raw = body.structuredEvents;
  if (raw && !Array.isArray(raw) && typeof raw === 'object' && Array.isArray(raw.events)) {
    return { hotelId: body.hotelId ?? raw.hotel?.id, structuredEvents: raw.events };
  }

  // Format 1 — legacy flat array
  return { hotelId: body.hotelId, structuredEvents: body.structuredEvents };
};

router.post('/', async (req, res, next) => {
  try {
    const { date, freeTextLog = '' } = req.body;
    const { hotelId, structuredEvents } = resolveInput(req.body);

    if (!hotelId || typeof hotelId !== 'string') {
      throw new ValidationError(
        'hotelId is required — supply as hotelId, structuredEvents.hotel.id, or hotel.id',
      );
    }

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new ValidationError('date is required and must be in YYYY-MM-DD format');
    }

    if (!Array.isArray(structuredEvents)) {
      throw new ValidationError(
        'events are required as an array — supply as structuredEvents, structuredEvents.events, or events',
      );
    }

    if (typeof freeTextLog !== 'string') {
      throw new ValidationError('freeTextLog must be a string');
    }

    const report = await runPipeline(hotelId, date, structuredEvents, freeTextLog);

    if (req.query.format === 'html') {
      res.type('html').send(report.html);
      return;
    }

    res.json({
      ok: true,
      data: {
        hotelId: report.hotelId,
        night: report.night,
        generatedAt: report.generatedAt,
        sections: report.sections,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
