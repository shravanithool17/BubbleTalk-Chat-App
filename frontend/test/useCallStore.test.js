import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import toast from "react-hot-toast";
import { createServer } from "vite";

// Runs the real call store and WebRTC wrapper. Only the browser and network edges are faked.
let vite;
let useCallStore;
let useAuthStore;
let axiosInstance;
let shownErrors;
let socket;
let peers;
let callCount = 0;

class FakePeer {
  constructor(config) {
    this.config = config;
    this.iceConnectionState = "new";
    this.remoteDescription = null;
    this.localDescription = null;
    this.added = [];
    peers.push(this);
  }
  addTrack() {}
  async createOffer(options) { this.offerOptions = options; return { type: "offer", sdp: "offer-sdp" }; }
  async createAnswer() { return { type: "answer", sdp: "answer-sdp" }; }
  async setLocalDescription(description) { this.localDescription = description; }
  async setRemoteDescription(description) { this.remoteDescription = description; }
  async addIceCandidate(candidate) {
    assert.ok(this.remoteDescription, "candidate added before the remote description");
    this.added.push(candidate);
  }
  close() {}
  ice(state) {
    this.iceConnectionState = state;
    this.connectionState = state;
    this.oniceconnectionstatechange?.();
  }
  // Chrome reports a dead path here while iceConnectionState stays "disconnected".
  fail() {
    this.iceConnectionState = "disconnected";
    this.connectionState = "failed";
    this.onconnectionstatechange?.();
  }
}

function createSocket() {
  const handlers = new Map();
  return {
    connected: true,
    sent: [],
    on(event, handler) { handlers.set(event, handler); },
    off(event) { handlers.delete(event); },
    emit(event, payload, callback) { this.sent.push({ event, payload, callback }); },
    receive(event, payload) { return handlers.get(event)(payload); },
    last(event) { return this.sent.findLast((message) => message.event === event); },
    count(event) { return this.sent.filter((message) => message.event === event).length; },
  };
}

const flush = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
const state = () => useCallStore.getState();
const bob = { _id: "bob", fullName: "Bob" };
const alice = { _id: "alice", fullName: "Alice" };

async function dial() {
  callCount += 1;
  const callId = `call-${callCount}`;
  await state().startCall(bob);
  socket.last("call:initiate").callback({ callId });
  return callId;
}

async function connectOutgoing(callId) {
  await socket.receive("call:accepted", { callId, answerer: bob });
  await socket.receive("call:answer", { callId, sdp: "answer-sdp" });
  peers.at(-1).ice("connected");
}

async function acceptIncoming(callId) {
  socket.receive("call:incoming", { callId, caller: alice });
  await state().acceptCall();
}

// Holds /calls/ice open so a call can end while a peer is still being set up.
function holdIceRequest() {
  let release;
  axiosInstance.get = () => new Promise((resolve) => {
    release = () => resolve({ data: { iceServers: [] } });
  });
  return () => release();
}

const relay = { urls: "turn:relay.test", username: "test-user", credential: "test-credential" };
const serveRelay = () => { axiosInstance.get = async () => ({ data: { iceServers: [relay] } }); };

before(async () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () => [{ stop() {} }],
          getAudioTracks: () => [],
          getVideoTracks: () => [],
        }),
      },
    },
  });
  globalThis.RTCPeerConnection = FakePeer;

  vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  ({ useCallStore } = await vite.ssrLoadModule("/src/store/useCallStore.js"));
  ({ useAuthStore } = await vite.ssrLoadModule("/src/store/useAuthStore.js"));
  ({ axiosInstance } = await vite.ssrLoadModule("/src/lib/axios.js"));
});

after(() => vite?.close());

beforeEach(() => {
  shownErrors = [];
  mock.method(toast, "error", (message) => shownErrors.push(message));
  peers = [];
  serveRelay();
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  socket = createSocket();
  useAuthStore.setState({ socket });
  state().subscribe();
});

afterEach(() => {
  state().cleanup("ended");
  state().dismissCallSummary();
  state().unsubscribe();
  mock.restoreAll();
  mock.timers.reset();
});

test("a connected outgoing call outlives the ring and setup deadlines", async () => {
  const callId = await dial();
  mock.timers.tick(7_000);
  await connectOutgoing(callId);

  mock.timers.tick(23_000);
  assert.equal(state().phase, "connected", "ended 30s after dialing");
  mock.timers.tick(120_000);
  assert.equal(state().phase, "connected", "ended by the setup deadline");
  assert.equal(socket.count("call:end"), 0);
});

test("a connected incoming call outlives both deadlines", async () => {
  await acceptIncoming("incoming-long");
  socket.last("call:accept").callback({ callId: "incoming-long" });
  await socket.receive("call:offer", { callId: "incoming-long", sdp: "offer-sdp" });
  peers.at(-1).ice("connected");

  mock.timers.tick(150_000);
  assert.equal(state().phase, "connected");
  assert.equal(socket.count("call:end"), 0);
});

