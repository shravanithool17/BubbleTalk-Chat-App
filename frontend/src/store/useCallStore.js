import { create } from "zustand";
import toast from "react-hot-toast";
import { useAuthStore } from "./useAuthStore";
import { WebRtcConnection } from "../lib/webrtc";

let webrtc = null;
let subscribedSocket = null;
let setupTimeout = null;
let ringTimeout = null;
let reconnectTimeout = null;
const RECONNECT_LIMIT_MS = 45_000;

// Renegotiates a connected call's network path, for example after switching networks.
// Only the caller offers, so both sides cannot restart at the same time.
async function restartIce(socket, get) {
  const { callId, phase, isIncoming } = get();
  if (phase !== "connected" || isIncoming || !socket.connected || !webrtc?.hasLostConnection()) return;
  try {
    const sdp = await webrtc.createOffer({ iceRestart: true });
    if (get().callId === callId) socket.emit("call:offer", { callId, sdp });
  } catch (error) {
    console.error("Unable to restart the call connection:", error);
  }
}

function showConnectionFailure(hasRelay) {
  toast.error(hasRelay
    ? "Couldn't connect the call. Check both internet connections and try again."
    : "Couldn't connect the call: the relay server is unavailable, so calls between different networks may not work. Please try again later.",
  { duration: 8000 });
}

const showConnectionLost = () => toast.error(
  "The call ended because the connection was lost. Check your internet and try again.",
  { duration: 8000 },
);

// Starts one limit per interruption, so repeated failures while reconnecting do not extend it.
function startReconnecting(set, get) {
  if (get().reconnecting) return;
  set({ reconnecting: true });
  reconnectTimeout = endCallAfter(get, {
    callId: get().callId, phase: "connected", reason: "connection_lost", delay: RECONNECT_LIMIT_MS,
  });
}

function createPeerConnection(socket, set, get) {
  return new WebRtcConnection(
    (remoteStream) => set({ remoteStream }),
    (state) => {
      if (state === "connected" || state === "completed") {
        const callId = get().callId;
        clearTimeout(reconnectTimeout);
        set({
          phase: "connected",
          connectedAt: get().connectedAt || new Date().toISOString(),
          error: null,
          reconnecting: false,
        });
        if (callId) socket.emit("call:connected", { callId });
      }
      if (state === "failed" || state === "disconnected") {
        if (get().phase === "connected") startReconnecting(set, get);
        else set({ error: "Network connection interrupted" });
      }
      if (state === "failed") {
        if (get().phase === "connected") void restartIce(socket, get);
        else get().endCall("connection_failed");
      }
    },
  );
}

function createCallSummary(state, reason, result = {}) {
  const durationSeconds = result.durationSeconds ??
    (state.connectedAt
      ? Math.max(0, Math.floor((Date.now() - new Date(state.connectedAt).getTime()) / 1000))
      : 0);

  return {
    callId: state.callId,
    peerUser: state.peerUser,
    direction: state.isIncoming ? "incoming" : "outgoing",
    status: result.status || (
      state.connectedAt ? "completed" :
        reason === "rejected" ? "rejected" :
          reason === "cancelled" ? "cancelled" :
            reason === "no_answer" || reason === "offline" ? "missed" : "failed"
    ),
    durationSeconds,
    endedAt: result.endedAt || new Date().toISOString(),
    historySaved: result.historySaved ?? null,
  };
}

const clearTimers = () => {
  clearTimeout(setupTimeout);
  clearTimeout(ringTimeout);
  clearTimeout(reconnectTimeout);
};

// A deadline may only end the call it was set for, and only while that call is still in the phase it limits.
const endCallAfter = (get, { callId, phase, reason, delay }) => setTimeout(() => {
  const current = get();
  if (current.callId === callId && current.phase === phase) current.endCall(reason);
}, delay);

