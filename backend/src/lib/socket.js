import express from "express";
import http from "http";
import { Server } from "socket.io";
import "dotenv/config";
import { verifySessionToken } from "./auth.session.js";
import { registerCallSignaling } from "./callSignaling.js";

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => callback(null, allowedSocketOrigins.has(normalizeOrigin(origin))),
    methods: ["GET", "POST"],
    credentials: true,
  },
  transports: ["websocket", "polling"],
});

export const allowedHttpOrigins = (process.env.CLIENT_URLS || process.env.CLIENT_URL || "")
  .split(",")
  .map(normalizeOrigin)
  .filter(Boolean);

allowedHttpOrigins.push(
  "http://localhost:5173",
  "https://bubble-talk-chat-app-pjda.vercel.app",
  "https://bubbletalk-chat-app.vercel.app",
);

export const allowedSocketOrigins = new Set(allowedHttpOrigins);

function normalizeOrigin(origin) {
  if (!origin) return "";
  try {
    return new URL(origin).origin;
  } catch {
    return origin.replace(/\/+$/, "");
  }
}

function getCookieToken(cookieHeader) {
  if (!cookieHeader) return null;
  const match = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith("jwt="));
  return match ? decodeURIComponent(match.slice(4)) : null;
}

io.use(async (socket, next) => {
  try {
    const authToken = typeof socket.handshake.auth?.token === "string"
      ? socket.handshake.auth.token
      : null;
    const cookieToken = getCookieToken(socket.handshake.headers?.cookie);

    if (authToken && cookieToken && authToken !== cookieToken) {
      return next(new Error("Conflicting socket session"));
    }

    const user = await verifySessionToken(authToken || cookieToken);
    if (!user) return next(new Error("Unauthorized socket"));

    socket.data.user = user;
    socket.data.userId = String(user._id);
    next();
  } catch {
    next(new Error("Unauthorized socket"));
  }
});

const userSocketMap = new Map();

export function getReceiverSocketId(userId) {
  const sockets = userSocketMap.get(String(userId));
  if (sockets && sockets.size > 0) {
    return Array.from(sockets)[0];
  }
  return null;
}

export function getAllReceiverSocketIds(userId) {
  const sockets = userSocketMap.get(String(userId));
  return sockets ? Array.from(sockets) : [];
}

io.on("connection", (socket) => {
  const userId = socket.data.userId;
  socket.emit("socketIdentity", { userId });
  const sockets = userSocketMap.get(userId) || new Set();
  sockets.add(socket.id);
  userSocketMap.set(userId, sockets);

  // Broadcast online user IDs
  const activeOnlineUserIds = Array.from(userSocketMap.keys()).filter(
    (id) => userSocketMap.get(id).size > 0,
  );
  io.emit("getOnlineUsers", activeOnlineUserIds);

  socket.on("typing", ({ receiverId }) => {
    const socketIds = getAllReceiverSocketIds(receiverId);
    socketIds.forEach((sockId) => {
      io.to(sockId).emit("userTyping", { senderId: userId });
    });
  });

  socket.on("stopTyping", ({ receiverId }) => {
    const socketIds = getAllReceiverSocketIds(receiverId);
    socketIds.forEach((sockId) => {
      io.to(sockId).emit("userStopTyping", { senderId: userId });
    });
  });

  socket.on("disconnect", () => {
    const currentSockets = userSocketMap.get(userId);
    if (currentSockets) {
      currentSockets.delete(socket.id);
      if (currentSockets.size === 0) userSocketMap.delete(userId);
    }
    const currentOnlineUserIds = Array.from(userSocketMap.keys()).filter(
      (id) => userSocketMap.get(id).size > 0,
    );
    io.emit("getOnlineUsers", currentOnlineUserIds);
  });

  registerCallSignaling(io, socket);
});

export { io, app, server };