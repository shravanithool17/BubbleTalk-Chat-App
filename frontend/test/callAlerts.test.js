import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// Runs the real call alerts. Only the browser and network edges are faked.
let vite, useCallStore, useChatStore, useAuthStore, startCallAlerts, stopAlerts;
let ringing, notifications, audioContext, page;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alice = { _id: "alice", fullName: "Alice", profilePic: "" };
const bob = { _id: "bob", fullName: "Bob", profilePic: "" };
const openNotifications = () => notifications.filter((notification) => notification.open);
const receiveCall = (callId = "call-1") =>
  useCallStore.setState({ phase: "ringing", isIncoming: true, callId, peerUser: alice });
const setVisible = (visible) => {
  page.visibilityState = visible ? "visible" : "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
};

class FakeAudioContext extends EventTarget {
  state = "running";
  sampleRate = 100;
  blocked = false;
  constructor() { super(); audioContext = this; }
  async resume() {
    if (this.blocked || this.state === "running") return;
    this.state = "running";
    this.dispatchEvent(new Event("statechange"));
  }
  createBuffer(_, length) { return { getChannelData: () => new Float32Array(length) }; }
  createBufferSource() {
    return { connect() {}, disconnect() {}, start() { assert.ok(this.loop); ringing += 1; }, stop() { ringing -= 1; } };
  }
}

class FakeNotification {
  static permission = "granted";
  static requests = 0;
  static async requestPermission() { FakeNotification.requests += 1; }
  constructor(title, options) { Object.assign(this, { title, options, open: true }); notifications.push(this); }
  close() { this.open = false; }
}

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  ({ useCallStore } = await vite.ssrLoadModule("/src/store/useCallStore.js"));
  ({ useChatStore } = await vite.ssrLoadModule("/src/store/useChatStore.js"));
  ({ useAuthStore } = await vite.ssrLoadModule("/src/store/useAuthStore.js"));
  ({ startCallAlerts } = await vite.ssrLoadModule("/src/lib/callAlerts.js"));
  // Added after loading, because the toast library touches the DOM on import when it finds one.
  page = new EventTarget();
  globalThis.window = Object.assign(new EventTarget(), { focus() { this.focused = true; } });
  globalThis.document = page;
  globalThis.AudioContext = FakeAudioContext;
  globalThis.Notification = FakeNotification;
  window.Notification = FakeNotification;
});

after(() => vite?.close());

beforeEach(() => {
  ringing = 0;
  notifications = [];
  FakeNotification.permission = "granted";
  page.visibilityState = "visible";
  stopAlerts = startCallAlerts();
});

afterEach(() => {
  useCallStore.setState({ phase: "idle", isIncoming: false, callId: null, peerUser: null });
  stopAlerts();
});

test("only an incoming call rings, and every way it can stop silences it", async () => {
  useCallStore.setState({ phase: "ringing", isIncoming: false, callId: "out", peerUser: bob });
  await wait(20);
  assert.equal(ringing, 0);
  for (const phase of ["idle", "requesting_media", "connecting"]) {
    useCallStore.setState({ phase: "idle" });
    receiveCall(`call-${phase}`);
    await wait(20);
    assert.equal(ringing, 1, phase);
    useCallStore.setState({ phase });
    assert.equal(ringing, 0, phase);
  }
});

test("a background call shows one notification; clicking it does not answer", async () => {
  setVisible(false);
  receiveCall();
  await wait(320);
  assert.equal(openNotifications().length, 1);
  assert.equal(notifications[0].title, "Alice");
  notifications[0].onclick();
  assert.equal(window.focused, true);
  assert.equal(openNotifications().length, 0);
  assert.equal(useCallStore.getState().phase, "ringing");
});

test("no notification while the call is on screen, or once it has ended", async () => {
  receiveCall();
  await wait(320);
  assert.equal(notifications.length, 0);
  setVisible(false);
  await wait(320);
  assert.equal(openNotifications().length, 1);
  useCallStore.setState({ phase: "idle" });
  assert.equal(openNotifications().length, 0);

  receiveCall("call-2");
  useCallStore.setState({ phase: "idle" });
  await wait(320);
  assert.equal(notifications.length, 1);
});

test("denied permission and blocked audio leave the call usable, and a tap starts the ringtone", async () => {
  FakeNotification.permission = "denied";
  audioContext.state = "suspended";
  audioContext.blocked = true;
  setVisible(false);
  receiveCall();
  await wait(320);
  assert.equal(notifications.length, 0);
  assert.equal(ringing, 0);
  assert.equal(useCallStore.getState().ringtoneBlocked, true);
  audioContext.blocked = false;
  window.dispatchEvent(new Event("pointerdown"));
  await wait(20);
  assert.equal(ringing, 1);
  assert.equal(useCallStore.getState().ringtoneBlocked, false);
});

test("starting BubbleTalk never asks for notification permission by itself", () => {
  FakeNotification.permission = "default";
  useAuthStore.setState({ socket: { on() {}, off() {} } });
  useChatStore.getState().subscribeToMessages();
  assert.equal(FakeNotification.requests, 0);
});
