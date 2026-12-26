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

test("disconnecting an unaccepted tab does not end the accepted device's call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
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
  t.mock.timers.tick(45_000);
  await settle();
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

function createCallHarness(names) {
  const delivered = [];
  const records = new Map();
  let historyGate;
  let finishHistory;
  const slowHistory = () => { historyGate = new Promise((resolve) => { finishHistory = resolve; }); };
  const CallRecord = {
    async create(record) {
      records.set(record.callId, { ...record });
      return records.get(record.callId);
    },
    async findOneAndUpdate({ callId }, { $set }) {
      await historyGate;
      return records.has(callId) ? Object.assign(records.get(callId), $set) : null;
    },
  };
  const io = {
    to: (socketId) => ({ emit: (event, payload) => delivered.push({ socketId, event, payload }) }),
  };
  const sockets = Object.fromEntries(names.map((name) => [name, createSocket(`${name}-device`, name)]));
  for (const socket of Object.values(sockets)) {
    registerCallSignaling(io, socket, (userId) => [`${userId}-device`], CallRecord);
  }
  const dial = async (from, to) => {
    let callId;
    await sockets[from].trigger("call:initiate", { recipientId: to, requestId: "timer-test" }, (result) => {
      callId = result.callId;
    });
    return callId;
  };
  const endings = (callId) => delivered.filter(({ event, payload }) =>
    event === "call:ended" && payload.callId === callId);
  return { delivered, records, sockets, dial, endings, slowHistory, finishHistory: () => finishHistory() };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the server ring timer ends an unanswered call as missed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { records, dial, endings } = createCallHarness(["ring-a", "ring-b"]);
  const callId = await dial("ring-a", "ring-b");
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(endings(callId).map(({ payload }) => payload.reason), ["no_answer", "no_answer"]);
  assert.equal(records.get(callId).status, "missed");
});

test("the server ring timer cannot end a connected call or a later call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
  const { records, sockets, dial, endings } = createCallHarness(["live-a", "live-b"]);
  const connect = async (callId) => {
    await sockets["live-b"].trigger("call:accept", { callId });
    await sockets["live-b"].trigger("call:connected", { callId });
  };

  const first = await dial("live-a", "live-b");
  t.mock.timers.tick(7_000);
  await connect(first);
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(endings(first).length, 0);
  await sockets["live-a"].trigger("call:end", { callId: first });
  assert.equal(records.get(first).status, "completed");
  assert.equal(records.get(first).durationSeconds, 120);

  const second = await dial("live-a", "live-b");
  await connect(second);
  // A late hang-up for the first call must not affect the second.
  await sockets["live-a"].trigger("call:end", { callId: first });
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(endings(second).length, 0);
});

test("offers, answers and ICE candidates reach only the other participant", async () => {
  const { delivered, sockets, dial } = createCallHarness(["ice-a", "ice-b", "ice-c"]);
  const callId = await dial("ice-a", "ice-b");
  await sockets["ice-b"].trigger("call:accept", { callId });
  delivered.length = 0;

  sockets["ice-a"].trigger("call:offer", { callId, sdp: "offer" });
  sockets["ice-a"].trigger("call:ice-candidate", { callId, candidate: "from-a" });
  sockets["ice-b"].trigger("call:answer", { callId, sdp: "answer" });
  sockets["ice-b"].trigger("call:ice-candidate", { callId, candidate: "from-b" });
  sockets["ice-c"].trigger("call:ice-candidate", { callId, candidate: "intruder" });
  await sockets["ice-a"].trigger("call:end", { callId });

  assert.deepEqual(
    delivered.filter(({ event }) => !["call:ended", "call:history-updated"].includes(event))
      .map(({ socketId, event }) => [socketId, event]),
    [
      ["ice-b-device", "call:offer"],
      ["ice-b-device", "call:ice-candidate"],
      ["ice-a-device", "call:answer"],
      ["ice-a-device", "call:ice-candidate"],
    ],
  );
});

