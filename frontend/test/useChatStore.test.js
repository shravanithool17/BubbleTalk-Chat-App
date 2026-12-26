import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// Runs the real chat store. Only the browser and network edges are faked.
let vite, useChatStore, useAuthStore, axiosInstance, socket;

const alice = { _id: "alice", fullName: "Alice", profilePic: "" };
const bob = { _id: "bob", fullName: "Bob", profilePic: "" };

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  ({ useChatStore } = await vite.ssrLoadModule("/src/store/useChatStore.js"));
  ({ useAuthStore } = await vite.ssrLoadModule("/src/store/useAuthStore.js"));
  ({ axiosInstance } = await vite.ssrLoadModule("/src/lib/axios.js"));
  globalThis.window = {};
});

after(() => vite?.close());

beforeEach(() => {
  const handlers = new Map();
  socket = {
    on: (event, handler) => handlers.set(event, handler),
    off: (event) => handlers.delete(event),
    receive: (event, payload) => handlers.get(event)?.(payload),
  };
  useAuthStore.setState({ socket });
  useChatStore.setState({ messages: [], users: [], selectedUser: null, selectedGroup: null, unreadCounts: {}, searchResults: [] });
});

test("a first message from someone new adds them to the sidebar", async () => {
  axiosInstance.get = async () => ({ data: [alice] });
  useChatStore.getState().subscribeToMessages();
  await socket.receive("newMessage", { _id: "m1", senderId: "alice", receiverId: "me", text: "hello" });
  assert.deepEqual(useChatStore.getState().users, [alice]);
  assert.equal(useChatStore.getState().unreadCounts.alice, 1);
});

test("a message is shown once, and only in the chat it belongs to", async () => {
  const message = { _id: "m1", senderId: "me", receiverId: "alice", text: "hello" };
  let respond;
  axiosInstance.post = () => new Promise((resolve) => { respond = () => resolve({ data: message }); });
  useChatStore.getState().setSelectedUser(alice);
  let sending = useChatStore.getState().sendMessage({ text: "hello" });
  useChatStore.setState({ messages: [message] });
  respond();
  await sending;
  assert.equal(useChatStore.getState().messages.length, 1);

  sending = useChatStore.getState().sendMessage({ text: "hello" });
  useChatStore.getState().setSelectedUser(bob);
  useChatStore.setState({ messages: [] });
  respond();
  await sending;
  assert.deepEqual(useChatStore.getState().messages, []);
});

test("a slow earlier search does not replace newer results", async () => {
  const pending = {};
  axiosInstance.get = (url) => new Promise((resolve) => { pending[url.split("=")[1]] = (data) => resolve({ data }); });
  const first = useChatStore.getState().searchUsers("a");
  const second = useChatStore.getState().searchUsers("ali");
  pending.ali([alice]);
  await second;
  pending.a([bob]);
  await first;
  assert.deepEqual(useChatStore.getState().searchResults, [alice]);
});
