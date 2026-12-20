import mongoose from 'mongoose';
import { activityEventSchema } from '../activity/activity.model.js';
import { registerActivityOwnerModel } from '../activity/activity.service.js';

const incidentSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, required: true, trim: true, maxlength: 3000 },
    serviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      default: null,
    },
    severity: {
      type: String,
      enum: ['low', 'medium', 'high', 'critical'],
      required: true,
    },
    status: {
      type: String,
      enum: ['open', 'acknowledged', 'resolved'],
      default: 'open',
      required: true,
    },
    startedAt: { type: Date, required: true, default: Date.now },
    acknowledgedAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
    resolution: { type: String, trim: true, maxlength: 3000, default: null },
    pendingActivity: {
      type: [activityEventSchema],
      default: [],
      select: false,
    },
  },
  { timestamps: true, strict: 'throw' },
);

incidentSchema.index({ status: 1, severity: 1, createdAt: -1 });
incidentSchema.index({ serviceId: 1, createdAt: -1 });
// Supports default listIncidents sort and from/to range filtering on startedAt.
incidentSchema.index({ startedAt: -1, _id: -1 });

export const Incident =
  mongoose.models.Incident ??
  mongoose.model('Incident', incidentSchema, 'incidents');

registerActivityOwnerModel(Incident);