test("a connected call survives a dropped socket that resumes, and still ends if it never does", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
  const { delivered, sockets, dial, endings } = createCallHarness(["drop-a", "drop-b", "drop-c"]);
  const callId = await dial("drop-a", "drop-b");
  await sockets["drop-b"].trigger("call:accept", { callId });
  await sockets["drop-b"].trigger("call:connected", { callId });

  await sockets["drop-b"].trigger("disconnect");
  t.mock.timers.tick(10_000);
  let response;
  await sockets["drop-c"].trigger("call:resume", { callId }, (result) => { response = result; });
  assert.equal(response.error, "INVALID_CALL", "only participants can resume");
  await sockets["drop-b"].trigger("call:resume", { callId }, (result) => { response = result; });
  assert.equal(response.callId, callId);
  assert.ok(delivered.some(({ socketId, event }) => socketId === "drop-a-device" && event === "call:resumed"));
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(endings(callId).length, 0);

  delivered.length = 0;
  sockets["drop-a"].trigger("call:offer", { callId, sdp: "restart" });
  assert.equal(delivered[0].event, "call:offer", "a connected call can renegotiate its network path");

  await sockets["drop-a"].trigger("disconnect");
  t.mock.timers.tick(44_999);
  await settle();
  assert.equal(endings(callId).length, 0);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(endings(callId)[0].payload.reason, "disconnected");
  await sockets["drop-a"].trigger("call:resume", { callId }, (result) => { response = result; });
  assert.equal(response.error, "INVALID_CALL");
});

test("an immediate redial rings only after the previous call's ending is delivered", async () => {
  const { delivered, sockets, dial, slowHistory, finishHistory } = createCallHarness(["redial-a", "redial-b"]);
  const first = await dial("redial-a", "redial-b");
  await sockets["redial-b"].trigger("call:accept", { callId: first });
  delivered.length = 0;
  // The first call's history write is still pending when the redial starts.
  slowHistory();
  const ending = sockets["redial-a"].trigger("call:end", { callId: first });
  const second = dial("redial-a", "redial-b");
  await settle();
  finishHistory();
  await Promise.all([ending, second]);
  assert.deepEqual(
    delivered.filter(({ socketId, event }) => socketId === "redial-b-device" && event !== "call:history-updated")
      .map(({ event }) => event),
    ["call:ended", "call:incoming"],
  );
});

test("a device that connects while a call is ringing rings too, but not after it ends", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delivered = [];
  const io = { to: (socketId) => ({ emit: (event, payload) => delivered.push({ socketId, event, payload }) }) };
  const CallRecord = { create: async (record) => record, findOneAndUpdate: async () => null };
  const online = { "late-caller": ["late-caller-device"], "late-recipient": ["first-device"] };
  const connect = (id, userId) => {
    const socket = createSocket(id, userId);
    registerCallSignaling(io, socket, (user) => online[user] || [], CallRecord);
    return socket;
  };
  const rang = (id) => delivered.filter(({ socketId, event }) => socketId === id && event === "call:incoming");

  const caller = connect("late-caller-device", "late-caller");
  connect("first-device", "late-recipient");
  let callId;
  await caller.trigger("call:initiate", { recipientId: "late-recipient", requestId: "late" }, (result) => { callId = result.callId; });

  connect("second-device", "late-recipient");
  assert.deepEqual(rang("second-device").map(({ payload }) => [payload.callId, payload.caller.fullName]), [[callId, "late-caller"]]);
  connect("caller-second-device", "late-caller");
  assert.equal(rang("caller-second-device").length, 0);

  t.mock.timers.tick(30_000);
  await settle();
  connect("third-device", "late-recipient");
  assert.equal(rang("third-device").length, 0);
});

test("a lost connection ends a connected call once and tells both people why", async () => {
  const { records, sockets, dial, endings } = createCallHarness(["lost-a", "lost-b"]);
  const callId = await dial("lost-a", "lost-b");
  await sockets["lost-b"].trigger("call:accept", { callId });
  await sockets["lost-a"].trigger("call:connected", { callId });

  await Promise.all([
    sockets["lost-a"].trigger("call:end", { callId, reason: "connection_lost" }),
    sockets["lost-b"].trigger("call:end", { callId, reason: "connection_lost" }),
  ]);
  assert.deepEqual(endings(callId).map(({ payload }) => payload.reason), ["connection_lost", "connection_lost"]);
  assert.deepEqual(endings(callId).map(({ socketId }) => socketId).sort(), ["lost-a-device", "lost-b-device"]);
  assert.equal(records.get(callId).status, "completed");
});
