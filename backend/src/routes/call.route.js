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

router.get("/ice", protectRoute, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const apiKey = process.env.METERED_TURN_API_KEY?.trim();
  if (apiKey) {
    // Only the credential's API key belongs here, not the account secret.
    const url = new URL("https://bubbletalk-shravani.metered.live/api/v1/turn/credentials");
    url.searchParams.set("apiKey", apiKey);
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(6000),
        redirect: "error",
      });
      if (!response.ok) throw new Error("Metered request failed");
      const servers = await response.json();
      if (!Array.isArray(servers)) throw new Error("Invalid ICE response");
      const iceServers = servers.map(({ urls, username, credential }) => ({ urls, username, credential }));
      const hasRelay = iceServers.some(({ urls, username, credential }) =>
        [urls].flat().some((item) => typeof item === "string" && /^turns?:/.test(item)) &&
        typeof username === "string" && username &&
        typeof credential === "string" && credential
      );
      if (!hasRelay) throw new Error("No TURN relay returned");
      return res.json({ iceServers });
    } catch {
      // Never log the URL, API key, or TURN password.
      console.warn("Metered TURN unavailable. Check credential, domain and quota.");
      return res.status(503).json({ message: "TURN relay unavailable" });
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
