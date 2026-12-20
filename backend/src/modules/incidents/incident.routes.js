import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import {
  acknowledgeIncidentController,
  createIncidentController,
  getIncidentController,
  listIncidentsController,
  resolveIncidentController,
  updateIncidentController,
} from './incident.controller.js';
import {
  validateAcknowledgeIncident,
  validateCreateIncident,
  validateIncidentId,
  validateIncidentListQuery,
  validateResolveIncident,
  validateUpdateIncident,
} from './incident.validation.js';

const router = Router();

router
  .route('/')
  .get(
    validate({ query: validateIncidentListQuery }),
    asyncHandler(listIncidentsController),
  )
  .post(
    validate({ body: validateCreateIncident }),
    asyncHandler(createIncidentController),
  );

router
  .route('/:incidentId')
  .all(validate({ params: validateIncidentId }))
  .get(asyncHandler(getIncidentController))
  .patch(
    validate({ body: validateUpdateIncident }),
    asyncHandler(updateIncidentController),
  );

router.post(
  '/:incidentId/acknowledge',
  validate({ params: validateIncidentId, body: validateAcknowledgeIncident }),
  asyncHandler(acknowledgeIncidentController),
);

router.post(
  '/:incidentId/resolve',
  validate({ params: validateIncidentId, body: validateResolveIncident }),
  asyncHandler(resolveIncidentController),
);

export default router;
