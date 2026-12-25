import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Video, VideoOff, PhoneOff, Minimize2, Maximize2, X } from "lucide-react";
import { Link } from "react-router-dom";
import { useCallStore } from "../../store/useCallStore";

function formatDuration(seconds = 0) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  const parts = [minutes, remainingSeconds].map((part) => String(part).padStart(2, "0"));
  return hours ? `${String(hours).padStart(2, "0")}:${parts[0]}:${parts[1]}` : parts.join(":");
}

function getSummaryLabel(status) {
  if (status === "missed") return "Missed call";
  if (status === "rejected") return "Call declined";
  if (status === "cancelled") return "Call cancelled";
  if (status === "failed") return "Call failed";
  return "Call ended";
}

const CallPanel = () => {
  const {
    phase,
    peerUser,
    localStream,
    remoteStream,
    muted,
    cameraEnabled,
    minimized,
    error,
    isIncoming,
    connectedAt,
    lastCallSummary,
    acceptCall,
    rejectCall,
    cancelCall,
    endCall,
    toggleMute,
    toggleCamera,
    setMinimized,
    dismissCallSummary,
  } = useCallStore();
  const [now, setNow] = useState(Date.now());

  const localRef = useRef(null);
  const remoteRef = useRef(null);

  useEffect(() => {
    if (phase !== "connected" || !connectedAt) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [phase, connectedAt]);

  useEffect(() => {
    if (localRef.current) localRef.current.srcObject = localStream || null;
  }, [localStream]);

  useEffect(() => {
    if (remoteRef.current) remoteRef.current.srcObject = remoteStream || null;
  }, [remoteStream]);

  if (phase === "idle") {
    if (!lastCallSummary) return null;
    return (
      <div className="fixed bottom-4 right-4 z-50 w-[min(92vw,360px)] rounded-2xl border border-base-300 bg-base-100 p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-semibold">{getSummaryLabel(lastCallSummary.status)}</p>
            <p className="text-sm text-base-content/70">{lastCallSummary.peerUser?.fullName || "Video call"}</p>
            {lastCallSummary.status === "completed" && (
              <p className="mt-1 text-sm font-mono">{formatDuration(lastCallSummary.durationSeconds)}</p>
            )}
            {!lastCallSummary.historySaved && (
              <p role="alert" className="mt-2 text-xs text-error">
                Call details could not be saved to history.
              </p>
            )}
          </div>
          <button type="button" className="btn btn-ghost btn-sm btn-circle" onClick={dismissCallSummary} aria-label="Dismiss call summary">
            <X size={16} />
          </button>
        </div>
        <Link to="/calls" className="link link-primary mt-3 inline-block text-sm">View call history</Link>
      </div>
    );
  }

  if (minimized) {
    return (
      <button
        type="button"
        onClick={() => setMinimized(false)}
        className="fixed bottom-4 right-4 z-50 btn btn-primary shadow-xl"
      >
        <Maximize2 size={18} />
        {phase === "ringing" ? "Incoming call" : "Call in progress"}
      </button>
    );
  }

  const isRingingIncoming = phase === "ringing" && isIncoming;

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[min(92vw,360px)] rounded-2xl border border-base-300 bg-base-100 shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-base-300">
        <div className="min-w-0">
          <p className="font-semibold truncate">{peerUser?.fullName || "Video call"}</p>
          <p className="text-xs text-base-content/60 capitalize">
            {phase === "connected" && connectedAt
              ? formatDuration(Math.max(0, Math.floor((now - new Date(connectedAt).getTime()) / 1000)))
              : phase.replaceAll("_", " ")}
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm btn-circle" onClick={() => setMinimized(true)}>
          <Minimize2 size={18} />
        </button>
      </div>

      <div className="relative aspect-video bg-black">
        <video ref={remoteRef} autoPlay playsInline className="size-full object-cover" />
        <video ref={localRef} autoPlay muted playsInline className="absolute bottom-2 right-2 w-28 aspect-video rounded-lg object-cover border-2 border-base-100 bg-black" />
        {phase === "ringing" && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50">
            <div className="text-center text-white">
              <div className="size-16 rounded-full bg-primary mx-auto mb-2 overflow-hidden">
                <img src={peerUser?.profilePic || "/avatar.png"} alt="" className="size-full object-cover" />
              </div>
              <p>{isRingingIncoming ? "Incoming video call" : "Calling..."}</p>
            </div>
          </div>
        )}
      </div>

      {error && <p className="px-4 pt-3 text-sm text-error">{error}</p>}

      <div className="flex items-center justify-center gap-3 p-4">
        {phase === "ringing" && isRingingIncoming ? (
          <>
            <button type="button" onClick={rejectCall} className="btn btn-error btn-circle" title="Decline">
              <PhoneOff size={20} />
            </button>
            <button type="button" onClick={acceptCall} className="btn btn-success btn-circle" title="Accept">
              <Video size={20} />
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={toggleMute} className="btn btn-circle" title={muted ? "Unmute" : "Mute"}>
              {muted ? <MicOff size={20} /> : <Mic size={20} />}
            </button>
            <button type="button" onClick={toggleCamera} className="btn btn-circle" title={cameraEnabled ? "Turn camera off" : "Turn camera on"}>
              {cameraEnabled ? <Video size={20} /> : <VideoOff size={20} />}
            </button>
            <button
              type="button"
              onClick={phase === "ringing" ? cancelCall : () => endCall("ended")}
              className="btn btn-error btn-circle"
              title="End call"
            >
              <PhoneOff size={20} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default CallPanel;
