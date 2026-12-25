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

router.get("/ice", protectRoute, (req, res) => {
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

  res.set("Cache-Control", "no-store");
  res.json({ iceServers, ttl: 600 });
});

export default router;
