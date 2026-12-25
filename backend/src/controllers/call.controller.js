import mongoose from "mongoose";
import Call from "../models/call.model.js";
import { getAllReceiverSocketIds, io } from "../lib/socket.js";

const PAGE_SIZE = 50;

function notifyUserHistoryChanged(userId) {
  getAllReceiverSocketIds(userId).forEach((socketId) => {
    io.to(socketId).emit("call:history-updated");
  });
}

export const recoverInterruptedCalls = async () => {
  const endedAt = new Date();
  await Call.updateMany(
    { status: "ringing" },
    { $set: { status: "missed", endedAt } },
  );
  await Call.updateMany(
    { status: "connecting" },
    { $set: { status: "failed", endedAt } },
  );

  const connectedCalls = await Call.find({ status: "connected" })
    .select("_id connectedAt")
    .lean();
  await Promise.all(connectedCalls.map((call) => {
    const durationSeconds = call.connectedAt
      ? Math.max(0, Math.floor((endedAt.getTime() - call.connectedAt.getTime()) / 1000))
      : 0;
    return Call.updateOne(
      { _id: call._id, status: "connected" },
      { $set: { status: "completed", endedAt, durationSeconds } },
    );
  }));
};

export const getCallHistory = async (req, res) => {
  try {
    const userId = req.user._id;
    const withUser = req.query.withUser;
    if (withUser && !mongoose.Types.ObjectId.isValid(withUser)) {
      return res.status(400).json({ message: "Invalid chat user" });
    }

    const filters = [
      withUser
        ? {
            $or: [
              { callerId: userId, recipientId: withUser },
              { recipientId: userId, callerId: withUser },
            ],
          }
        : { $or: [{ callerId: userId }, { recipientId: userId }] },
      { deletedBy: { $ne: userId } },
      { status: { $nin: ["ringing", "connecting", "connected"] } },
    ];

    if (req.query.before) {
      if (!mongoose.Types.ObjectId.isValid(req.query.before)) {
        return res.status(400).json({ message: "Invalid call history cursor" });
      }
      filters.push({ _id: { $lt: new mongoose.Types.ObjectId(req.query.before) } });
    }

    const calls = await Call.find({ $and: filters })
      .sort({ _id: -1 })
      .limit(PAGE_SIZE + 1)
      .populate("callerId", "fullName profilePic")
      .populate("recipientId", "fullName profilePic")
      .lean();

    const hasMore = calls.length > PAGE_SIZE;
    const items = hasMore ? calls.slice(0, PAGE_SIZE) : calls;
    res.json({
      calls: items,
      nextCursor: hasMore ? String(items[items.length - 1]._id) : null,
    });
  } catch (error) {
    console.error("Error loading call history:", error);
    res.status(500).json({ message: "Unable to load call history" });
  }
};

export const deleteCallHistoryEntry = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid call history entry" });
    }

    const call = await Call.findOneAndUpdate(
      {
        _id: req.params.id,
        $or: [{ callerId: req.user._id }, { recipientId: req.user._id }],
      },
      { $addToSet: { deletedBy: req.user._id } },
      { new: true },
    );

    if (!call) return res.status(404).json({ message: "Call history entry not found" });
    const updatedCall = await Call.findById(call._id).select("callerId recipientId deletedBy").lean();
    const deletedByBoth = updatedCall &&
      [updatedCall.callerId, updatedCall.recipientId].every((participantId) =>
        updatedCall.deletedBy.some((deletedBy) => String(deletedBy) === String(participantId)),
      );
    if (deletedByBoth) {
      await Call.deleteOne({ _id: call._id });
    }
    notifyUserHistoryChanged(req.user._id);
    res.json({ success: true });
  } catch (error) {
    console.error("Error deleting call history entry:", error);
    res.status(500).json({ message: "Unable to delete call history entry" });
  }
};

export const clearCallHistory = async (req, res) => {
  try {
    await Call.updateMany(
      {
        $or: [{ callerId: req.user._id }, { recipientId: req.user._id }],
        deletedBy: { $ne: req.user._id },
      },
      { $addToSet: { deletedBy: req.user._id } },
    );
    await Call.deleteMany({
      $or: [{ callerId: req.user._id }, { recipientId: req.user._id }],
      $expr: {
        $and: [
          { $in: ["$callerId", "$deletedBy"] },
          { $in: ["$recipientId", "$deletedBy"] },
        ],
      },
    });
    notifyUserHistoryChanged(req.user._id);
    res.json({ success: true });
  } catch (error) {
    console.error("Error clearing call history:", error);
    res.status(500).json({ message: "Unable to clear call history" });
  }
};
