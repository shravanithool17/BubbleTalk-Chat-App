import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import router from "../src/routes/call.route.js";

// The handler itself, without the authentication middleware in front of it.
const handler = router.stack.find(({ route }) => route?.path === "/ice").route.stack.at(-1).handle;
const API_KEY = "test-api-key";
const KEY_ID = "test-key-id";
const API_TOKEN = "test-api-token";
const cloudflare = { TURN_KEY_ID: KEY_ID, TURN_KEY_API_TOKEN: API_TOKEN };

function setEnv(t, values) {
  for (const name of ["METERED_TURN_API_KEY", "TURN_KEY_ID", "TURN_KEY_API_TOKEN"]) {
    const previous = process.env[name];
    if (values[name] === undefined) delete process.env[name];
    else process.env[name] = values[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

// Metered stays configured in every case, so a silent switch to it would be caught.
async function requestIce(t, fetchResult, env = {}) {
  setEnv(t, { METERED_TURN_API_KEY: API_KEY, ...env });
  t.mock.method(globalThis, "fetch", fetchResult);
  const warn = t.mock.method(console, "warn", () => {});
  const res = {
    statusCode: 200,
    set() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({ user: { _id: "user" } }, res);
  const output = JSON.stringify([res.body, warn.mock.calls.map((call) => call.arguments)]);
  for (const secret of [API_KEY, KEY_ID, API_TOKEN]) {
    assert.equal(output.includes(secret), false, "provider keys must never be returned or logged");
  }
  return res;
}

test("Metered's documented response is passed on with its relay", async (t) => {
  const res = await requestIce(t, async () => Response.json([
    { urls: "stun:relay.test:80" },
    { urls: "turn:relay.test:443?transport=tcp", username: "user", credential: "pass" },
  ]));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.iceServers.length, 2);
});

test("a rejected Metered key is reported with its status", async (t) => {
  const res = await requestIce(t, async () => Response.json({ error: "Invalid API Key" }, { status: 401 }));
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.reason, "Metered returned HTTP 401");
});

test("an unreachable Metered and a missing relay are told apart", async (t) => {
  const unreachable = await requestIce(t, async (url) => { throw new Error(`failed ${url}`); });
  assert.equal(unreachable.body.reason, "Metered could not be reached");
  t.mock.restoreAll();
  const noRelay = await requestIce(t, async () => Response.json([{ urls: "stun:relay.test:80" }]));
  assert.equal(noRelay.body.reason, "Metered returned no TURN relay");
});

const cloudflareServers = [
  { urls: ["stun:stun.cloudflare.test:3478"] },
  {
    urls: ["turn:turn.cloudflare.test:3478?transport=udp", "turns:turn.cloudflare.test:443?transport=tcp"],
    username: "temporary-user",
    credential: "temporary-pass",
  },
];

test("Cloudflare is used instead of Metered when both variables are set", async (t) => {
  const requests = [];
  const res = await requestIce(t, async (url, options) => {
    requests.push({ url: String(url), options });
    return Response.json({ iceServers: cloudflareServers }, { status: 201 });
  }, cloudflare);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)), { iceServers: cloudflareServers });
  assert.equal(requests.length, 1);
  const [{ url, options }] = requests;
  assert.equal(url, `https://rtc.live.cloudflare.com/v1/turn/keys/${KEY_ID}/credentials/generate-ice-servers`);
  assert.equal(options.method, "POST");
  assert.equal(options.headers.Authorization, `Bearer ${API_TOKEN}`);
  assert.equal(options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(options.body), { ttl: 86400 });
});

test("an incomplete Cloudflare setup is an error and contacts no provider", async (t) => {
  for (const partial of [{ TURN_KEY_ID: KEY_ID }, { TURN_KEY_API_TOKEN: API_TOKEN }, { ...cloudflare, TURN_KEY_ID: "  " }]) {
    let requests = 0;
    const res = await requestIce(t, async () => { requests += 1; return Response.json([]); }, partial);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.reason, "Cloudflare TURN needs both TURN_KEY_ID and TURN_KEY_API_TOKEN");
    assert.equal(requests, 0);
    t.mock.restoreAll();
  }
});

test("Cloudflare failures are reported without falling back to Metered", async (t) => {
  const cases = [
    ["Cloudflare returned HTTP 401", async () => Response.json({ error: API_TOKEN }, { status: 401 })],
    ["Cloudflare returned HTTP 500", async () => new Response("error", { status: 500 })],
    ["Cloudflare could not be reached", async (url) => { throw new Error(`failed ${url} ${API_TOKEN}`); }],
    ["Cloudflare returned an invalid response", async () => new Response("not json", { status: 201 })],
    ["Cloudflare returned an invalid response", async () => Response.json({}, { status: 201 })],
    ["Cloudflare returned no TURN relay", async () => Response.json({ iceServers: cloudflareServers.slice(0, 1) }, { status: 201 })],
    ["Cloudflare returned no TURN relay", async () => Response.json({ iceServers: [{ urls: cloudflareServers[1].urls }] }, { status: 201 })],
  ];
  for (const [reason, respond] of cases) {
    const urls = [];
    const res = await requestIce(t, async (url) => { urls.push(String(url)); return respond(url); }, cloudflare);
    assert.equal(res.statusCode, 503, reason);
    assert.deepEqual(res.body, { message: "TURN relay unavailable", reason });
    assert.equal(urls.length, 1);
    assert.match(urls[0], /^https:\/\/rtc\.live\.cloudflare\.com\//);
    t.mock.restoreAll();
  }
});

test("Metered is still used when neither Cloudflare variable is set", async (t) => {
  const urls = [];
  const res = await requestIce(t, async (url) => {
    urls.push(new URL(url).hostname);
    return Response.json([{ urls: "turn:relay.test:443", username: "user", credential: "pass" }]);
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(urls, ["bubbletalk-shravani.metered.live"]);
});

test("ICE servers require a signed-in user and are never cached", async (t) => {
  setEnv(t, cloudflare);
  const server = express().use("/api/calls", router).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const request = globalThis.fetch;
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({ iceServers: cloudflareServers }));
  const url = `http://127.0.0.1:${server.address().port}/api/calls/ice`;
  for (const headers of [{}, { Authorization: "Bearer not-a-session" }]) {
    const response = await request(url, { headers });
    assert.equal(response.status, 401);
    assert.equal((await response.text()).includes("turn:"), false);
  }
  assert.equal(provider.mock.callCount(), 0);

  const headers = {};
  await handler({ user: { _id: "user" } }, { set: (name, value) => { headers[name] = value; }, json() {} });
  assert.equal(headers["Cache-Control"], "private, no-store");
});
