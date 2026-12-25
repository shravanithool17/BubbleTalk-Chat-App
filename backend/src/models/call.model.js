import mongoose from "mongoose";

const callSchema = new mongoose.Schema(
  {
    callId: { type: String, required: true, unique: true },
    callerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: ["ringing", "connecting", "connected", "completed", "missed", "rejected", "cancelled", "failed"],
      default: "ringing",
      required: true,
    },
    startedAt: { type: Date, required: true },
    answeredAt: { type: Date, default: null },
    connectedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    durationSeconds: { type: Number, default: 0, min: 0 },
    deletedBy: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  },
  { timestamps: true },
);

callSchema.index({ callerId: 1, startedAt: -1 });
callSchema.index({ recipientId: 1, startedAt: -1 });

const Call = mongoose.model("Call", callSchema);

export default Call;
