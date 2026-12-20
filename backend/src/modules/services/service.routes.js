import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import {
  createServiceController,
  deleteServiceController,
  getServiceController,
  listServiceDeploymentsController,
  listServicesController,
  updateServiceController,
} from './service.controller.js';
import { validateDeploymentListQuery } from '../deployments/deployment.validation.js';
import {
  validateCreateService,
  validateServiceId,
  validateServiceListQuery,
  validateUpdateService,
} from './service.validation.js';

const router = Router();

router
  .route('/')
  .get(
    validate({ query: validateServiceListQuery }),
    asyncHandler(listServicesController),
  )
  .post(
    validate({ body: validateCreateService }),
    asyncHandler(createServiceController),
  );

router.get(
  '/:serviceId/deployments',
  validate({ params: validateServiceId, query: validateDeploymentListQuery }),
  asyncHandler(listServiceDeploymentsController),
);

router
  .route('/:serviceId')
  .all(validate({ params: validateServiceId }))
  .get(asyncHandler(getServiceController))
  .patch(
    validate({ body: validateUpdateService }),
    asyncHandler(updateServiceController),
  )
  .delete(asyncHandler(deleteServiceController));

export default router;
