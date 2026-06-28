/**
 * routes/handover.js
 *
 * POST /handover
 * Body: {
 *   hotelId:          string,
 *   date:             string (YYYY-MM-DD, shift-start date),
 *   structuredEvents: object[],
 *   freeTextLog:      string  (optional, defaults to "")
 * }
 *
 * Returns JSON by default. Add ?format=html to get the rendered HTML handover.
 */

import { Router } from 'express';
import { runPipeline } from '../pipeline/index.js';
import { ValidationError } from '../utils/errors.js';

const router = Router();

router.post('/', async (req, res, next) => {
  try {
    const { hotelId, date, structuredEvents, freeTextLog = '' } = req.body;

    if (!hotelId || typeof hotelId !== 'string') {
      throw new ValidationError('hotelId is required and must be a string');
    }

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new ValidationError('date is required and must be in YYYY-MM-DD format');
    }

    if (!Array.isArray(structuredEvents)) {
      throw new ValidationError('structuredEvents is required and must be an array');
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
