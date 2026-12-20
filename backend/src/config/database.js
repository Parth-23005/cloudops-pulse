import mongoose from 'mongoose';
import { env } from './env.js';

let supportsTransactions = false;

export async function connectDatabase() {
  await mongoose.connect(env.mongoUri);

  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  supportsTransactions = Boolean(
    hello.setName || hello.msg === 'isdbgrid' || hello.serviceId,
  );

  return { supportsTransactions };
}

export function transactionsAvailable() {
  return supportsTransactions;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}
