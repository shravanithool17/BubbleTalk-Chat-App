import { getAllReceiverSocketIds } from "./socket.js";
import Call from "../models/call.model.js";

const activeCalls = new Map();
const userActiveCalls = new Map();
const invitationCount = new Map();
const pendingEndings = new Map();
const RING_TIMEOUT_MS = 30_000;
const RECONNECT_GRACE_MS = 45_000;

function profile(user) {
  return {
    _id: String(user._id),
    fullName: user.fullName,
    profilePic: user.profilePic || "",
  };
}

function ack(callback, payload) {
  if (typeof callback === "function") callback(payload);
}

function getCallStatus(call, reason) {
  if (call.connectedAt) return "completed";
  if (reason === "no_answer" || reason === "offline") return "missed";
  if (reason === "rejected") return "rejected";
  if (reason === "cancelled") return "cancelled";
  return "failed";
}

function endCall(io, call, reason, getSocketsForUser, CallRecord) {
  if (!call || call.ended) return;
  const ending = finishCall(io, call, reason, getSocketsForUser, CallRecord);
  for (const userId of [call.callerId, call.recipientId]) {
    pendingEndings.set(userId, ending);
    void ending.finally(() => {
      if (pendingEndings.get(userId) === ending) pendingEndings.delete(userId);
    });
  }
  return ending;
}

async function finishCall(io, call, reason, getSocketsForUser, CallRecord) {
  call.ended = true;
  clearTimeout(call.ringTimer);
  clearTimeout(call.callerDropTimer);
  clearTimeout(call.answererDropTimer);

  activeCalls.delete(call.callId);
  for (const userId of [call.callerId, call.recipientId]) {
    if (userActiveCalls.get(userId) === call.callId) userActiveCalls.delete(userId);
  }

  const endedAt = new Date();
  const status = getCallStatus(call, reason);
  const durationSeconds = call.connectedAt
    ? Math.max(0, Math.floor((endedAt.getTime() - call.connectedAt.getTime()) / 1000))
    : 0;
  let historySaved = true;

  try {
    const updatedCall = await CallRecord.findOneAndUpdate(
      { callId: call.callId },
      {
        $set: {
          status,
          answeredAt: call.answeredAt || null,
          connectedAt: call.connectedAt || null,
          endedAt,
          durationSeconds,
        },
      },
    );
    if (!updatedCall) historySaved = false;
  } catch (error) {
    historySaved = false;
    console.error("Unable to persist ended call:", error);
  }

  for (const userId of new Set([call.callerId, call.recipientId])) {
    getSocketsForUser(userId).forEach((socketId) => {
      io.to(socketId).emit("call:ended", {
        callId: call.callId,
        reason,
        status,
        durationSeconds,
        endedAt: endedAt.toISOString(),
        historySaved,
      });
      io.to(socketId).emit("call:history-updated", { callId: call.callId });
    });
  }

  return { status, durationSeconds, endedAt: endedAt.toISOString(), historySaved };
}

