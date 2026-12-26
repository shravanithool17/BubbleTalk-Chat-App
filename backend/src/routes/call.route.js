import express from "express";
import crypto from "crypto";
import { protectRoute } from "../middleware/auth.middleware.js";
import {
  clearCallHistory,
  deleteCallHistoryEntry,
  getCallHistory,
} from "../controllers/call.controller.js";

const router = express.Router();

router.get("/", protectRoute, getCallHistory);
router.delete("/", protectRoute, clearCallHistory);
router.delete("/:id", protectRoute, deleteCallHistoryEntry);

const pickIceFields = ({ urls, username, credential }) => ({ urls, username, credential });

const isTurnRelay = ({ urls, username, credential }) =>
  [urls].flat().some((item) => typeof item === "string" && /^turns?:/.test(item)) &&
  typeof username === "string" && username &&
  typeof credential === "string" && credential;

async function sendCloudflareIceServers(res, keyId, apiToken) {
  let reason = "Cloudflare TURN needs both TURN_KEY_ID and TURN_KEY_API_TOKEN";
  try {
    if (!keyId || !apiToken) throw new Error(reason);
    reason = "Cloudflare could not be reached";
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        // Longer than any call, because a relayed call drops when its credentials expire.
        body: JSON.stringify({ ttl: 86400 }),
        signal: AbortSignal.timeout(6000),
        redirect: "error",
      },
    );
    reason = `Cloudflare returned HTTP ${response.status}`;
    if (!response.ok) throw new Error(reason);
    reason = "Cloudflare returned an invalid response";
    const iceServers = (await response.json()).iceServers.map(pickIceFields);
    reason = "Cloudflare returned no TURN relay";
    if (!iceServers.some(isTurnRelay)) throw new Error(reason);
    return res.json({ iceServers });
  } catch {
    // Never log the caught error, key ID, API token, or TURN password.
    console.warn(`Cloudflare TURN unavailable: ${reason}.`);
    return res.status(503).json({ message: "TURN relay unavailable", reason });
  }
}

router.get("/ice", protectRoute, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const turnKeyId = process.env.TURN_KEY_ID?.trim();
  const turnKeyApiToken = process.env.TURN_KEY_API_TOKEN?.trim();
  // A partial or failing Cloudflare setup is an error, never a silent switch to Metered.
  if (turnKeyId || turnKeyApiToken) return sendCloudflareIceServers(res, turnKeyId, turnKeyApiToken);

  const apiKey = process.env.METERED_TURN_API_KEY?.trim();
  if (apiKey) {
    // Only the credential's API key belongs here, not the account secret.
    const url = new URL("https://bubbletalk-shravani.metered.live/api/v1/turn/credentials");
    url.searchParams.set("apiKey", apiKey);
    let reason = "Metered could not be reached";
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(6000),
        redirect: "error",
      });
      reason = `Metered returned HTTP ${response.status}`;
      if (!response.ok) throw new Error(reason);
      const servers = await response.json();
      if (!Array.isArray(servers)) throw new Error("Invalid ICE response");
      const iceServers = servers.map(pickIceFields);
      const hasRelay = iceServers.some(isTurnRelay);
      reason = "Metered returned no TURN relay";
      if (!hasRelay) throw new Error("No TURN relay returned");
      return res.json({ iceServers });
    } catch {
      // Never log the URL, API key, or TURN password.
      console.warn(`Metered TURN unavailable: ${reason}. Check credential, domain and quota.`);
      return res.status(503).json({ message: "TURN relay unavailable", reason });
    }
  }

  const iceServers = [
    { urls: process.env.STUN_URLS?.split(",").filter(Boolean) || ["stun:stun.l.google.com:19302"] },
  ];

  if (process.env.TURN_URLS && process.env.TURN_SECRET) {
    const ttl = 600;
    const expires = Math.floor(Date.now() / 1000) + ttl;
    const username = `${expires}:${req.user._id}`;
    const credential = crypto
      .createHmac("sha1", process.env.TURN_SECRET)
      .update(username)
      .digest("base64");

    iceServers.push({
      urls: process.env.TURN_URLS.split(",").map((url) => url.trim()).filter(Boolean),
      username,
      credential,
    });
  }

  res.json({ iceServers, ttl: 600 });
});

export default router;
