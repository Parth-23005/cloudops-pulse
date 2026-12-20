import mongoose from 'mongoose';
import { activityEventSchema } from '../activity/activity.model.js';
import { registerActivityOwnerModel } from '../activity/activity.service.js';

const serviceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 140 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    environment: {
      type: String,
      required: true,
      enum: ['development', 'staging', 'production'],
    },
    repositoryUrl: { type: String, trim: true, default: null },
    currentVersion: { type: String, trim: true, default: null },
    previousVersion: { type: String, trim: true, default: null },
    status: {
      type: String,
      enum: ['healthy', 'degraded', 'down'],
      default: 'healthy',
      required: true,
    },
    activeDeploymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Deployment',
      default: null,
      select: false,
    },
    // Internal monotonic coordination field incremented in-transaction by
    // incident create/relink operations to prevent write skew against deleteService.
    incidentRefSeq: {
      type: Number,
      default: 0,
      select: false,
    },
    pendingActivity: {
      type: [activityEventSchema],
      default: [],
      select: false,
    },
    deletedAt: { type: Date, default: null, select: false },
  },
  { timestamps: true, strict: 'throw' },
);

serviceSchema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: { deletedAt: { $type: 'null' } },
  },
);
serviceSchema.index({ status: 1, environment: 1, createdAt: -1 });
serviceSchema.index({ deletedAt: 1, createdAt: -1 });

export const Service =
  mongoose.models.Service ?? mongoose.model('Service', serviceSchema, 'services');

registerActivityOwnerModel(Service);