export function registerCallSignaling(
  io,
  socket,
  getSocketsForUser = getAllReceiverSocketIds,
  CallRecord = Call,
) {
  const userId = socket.data.userId;
  const user = socket.data.user;

  // A device that connects or reconnects while a call is still ringing should ring too.
  const pending = activeCalls.get(userActiveCalls.get(userId));
  if (pending?.ringTimer && pending.phase === "ringing" && pending.recipientId === userId) {
    io.to(socket.id).emit("call:incoming", { callId: pending.callId, caller: pending.caller });
  }

  socket.on("call:initiate", async ({ recipientId, requestId } = {}, callback) => {
    if (typeof recipientId !== "string" || typeof requestId !== "string") {
      return ack(callback, { error: "INVALID_REQUEST" });
    }

    const targetId = recipientId.trim();
    if (!targetId || targetId === userId) {
      return ack(callback, { error: "INVALID_TARGET" });
    }
    if (userActiveCalls.has(userId) || userActiveCalls.has(targetId)) {
      return ack(callback, { error: "BUSY" });
    }

    const count = (invitationCount.get(userId) || 0) + 1;
    if (count > 8) return ack(callback, { error: "RATE_LIMITED" });
    invitationCount.set(userId, count);
    const invitationTimer = setTimeout(() => {
      invitationCount.set(userId, Math.max(0, (invitationCount.get(userId) || 1) - 1));
    }, 60_000);
    invitationTimer.unref?.();

    const callId = `call_${requestId}_${Date.now()}`;
    const call = {
      callId,
      caller: profile(user),
      callerId: userId,
      callerSocketId: socket.id,
      recipientId: targetId,
      acceptedById: null,
      acceptedSocketId: null,
      phase: "ringing",
      ended: false,
      startedAt: new Date(),
      answeredAt: null,
      connectedAt: null,
    };

    activeCalls.set(callId, call);
    userActiveCalls.set(userId, callId);
    userActiveCalls.set(targetId, callId);

    try {
      await CallRecord.create({
        callId,
        callerId: userId,
        recipientId: targetId,
        status: "ringing",
        startedAt: call.startedAt,
      });
    } catch (error) {
      activeCalls.delete(callId);
      if (userActiveCalls.get(userId) === callId) userActiveCalls.delete(userId);
      if (userActiveCalls.get(targetId) === callId) userActiveCalls.delete(targetId);
      console.error("Unable to create call history entry:", error);
      return ack(callback, { error: "CALL_HISTORY_UNAVAILABLE" });
    }

    // On an immediate redial, "call:ended" must arrive before "call:incoming" or the ring is ignored.
    await Promise.all([pendingEndings.get(userId), pendingEndings.get(targetId)]);
    if (call.ended) return ack(callback, { error: "INVALID_CALL" });

    const targetSockets = getSocketsForUser(targetId);
    if (targetSockets.length === 0) {
      const result = await endCall(io, call, "offline", getSocketsForUser, CallRecord);
      return ack(callback, { error: "OFFLINE", callId, ...result });
    }

    call.ringTimer = setTimeout(() => {
      void endCall(io, call, "no_answer", getSocketsForUser, CallRecord);
    }, RING_TIMEOUT_MS);

    targetSockets.forEach((socketId) => {
      io.to(socketId).emit("call:incoming", {
        callId,
        caller: call.caller,
      });
    });

    ack(callback, { callId });
  });

  socket.on("call:accept", async ({ callId } = {}, callback) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || call.phase !== "ringing" || call.recipientId !== userId) {
      return ack(callback, { error: "INVALID_CALL" });
    }

    call.phase = "connecting";
    call.acceptedById = userId;
    call.acceptedSocketId = socket.id;
    call.answeredAt = new Date();
    clearTimeout(call.ringTimer);

    try {
      const updatedCall = await CallRecord.findOneAndUpdate(
        { callId },
        { $set: { status: "connecting", answeredAt: call.answeredAt } },
      );
      if (!updatedCall) throw new Error("Call history record was not found");
    } catch (error) {
      console.error("Unable to persist call acceptance:", error);
      await endCall(io, call, "failed", getSocketsForUser, CallRecord);
      return ack(callback, { error: "CALL_HISTORY_UNAVAILABLE" });
    }

    getSocketsForUser(call.recipientId).forEach((socketId) => {
      if (socketId !== socket.id) {
        io.to(socketId).emit("call:ended", { callId, reason: "accepted_elsewhere" });
      }
    });

    io.to(call.callerSocketId).emit("call:accepted", {
      callId,
      answerer: profile(user),
      answererSocketId: socket.id,
    });
    ack(callback, { callId });
  });

  socket.on("call:connected", async ({ callId } = {}) => {
    const call = activeCalls.get(callId);
    if (
      !call ||
      call.ended ||
      call.phase !== "connecting" ||
      (call.callerSocketId !== socket.id && call.acceptedSocketId !== socket.id)
    ) return;

    call.phase = "connected";
    if (!call.connectedAt) {
      call.connectedAt = new Date();
      try {
        const updatedCall = await CallRecord.findOneAndUpdate(
          { callId, connectedAt: null },
          { $set: { status: "connected", connectedAt: call.connectedAt } },
        );
        if (!updatedCall) throw new Error("Call history record was not found");
      } catch (error) {
        console.error("Unable to persist call connection time:", error);
      }
    }

    const payload = { callId, connectedAt: call.connectedAt.toISOString() };
    io.to(call.callerSocketId).emit("call:connected", payload);
    io.to(call.acceptedSocketId).emit("call:connected", payload);
  });

  socket.on("call:reject", async ({ callId } = {}, callback) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || call.recipientId !== userId) {
      return ack(callback, { error: "INVALID_CALL" });
    }
    const result = await endCall(io, call, "rejected", getSocketsForUser, CallRecord);
    ack(callback, { callId, ...result });
  });

  socket.on("call:cancel", async ({ callId } = {}, callback) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || call.callerId !== userId) {
      return ack(callback, { error: "INVALID_CALL" });
    }
    const result = await endCall(io, call, "cancelled", getSocketsForUser, CallRecord);
    ack(callback, { callId, ...result });
  });

  socket.on("call:resume", ({ callId } = {}, callback) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || ![call.callerId, call.recipientId].includes(userId)) {
      return ack(callback, { error: "INVALID_CALL" });
    }
    if (call.phase === "connected") {
      const side = call.callerId === userId ? "caller" : "answerer";
      clearTimeout(call[`${side}DropTimer`]);
      call[side === "caller" ? "callerSocketId" : "acceptedSocketId"] = socket.id;
      io.to(call.callerSocketId).emit("call:resumed", { callId });
    }
    ack(callback, { callId });
  });

  socket.on("call:end", async ({ callId, reason } = {}, callback) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || ![call.callerId, call.recipientId].includes(userId)) {
      return ack(callback, { error: "INVALID_CALL" });
    }
    const isConnectionProblem =
      (call.phase === "connecting" && reason === "connection_failed") ||
      (call.phase === "connected" && reason === "connection_lost");
    const result = await endCall(
      io,
      call,
      call.phase === "ringing" ? "no_answer" : isConnectionProblem ? reason : "ended",
      getSocketsForUser,
      CallRecord,
    );
    ack(callback, { callId, ...result });
  });

  socket.on("call:offer", ({ callId, sdp } = {}) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || !["connecting", "connected"].includes(call.phase) || call.callerId !== userId) return;
    if (!sdp || typeof sdp !== "string") return;
    io.to(call.acceptedSocketId).emit("call:offer", { callId, sdp });
  });

  socket.on("call:answer", ({ callId, sdp } = {}) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || call.acceptedById !== userId) return;
    if (!sdp || typeof sdp !== "string") return;
    io.to(call.callerSocketId).emit("call:answer", { callId, sdp });
  });

  socket.on("call:ice-candidate", ({ callId, candidate } = {}) => {
    const call = activeCalls.get(callId);
    if (!call || call.ended || !candidate) return;
    if (![call.callerId, call.acceptedById].includes(userId)) return;

    const targetSocketId = userId === call.callerId
      ? call.acceptedSocketId
      : call.callerSocketId;
    if (targetSocketId) io.to(targetSocketId).emit("call:ice-candidate", { callId, candidate });
  });

  socket.on("disconnect", async () => {
    for (const callId of Array.from(activeCalls.keys())) {
      const call = activeCalls.get(callId);
      if (!call || call.ended) continue;
      const side = call.callerSocketId === socket.id ? "caller"
        : call.acceptedSocketId === socket.id ? "answerer" : null;
      if (!side) continue;
      if (call.phase === "connected") {
        // Media flows peer to peer, so let a briefly dropped socket come back.
        call[`${side}DropTimer`] = setTimeout(() => {
          void endCall(io, call, "disconnected", getSocketsForUser, CallRecord);
        }, RECONNECT_GRACE_MS);
      } else {
        await endCall(io, call, "disconnected", getSocketsForUser, CallRecord);
      }
    }
  });
}
