import mongoose from 'mongoose';

const activityEventFields = {
  eventId: { type: String, required: true },
  entityType: {
    type: String,
    required: true,
    enum: ['service', 'deployment', 'incident'],
  },
  entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
  action: { type: String, required: true, trim: true },
  summary: { type: String, required: true, trim: true, maxlength: 500 },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  occurredAt: { type: Date, required: true, default: Date.now },
};

export const activityEventSchema = new mongoose.Schema(activityEventFields, {
  _id: false,
  strict: 'throw',
});

const activityLogSchema = new mongoose.Schema(activityEventFields, {
  timestamps: false,
  strict: 'throw',
});

activityLogSchema.index({ eventId: 1 }, { unique: true });
activityLogSchema.index({ occurredAt: -1 });
activityLogSchema.index({ entityType: 1, entityId: 1, occurredAt: -1 });

export const ActivityLog =
  mongoose.models.ActivityLog ??
  mongoose.model('ActivityLog', activityLogSchema, 'activity_logs');