test("an unanswered call still ends as missed after 30 seconds", async () => {
  const callId = await dial();
  mock.timers.tick(29_999);
  assert.equal(state().phase, "ringing");
  mock.timers.tick(1);

  assert.equal(state().phase, "idle");
  assert.equal(socket.last("call:end").payload.callId, callId);
  assert.equal(state().lastCallSummary.status, "missed");
});

test("an accepted call that never connects ends at the setup deadline, not the ring deadline", async () => {
  const callId = await dial();
  mock.timers.tick(20_000);
  await socket.receive("call:accepted", { callId, answerer: bob });

  mock.timers.tick(44_999);
  assert.equal(state().phase, "connecting");
  mock.timers.tick(1);
  assert.equal(state().phase, "idle");
  assert.equal(state().lastCallSummary.status, "failed");
});

test("the setup deadline still applies when the ICE server request hangs", async () => {
  const release = holdIceRequest();
  const callId = await dial();
  const pending = socket.receive("call:accepted", { callId, answerer: bob });
  await flush();
  mock.timers.tick(45_000);
  assert.equal(state().phase, "idle");
  assert.equal(socket.last("call:end").payload.callId, callId);
  release();
  await pending;
});

test("the first call's timers do not end a second call", async () => {
  const first = await dial();
  mock.timers.tick(5_000);
  await connectOutgoing(first);
  state().endCall();

  const second = await dial();
  mock.timers.tick(29_000);
  assert.equal(state().callId, second);
  assert.equal(state().phase, "ringing");
  await connectOutgoing(second);
  mock.timers.tick(120_000);
  assert.equal(state().callId, second);
  assert.equal(state().phase, "connected");
  assert.equal(socket.count("call:end"), 1);
});

test("a first call still being set up when it ended does not touch the second call", async () => {
  const release = holdIceRequest();
  const first = await dial();
  const pending = socket.receive("call:accepted", { callId: first, answerer: bob });
  await flush();
  state().endCall();

  serveRelay();
  const second = await dial();
  release();
  await pending;
  assert.equal(state().callId, second);
  assert.equal(socket.count("call:offer"), 0, "the ended call must not send an offer");

  await connectOutgoing(second);
  mock.timers.tick(120_000);
  assert.equal(state().phase, "connected");
  assert.equal(socket.count("call:end"), 1);
});

test("a receiver is not left on Connecting when the call ends during setup", async () => {
  const release = holdIceRequest();
  await acceptIncoming("ended-in-setup");
  socket.last("call:accept").callback({ callId: "ended-in-setup" });
  const pending = socket.receive("call:offer", { callId: "ended-in-setup", sdp: "offer-sdp" });
  await flush();
  socket.receive("call:ended", { callId: "ended-in-setup", reason: "ended", status: "failed" });
  release();
  await pending;
  assert.equal(state().phase, "idle");
});

test("a late accept acknowledgement does not reopen an ended call", async () => {
  await acceptIncoming("ended-before-ack");
  socket.receive("call:ended", { callId: "ended-before-ack", reason: "cancelled", status: "cancelled" });
  socket.last("call:accept").callback({ callId: "ended-before-ack" });
  assert.equal(state().phase, "idle");
});

test("a temporary ICE disconnect keeps the call and clears its warning on recovery", async () => {
  const callId = await dial();
  await connectOutgoing(callId);
  peers.at(-1).ice("disconnected");
  assert.equal(state().phase, "connected");
  assert.equal(state().reconnecting, true);

  peers.at(-1).ice("connected");
  assert.equal(state().reconnecting, false);
  assert.equal(socket.count("call:end"), 0);
});

test("a connected call that never recovers ends once, 45 seconds after the connection was lost", async () => {
  const callId = await dial();
  await connectOutgoing(callId);
  mock.timers.tick(100_000);
  assert.equal(state().phase, "connected", "the limit must not run while the call is healthy");

  peers.at(-1).ice("disconnected");
  mock.timers.tick(20_000);
  peers.at(-1).fail();
  mock.timers.tick(24_999);
  assert.equal(state().phase, "connected");
  mock.timers.tick(1);
  assert.equal(state().phase, "idle", "later failures must not extend the limit");
  assert.equal(state().lastCallSummary.status, "completed");
  assert.deepEqual(socket.last("call:end").payload, { callId, reason: "connection_lost" });
  assert.equal(shownErrors.filter((message) => /connection was lost/.test(message)).length, 1);

  socket.receive("call:ended", { callId, reason: "connection_lost", status: "completed" });
  mock.timers.tick(100_000);
  assert.equal(socket.count("call:end"), 1);
  assert.equal(shownErrors.length, 1);
});

test("recovering cancels the reconnect limit, and a later loss gets a full one", async () => {
  const callId = await dial();
  await connectOutgoing(callId);
  peers.at(-1).ice("disconnected");
  mock.timers.tick(30_000);
  peers.at(-1).ice("connected");
  mock.timers.tick(60_000);
  assert.equal(state().phase, "connected");

  peers.at(-1).ice("disconnected");
  mock.timers.tick(44_999);
  assert.equal(state().phase, "connected");
  mock.timers.tick(1);
  assert.equal(state().phase, "idle");
});

