import assert from "node:assert/strict";
import test from "node:test";
import { registerCallSignaling } from "../src/lib/callSignaling.js";

function createSocket(id, userId) {
  const handlers = new Map();
  return {
    id,
    data: { userId, user: { _id: userId, fullName: userId, profilePic: "" } },
    handlers,
    on(event, handler) {
      handlers.set(event, handler);
    },
    trigger(event, ...args) {
      return handlers.get(event)?.(...args);
    },
  };
}

test("disconnecting an unaccepted tab does not end the accepted device's call", async () => {
  const delivered = [];
  const persistedCalls = new Map();
  const CallRecord = {
    async create(record) {
      persistedCalls.set(record.callId, { ...record });
      return persistedCalls.get(record.callId);
    },
    async findOneAndUpdate(filter, update) {
      const record = persistedCalls.get(filter.callId);
      if (!record) return null;
      Object.assign(record, update.$set);
      return record;
    },
  };
  const socketsByUser = new Map();
  const io = {
    to(socketId) {
      return {
        emit(event, payload) {
          delivered.push({ socketId, event, payload });
        },
      };
    },
  };
  const caller = createSocket("caller-device", "caller");
  const acceptedTab = createSocket("accepted-tab", "recipient");
  const otherTab = createSocket("other-tab", "recipient");
  socketsByUser.set("caller", [caller]);
  socketsByUser.set("recipient", [acceptedTab, otherTab]);

  const getSocketsForUser = (userId) =>
    (socketsByUser.get(userId) || []).map((socket) => socket.id);

  for (const socket of [caller, acceptedTab, otherTab]) {
    registerCallSignaling(io, socket, getSocketsForUser, CallRecord);
  }

  let callId;
  await caller.trigger("call:initiate", { recipientId: "recipient", requestId: "test-request" }, (result) => {
    callId = result.callId;
  });
  assert.ok(callId);

  await acceptedTab.trigger("call:accept", { callId });
  caller.trigger("call:offer", { callId, sdp: "test-offer" });
  await acceptedTab.trigger("call:connected", { callId });
  await otherTab.trigger("disconnect");

  assert.ok(delivered.some(({ socketId, event, payload }) =>
    socketId === "accepted-tab" && event === "call:offer" && payload.callId === callId));
  assert.equal(delivered.some(({ socketId, event, payload }) =>
    socketId === "caller-device" && event === "call:ended" && payload.callId === callId), false);

  await acceptedTab.trigger("disconnect");
  assert.ok(delivered.some(({ socketId, event, payload }) =>
    socketId === "caller-device" && event === "call:ended" &&
    payload.callId === callId && payload.reason === "disconnected"));
  assert.equal(persistedCalls.get(callId).status, "completed");
  assert.equal(typeof persistedCalls.get(callId).durationSeconds, "number");
});

test("offline calls are persisted as missed without starting a call", async () => {
  const persistedCalls = new Map();
  const CallRecord = {
    async create(record) {
      persistedCalls.set(record.callId, { ...record });
      return persistedCalls.get(record.callId);
    },
    async findOneAndUpdate(filter, update) {
      const record = persistedCalls.get(filter.callId);
      if (!record) return null;
      Object.assign(record, update.$set);
      return record;
    },
  };
  const caller = createSocket("offline-caller-device", "offline-caller");
  const io = { to: () => ({ emit() {} }) };
  const getSocketsForUser = (userId) => userId === "offline-caller" ? [caller.id] : [];
  registerCallSignaling(io, caller, getSocketsForUser, CallRecord);

  let response;
  await caller.trigger(
    "call:initiate",
    { recipientId: "offline-recipient", requestId: "offline-request" },
    (result) => { response = result; },
  );

  assert.equal(response.error, "OFFLINE");
  assert.equal(response.status, "missed");
  assert.equal(response.durationSeconds, 0);
  assert.equal(persistedCalls.get(response.callId).status, "missed");

  let retryResponse;
  await caller.trigger(
    "call:initiate",
    { recipientId: "offline-recipient", requestId: "offline-retry" },
    (result) => { retryResponse = result; },
  );
  assert.equal(retryResponse.error, "OFFLINE");
});
