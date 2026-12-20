import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { listActivityController } from './activity.controller.js';
import { validateActivityQuery } from './activity.validation.js';

const router = Router();

router.get(
  '/',
  validate({ query: validateActivityQuery }),
  asyncHandler(listActivityController),
);

export default router;