test("hanging up while reconnecting cancels the limit for the next call", async () => {
  await connectOutgoing(await dial());
  peers.at(-1).ice("disconnected");
  mock.timers.tick(30_000);
  state().endCall();
  assert.equal(socket.last("call:end").payload.reason, undefined);
  assert.equal(shownErrors.length, 0);

  const nextCall = await dial();
  await connectOutgoing(nextCall);
  assert.equal(state().reconnecting, false);
  mock.timers.tick(15_000);
  assert.equal(state().callId, nextCall);
  assert.equal(state().phase, "connected");

  peers.at(-1).ice("disconnected");
  mock.timers.tick(44_999);
  assert.equal(state().phase, "connected", "the next call gets its own full limit");
});

test("the other person is told why when a connected call is lost", async () => {
  for (const reason of ["connection_lost", "disconnected"]) {
    shownErrors.length = 0;
    const callId = await dial();
    await connectOutgoing(callId);
    peers.at(-1).ice("disconnected");
    socket.receive("call:ended", { callId, reason, status: "completed", durationSeconds: 5 });
    mock.timers.tick(45_000);
    assert.equal(state().phase, "idle");
    assert.equal(shownErrors.filter((message) => /connection was lost/.test(message)).length, 1, reason);
    assert.equal(socket.count("call:end"), 0);
  }
});

test("a call that cannot connect ends with a reason instead of a black screen", async () => {
  const callId = await dial();
  await socket.receive("call:accepted", { callId, answerer: bob });
  peers.at(-1).fail();
  assert.equal(state().phase, "idle");
  assert.equal(state().lastCallSummary.status, "failed");
  assert.deepEqual(socket.last("call:end").payload, { callId, reason: "connection_failed" });
});

test("a connected call restarts ICE from the caller only", async () => {
  const callId = await dial();
  await connectOutgoing(callId);
  peers.at(-1).fail();
  await flush();
  assert.equal(state().phase, "connected");
  assert.deepEqual(peers.at(-1).offerOptions, { iceRestart: true });
  assert.equal(socket.count("call:offer"), 2);
  state().endCall();

  await acceptIncoming("incoming-restart");
  await socket.receive("call:offer", { callId: "incoming-restart", sdp: "offer-sdp" });
  peers.at(-1).ice("connected");
  peers.at(-1).fail();
  await flush();
  assert.equal(socket.count("call:offer"), 2);
  await socket.receive("call:offer", { callId: "incoming-restart", sdp: "restart-sdp" });
  assert.equal(state().phase, "connected", "renegotiation must not show Connecting again");
  assert.equal(socket.count("call:answer"), 2);
});

test("a reconnected socket resumes its call, or closes it if the server already ended it", async () => {
  const callId = await dial();
  await connectOutgoing(callId);
  socket.receive("connect");
  socket.last("call:resume").callback({ callId });
  assert.equal(state().phase, "connected");
  socket.receive("connect");
  socket.last("call:resume").callback({ error: "INVALID_CALL" });
  assert.equal(state().phase, "idle");
  assert.equal(state().lastCallSummary.status, "completed");
});

test("hanging up before the server replies cancels the call instead of reopening it", async () => {
  await state().startCall(bob);
  const reply = socket.last("call:initiate").callback;
  state().endCall();
  reply({ callId: "too-late" });
  assert.equal(state().phase, "idle");
  assert.deepEqual(socket.last("call:cancel").payload, { callId: "too-late" });
});

test("a manual hang-up still ends a connected call", async () => {
  const callId = await dial();
  await connectOutgoing(callId);
  mock.timers.tick(60_000);
  state().endCall();
  assert.equal(state().phase, "idle");
  assert.equal(socket.last("call:end").payload.callId, callId);
  assert.equal(state().lastCallSummary.status, "completed");
});

test("both roles use the TURN config and buffer early ICE candidates", async () => {
  const callId = await dial();
  await socket.receive("call:accepted", { callId, answerer: bob });
  const callerPeer = peers.at(-1);
  assert.deepEqual(callerPeer.config.iceServers, [relay]);
  callerPeer.onicecandidate({ candidate: "from-caller" });
  assert.deepEqual(socket.last("call:ice-candidate").payload, { callId, candidate: "from-caller" });
  await socket.receive("call:ice-candidate", { callId, candidate: "early" });
  await socket.receive("call:answer", { callId, sdp: "answer-sdp" });
  await socket.receive("call:ice-candidate", { callId, candidate: "late" });
  assert.deepEqual(callerPeer.added, ["early", "late"]);
  state().endCall();

  await acceptIncoming("incoming-ice");
  await socket.receive("call:ice-candidate", { callId: "incoming-ice", candidate: "early" });
  await socket.receive("call:offer", { callId: "incoming-ice", sdp: "offer-sdp" });
  const receiverPeer = peers.at(-1);
  assert.notEqual(receiverPeer, callerPeer);
  assert.deepEqual(receiverPeer.config.iceServers, [relay]);
  assert.deepEqual(receiverPeer.added, ["early"]);
  receiverPeer.onicecandidate({ candidate: "from-receiver" });
  assert.deepEqual(socket.last("call:ice-candidate").payload, { callId: "incoming-ice", candidate: "from-receiver" });
});
