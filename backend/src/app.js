import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import activityRoutes from './modules/activity/activity.routes.js';
import serviceRoutes from './modules/services/service.routes.js';
import deploymentRoutes from './modules/deployments/deployment.routes.js';
import incidentRoutes from './modules/incidents/incident.routes.js';
import dashboardRoutes from './modules/dashboard/dashboard.routes.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: env.clientOrigin }));
  app.use(express.json({ limit: env.jsonBodyLimit }));

  app.get('/api/v1/health', (request, response) => {
    const databaseConnected = mongoose.connection.readyState === 1;
    return response
      .status(databaseConnected ? 200 : 503)
      .json({ data: { status: databaseConnected ? 'ok' : 'unavailable', database: databaseConnected } });
  });

  app.use('/api/v1/services', serviceRoutes);
  app.use('/api/v1/deployments', deploymentRoutes);
  app.use('/api/v1/incidents', incidentRoutes);
  app.use('/api/v1/dashboard', dashboardRoutes);
  app.use('/api/v1/activity', activityRoutes);
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