export const useCallStore = create((set, get) => ({
  phase: "idle",
  callId: null,
  peerUser: null,
  localStream: null,
  remoteStream: null,
  muted: false,
  cameraEnabled: true,
  minimized: false,
  error: null,
  reconnecting: false,
  ringtoneBlocked: false,
  isIncoming: false,
  connectedAt: null,
  lastCallSummary: null,

  subscribe: () => {
    const socket = useAuthStore.getState().socket;
    if (!socket || socket === subscribedSocket) return;
    if (subscribedSocket) get().unsubscribe();

    subscribedSocket = socket;

    const incoming = (payload) => {
      if (get().phase !== "idle") return;
      set({
        phase: "ringing",
        callId: payload.callId,
        peerUser: payload.caller,
        localStream: null,
        remoteStream: null,
        error: null,
        isIncoming: true,
        connectedAt: null,
        lastCallSummary: null,
      });
    };
    const accepted = async (payload) => {
      if (get().callId !== payload.callId) return;
      set({ phase: "connecting", peerUser: payload.answerer, error: null });
      setupTimeout = endCallAfter(get, {
        callId: payload.callId, phase: "connecting", reason: "setup_timeout", delay: 45_000,
      });
      try {
        if (!webrtc) webrtc = createPeerConnection(socket, set, get);
        await webrtc.startLocalStream();
        set({ localStream: webrtc.localStream });
        await webrtc.createPeer();
        // The call can end while media or ICE servers are loading.
        if (get().callId !== payload.callId) return;
        webrtc.setIceCandidateHandler((candidate) => {
          socket.emit("call:ice-candidate", { callId: payload.callId, candidate });
        });
        const sdp = await webrtc.createOffer();
        socket.emit("call:offer", { callId: payload.callId, sdp });
      } catch (error) {
        if (get().callId !== payload.callId) return;
        get().endCall("permission_error");
        set({ error: error?.name === "NotAllowedError" ? "Camera or microphone permission was denied" : "Could not start camera or microphone" });
      }
    };
    const offer = async ({ callId, sdp }) => {
      if (get().callId !== callId) return;
      try {
        if (!webrtc) webrtc = createPeerConnection(socket, set, get);
        webrtc.setIceCandidateHandler((candidate) => {
          socket.emit("call:ice-candidate", { callId, candidate });
        });
        const answer = await webrtc.acceptOffer(sdp);
        if (get().callId !== callId) return;
        socket.emit("call:answer", { callId, sdp: answer });
        if (get().phase !== "connected") set({ phase: "connecting" });
      } catch {
        if (get().callId === callId && get().phase !== "connected") get().endCall("setup_error");
      }
    };
    const answer = async ({ callId, sdp }) => {
      if (get().callId !== callId) return;
      await webrtc?.setAnswer(sdp);
    };
    const candidate = async ({ callId, candidate }) => {
      if (get().callId !== callId) return;
      await webrtc?.addIceCandidate(candidate);
    };
    const connected = ({ callId, connectedAt }) => {
      if (get().callId !== callId) return;
      set({ phase: "connected", connectedAt });
    };
    const ended = ({ callId, reason, status, durationSeconds, endedAt, historySaved }) => {
      if (callId !== get().callId) return;
      const current = get();
      if (reason === "connection_failed") showConnectionFailure(webrtc?.hasRelay);
      // The server reports "disconnected" when the other person's connection never came back.
      const connectionLost = reason === "connection_lost" || reason === "disconnected";
      if (connectionLost && current.phase === "connected") showConnectionLost();
      get().cleanup(reason);
      if (reason !== "accepted_elsewhere") {
        set({
          lastCallSummary: createCallSummary(current, reason, {
            status,
            durationSeconds,
            endedAt,
            historySaved,
          }),
        });
      }
    };

    // After a reconnect the server only knows the old socket, and may have ended the call meanwhile.
    const reconnected = () => {
      const { callId } = get();
      if (!callId) return;
      socket.emit("call:resume", { callId }, (response) => {
        if (response?.callId || get().callId !== callId) return;
        const current = get();
        get().cleanup("ended");
        set({ lastCallSummary: createCallSummary(current, "ended") });
      });
    };
    // Without a connection we cannot know the caller is still there. The server rings again on reconnect if so.
    const dropped = () => {
      if (get().phase === "ringing" && get().isIncoming) get().cleanup("ended");
    };
    const resumed = ({ callId }) => {
      if (get().callId === callId) void restartIce(socket, get);
    };

    socket.on("connect", reconnected);
    socket.on("disconnect", dropped);
    socket.on("call:resumed", resumed);
    socket.on("call:incoming", incoming);
    socket.on("call:accepted", accepted);
    socket.on("call:offer", offer);
    socket.on("call:answer", answer);
    socket.on("call:ice-candidate", candidate);
    socket.on("call:connected", connected);
    socket.on("call:ended", ended);

    subscribedSocket._callHandlers = { incoming, accepted, offer, answer, candidate, connected, ended, reconnected, dropped, resumed };
  },

  unsubscribe: () => {
    const socket = subscribedSocket;
    if (!socket) return;
    const handlers = socket._callHandlers || {};
    socket.off("connect", handlers.reconnected);
    socket.off("disconnect", handlers.dropped);
    socket.off("call:resumed", handlers.resumed);
    socket.off("call:incoming", handlers.incoming);
    socket.off("call:accepted", handlers.accepted);
    socket.off("call:offer", handlers.offer);
    socket.off("call:answer", handlers.answer);
    socket.off("call:ice-candidate", handlers.candidate);
    socket.off("call:connected", handlers.connected);
    socket.off("call:ended", handlers.ended);
    subscribedSocket = null;
  },

  startCall: async (recipient) => {
    const socket = useAuthStore.getState().socket;
    if (!socket?.connected || get().phase !== "idle") return;
    set({
      phase: "requesting_media",
      peerUser: recipient,
      error: null,
      remoteStream: null,
      minimized: false,
      isIncoming: false,
      connectedAt: null,
      lastCallSummary: null,
    });

    if (!webrtc) webrtc = createPeerConnection(socket, set, get);
    const connection = webrtc;
    try {
      await connection.startLocalStream();
      set({ localStream: connection.localStream });

      socket.emit("call:initiate", { recipientId: recipient._id, requestId: crypto.randomUUID() }, (response) => {
        if (webrtc !== connection) {
          // Hung up before the server replied.
          if (response?.callId && !response.error) socket.emit("call:cancel", { callId: response.callId });
          return;
        }
        if (response?.callId) {
          set({ phase: "ringing", callId: response.callId });
          ringTimeout = endCallAfter(get, {
            callId: response.callId, phase: "ringing", reason: "no_answer", delay: 30_000,
          });
        } else {
          get().cleanup(response?.error === "BUSY" ? "busy" : "failed");
          if (response?.error === "OFFLINE") {
            set({
              lastCallSummary: createCallSummary(
                { callId: response.callId, peerUser: recipient, isIncoming: false, connectedAt: null },
                "offline",
                response,
              ),
            });
          } else {
            const message = response?.error === "BUSY"
              ? "User is already on another call"
              : response?.error === "CALL_HISTORY_UNAVAILABLE"
                ? "Call history is unavailable. Please try again later."
                : "Could not start the call";
            set({ error: message });
            toast.error(message);
          }
        }
      });
    } catch (error) {
      if (webrtc !== connection) return;
      get().cleanup("permission_error");
      const message = error?.name === "NotAllowedError"
        ? "Camera or microphone permission was denied"
        : "Could not start camera or microphone";
      set({ error: message });
      toast.error(message);
    }
  },

  acceptCall: async () => {
    const socket = useAuthStore.getState().socket;
    const { callId } = get();
    if (!socket?.connected || !callId) return;

    set({ phase: "requesting_media", error: null });
    if (!webrtc) webrtc = createPeerConnection(socket, set, get);
    const connection = webrtc;
    try {
      await connection.startLocalStream();
      set({ localStream: connection.localStream });
      socket.emit("call:accept", { callId }, (response) => {
        const isCurrentCall = get().callId === callId;
        if (response?.callId) {
          if (isCurrentCall) set({ phase: "connecting" });
        } else {
          if (isCurrentCall) get().cleanup("failed");
          toast.error(response?.error === "CALL_HISTORY_UNAVAILABLE"
            ? "Call history is unavailable. Please try again later."
            : "Unable to accept this call");
        }
      });
    } catch {
      if (webrtc !== connection) return;
      socket.emit("call:reject", { callId });
      get().cleanup("permission_error");
      set({ error: "Camera or microphone permission was denied" });
      toast.error("Camera or microphone permission was denied");
    }
  },

  rejectCall: () => {
    const socket = useAuthStore.getState().socket;
    const current = get();
    const { callId } = current;
    const summary = createCallSummary(current, "rejected");
    if (socket && callId) {
      socket.emit("call:reject", { callId }, (result) => {
        if (result?.status) set({ lastCallSummary: { ...summary, ...result } });
      });
    }
    get().cleanup("rejected");
    if (callId) set({ lastCallSummary: summary });
  },

  endCall: (reason = "ended") => {
    const socket = useAuthStore.getState().socket;
    const current = get();
    const { callId } = current;
    const summary = createCallSummary(current, reason);
    const connectionFailed = reason === "connection_failed" || reason === "setup_timeout";
    if (connectionFailed) showConnectionFailure(webrtc?.hasRelay);
    if (reason === "connection_lost") showConnectionLost();
    const reportedReason = connectionFailed ? "connection_failed"
      : reason === "connection_lost" ? reason : undefined;
    if (socket && callId) {
      socket.emit("call:end", reportedReason ? { callId, reason: reportedReason } : { callId }, (result) => {
        if (result?.status) set({ lastCallSummary: { ...summary, ...result } });
      });
    }
    get().cleanup(reason);
    if (callId) set({ lastCallSummary: summary });
  },

  cancelCall: () => {
    const socket = useAuthStore.getState().socket;
    const current = get();
    const { callId } = current;
    const summary = createCallSummary(current, "cancelled");
    if (socket && callId) {
      socket.emit("call:cancel", { callId }, (result) => {
        if (result?.status) set({ lastCallSummary: { ...summary, ...result } });
      });
    }
    get().cleanup("cancelled");
    if (callId) set({ lastCallSummary: summary });
  },

  toggleMute: () => {
    const muted = !get().muted;
    webrtc?.setMuted(muted);
    set({ muted });
  },

  toggleCamera: () => {
    const cameraEnabled = !get().cameraEnabled;
    webrtc?.setCameraEnabled(cameraEnabled);
    set({ cameraEnabled });
  },

  setMinimized: (minimized) => set({ minimized }),
  dismissCallSummary: () => set({ lastCallSummary: null }),

  cleanup: (reason) => {
    clearTimers();
    webrtc?.close();
    webrtc = null;
    set({
      phase: "idle",
      callId: null,
      peerUser: null,
      localStream: null,
      remoteStream: null,
      muted: false,
      cameraEnabled: true,
      minimized: false,
      error: reason && reason !== "ended" && reason !== "rejected" && reason !== "cancelled" ? get().error : null,
      isIncoming: false,
      connectedAt: null,
      reconnecting: false,
    });
  },
}));
