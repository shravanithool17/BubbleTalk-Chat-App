import express from "express";
import dotenv from "dotenv";
import connectDB from "./lib/db.js";
import authRoutes from "./routes/auth.route.js";
import messageRoutes from "./routes/message.route.js";
import groupRoutes from "./routes/group.route.js";
import cookieParser from "cookie-parser";
import cors from "cors";
import { app, server, allowedHttpOrigins } from "./lib/socket.js";
import callRoutes from "./routes/call.route.js";
import { recoverInterruptedCalls } from "./controllers/call.controller.js";

dotenv.config();

// Allowed frontend origins (no trailing slashes).
// Set CLIENT_URL on Render, e.g. https://bubble-talk-chat-app-pjda.vercel.app
// Middleware
app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedHttpOrigins.includes(new URL(origin).origin)) {
        callback(null, true);
      } else {
        callback(new Error("Origin not allowed"));
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/groups", groupRoutes);
app.use("/api/calls", callRoutes);

// Health-check route
app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "BubbleTalk backend is running!",
  });
});

// Recover persisted call state before accepting new sockets.
const PORT = process.env.PORT || 5001;

const startServer = async () => {
  try {
    await connectDB();
    if (process.env.NODE_ENV === "production") {
      await recoverInterruptedCalls();
    }
    console.log("MongoDB connected successfully!");
  } catch (error) {
    console.error("Backend database startup failed:", error);
  }

  server.listen(PORT, () => {
    console.log(`BubbleTalk server is running on port ${PORT}`);
  });
};

startServer();