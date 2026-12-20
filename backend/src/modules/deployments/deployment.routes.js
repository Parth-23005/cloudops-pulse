import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import {
  createDeploymentController,
  getDeploymentController,
  listDeploymentsController,
  rollbackController,
} from './deployment.controller.js';
import {
  validateCreateDeployment,
  validateDeploymentId,
  validateDeploymentListQuery,
  validateRollback,
} from './deployment.validation.js';

const router = Router();

router
  .route('/')
  .get(
    validate({ query: validateDeploymentListQuery }),
    asyncHandler(listDeploymentsController),
  )
  .post(
    validate({ body: validateCreateDeployment }),
    asyncHandler(createDeploymentController),
  );

router
  .route('/:deploymentId')
  .all(validate({ params: validateDeploymentId }))
  .get(asyncHandler(getDeploymentController));

router.post(
  '/:deploymentId/rollback',
  validate({ params: validateDeploymentId, body: validateRollback }),
  asyncHandler(rollbackController),
);

export default router;
