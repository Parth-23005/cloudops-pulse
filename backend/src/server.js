import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { drainPendingActivity } from './modules/activity/activity.service.js';
import {
  recoverInterruptedDeployments,
  stopActiveSimulations,
} from './modules/deployments/deployment.service.js';
import { env } from './config/env.js';

let server;
let shutdownPromise;

async function start() {
  await connectDatabase();
  await recoverInterruptedDeployments();
  const activityDrain = await drainPendingActivity();
  if (activityDrain.failed > 0) {
    console.warn('API started with pending activity events awaiting retry', activityDrain);
  }

  server = createApp().listen(env.port, () => {
    console.info(`CloudOps Pulse API listening on port ${env.port}`);
  });
}

function stop(signal) {
  if (shutdownPromise) {
    return shutdownPromise;
  }

  shutdownPromise = (async () => {
    console.info(`Received ${signal}; shutting down API`);
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    await stopActiveSimulations();
    await disconnectDatabase();
  })();

  return shutdownPromise;
}

process.once('SIGINT', () => stop('SIGINT').catch((error) => {
  console.error('API shutdown failed', error);
  process.exitCode = 1;
}));
process.once('SIGTERM', () => stop('SIGTERM').catch((error) => {
  console.error('API shutdown failed', error);
  process.exitCode = 1;
}));

start().catch((error) => {
  console.error('API startup failed', error);
  process.exitCode = 1;
});
