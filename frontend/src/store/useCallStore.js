import { create } from "zustand";
import toast from "react-hot-toast";
import { useAuthStore } from "./useAuthStore";
import { WebRtcConnection } from "../lib/webrtc";

let webrtc = null;
let subscribedSocket = null;
let setupTimeout = null;
let ringTimeout = null;

function createPeerConnection(socket, set, get) {
  return new WebRtcConnection(
    (remoteStream) => set({ remoteStream }),
    (state) => {
      if (state === "connected" || state === "completed") {
        const callId = get().callId;
        set({ phase: "connected", connectedAt: new Date().toISOString() });
        if (callId) socket.emit("call:connected", { callId });
      }
      if (state === "failed" || state === "disconnected") {
        set({ error: "Network connection interrupted" });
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
};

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
      try {
        if (!webrtc) webrtc = createPeerConnection(socket, set, get);
        await webrtc.startLocalStream();
        set({ localStream: webrtc.localStream });
        await webrtc.createPeer();
        webrtc.setIceCandidateHandler((candidate) => {
          socket.emit("call:ice-candidate", { callId: payload.callId, candidate });
        });
        const sdp = await webrtc.createOffer();
        socket.emit("call:offer", { callId: payload.callId, sdp });
        setupTimeout = setTimeout(() => get().endCall("setup_timeout"), 45_000);
      } catch (error) {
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
        socket.emit("call:answer", { callId, sdp: answer });
        set({ phase: "connecting" });
      } catch {
        get().endCall("setup_error");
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

    socket.on("call:incoming", incoming);
    socket.on("call:accepted", accepted);
    socket.on("call:offer", offer);
    socket.on("call:answer", answer);
    socket.on("call:ice-candidate", candidate);
    socket.on("call:connected", connected);
    socket.on("call:ended", ended);

    subscribedSocket._callHandlers = { incoming, accepted, offer, answer, candidate, connected, ended };
  },

  unsubscribe: () => {
    const socket = subscribedSocket;
    if (!socket) return;
    const handlers = socket._callHandlers || {};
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

    try {
      if (!webrtc) webrtc = createPeerConnection(socket, set, get);
      await webrtc.startLocalStream();
      set({ localStream: webrtc.localStream });

      socket.emit("call:initiate", { recipientId: recipient._id, requestId: crypto.randomUUID() }, (response) => {
        if (response?.callId) {
          set({ phase: "ringing", callId: response.callId });
          ringTimeout = setTimeout(() => get().endCall("no_answer"), 30_000);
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
    try {
      if (!webrtc) webrtc = createPeerConnection(socket, set, get);
      await webrtc.startLocalStream();
      set({ localStream: webrtc.localStream });
      socket.emit("call:accept", { callId }, (response) => {
        if (response?.callId) set({ phase: "connecting" });
        else {
          get().cleanup("failed");
          toast.error(response?.error === "CALL_HISTORY_UNAVAILABLE"
            ? "Call history is unavailable. Please try again later."
            : "Unable to accept this call");
        }
      });
    } catch {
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
    if (socket && callId) {
      socket.emit("call:end", { callId }, (result) => {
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
    });
  },
}));
