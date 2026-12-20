import mongoose from 'mongoose';
import { activityEventSchema } from '../activity/activity.model.js';
import { registerActivityOwnerModel } from '../activity/activity.service.js';

const stageEventSchema = new mongoose.Schema(
  {
    stage: {
      type: String,
      enum: ['queued', 'building', 'deploying', 'succeeded', 'failed'],
      required: true,
    },
    at: { type: Date, required: true, default: Date.now },
    message: { type: String, required: true, maxlength: 300 },
  },
  { _id: false, strict: 'throw' },
);

const deploymentSchema = new mongoose.Schema(
  {
    serviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      required: true,
    },
    version: { type: String, required: true, trim: true, maxlength: 100 },
    previousVersion: { type: String, trim: true, default: null },
    type: { type: String, enum: ['standard', 'rollback'], default: 'standard', required: true },
    rollbackOfDeploymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Deployment',
      default: null,
    },
    status: {
      type: String,
      enum: ['queued', 'building', 'deploying', 'succeeded', 'failed'],
      default: 'queued',
      required: true,
    },
    requestedOutcome: {
      type: String,
      enum: ['success', 'failure'],
      required: true,
    },
    failureReason: { type: String, default: null, maxlength: 300 },
    startedAt: { type: Date, default: Date.now },
    finishedAt: { type: Date, default: null },
    stageEvents: { type: [stageEventSchema], default: [] },
    finalizationTarget: {
      type: String,
      enum: ['none', 'succeeded', 'failed'],
      default: 'none',
      select: false,
    },
    versionAppliedAt: {
      type: Date,
      default: null,
      select: false,
    },
    pendingActivity: {
      type: [activityEventSchema],
      default: [],
      select: false,
    },
  },
  { timestamps: true, strict: 'throw' },
);

deploymentSchema.index({ serviceId: 1, createdAt: -1 });
deploymentSchema.index({ status: 1, createdAt: -1 });
// Supports dashboard completed-deployment outcome aggregations over finishedAt.
deploymentSchema.index({ status: 1, finishedAt: -1 });
deploymentSchema.index({ rollbackOfDeploymentId: 1 });

export const Deployment =
  mongoose.models.Deployment ??
  mongoose.model('Deployment', deploymentSchema, 'deployments');

registerActivityOwnerModel(Deployment);
