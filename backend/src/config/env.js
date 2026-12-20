import 'dotenv/config';

function readPort(value) {
  const port = Number(value ?? 5000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}

function readNonNegativeInteger(value, name, fallback) {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return parsed;
}

const mongoUri = process.env.MONGODB_URI?.trim();
if (!mongoUri) {
  throw new Error('MONGODB_URI is required');
}

export const env = Object.freeze({
  port: readPort(process.env.PORT),
  mongoUri,
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  jsonBodyLimit: process.env.JSON_BODY_LIMIT ?? '100kb',
  simulationStageDelayMs: readNonNegativeInteger(
    process.env.SIMULATION_STAGE_DELAY_MS,
    'SIMULATION_STAGE_DELAY_MS',
    1000,
  ),
});
