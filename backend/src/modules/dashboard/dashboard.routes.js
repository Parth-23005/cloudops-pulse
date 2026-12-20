import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { getDashboardSummaryController } from './dashboard.controller.js';
import { validateDashboardQuery } from './dashboard.validation.js';

const router = Router();

router.get(
  '/summary',
  validate({ query: validateDashboardQuery }),
  asyncHandler(getDashboardSummaryController),
);

export default router;
