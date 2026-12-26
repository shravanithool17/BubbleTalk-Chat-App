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
    reconnecting,
    ringtoneBlocked,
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

  useEffect(() => {
    // Some mobile browsers pause video when its layout changes or the app returns to the foreground.
    const resume = () => [localRef, remoteRef].forEach(({ current }) => {
      if (current?.srcObject && current.paused) current.play().catch(() => {});
    });
    resume();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("resize", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("resize", resume);
    };
  }, [minimized]);

  useEffect(() => {
    // Closing the page is a hang-up; a dropped connection is not. An unanswered call may still ring in another tab.
    const hangUp = () => {
      const call = useCallStore.getState();
      if (call.callId && !(call.phase === "ringing" && call.isIncoming)) call.endCall();
    };
    window.addEventListener("pagehide", hangUp);
    return () => window.removeEventListener("pagehide", hangUp);
  }, []);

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
            {lastCallSummary.historySaved === false && (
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

  const isRingingIncoming = phase === "ringing" && isIncoming;
  const name = peerUser?.fullName || "Video call";
  const photo = peerUser?.profilePic || "/avatar.png";
  const status = isRingingIncoming ? "Incoming video call"
    : reconnecting ? "Reconnecting…"
    : phase === "ringing" ? "Calling..."
      : phase === "connected" && connectedAt
        ? formatDuration(Math.max(0, Math.floor((now - new Date(connectedAt).getTime()) / 1000)))
        : phase === "requesting_media" ? "Starting camera..." : "Connecting...";
  const showPhoto = phase !== "connected" || !remoteStream;

  // One layout for both sizes: the video elements are never remounted, so minimizing cannot blank or double them.
  return (
    <div
      role="dialog"
      aria-label={`${name}: ${isRingingIncoming ? "incoming video call" : "video call"}`}
      className={`fixed z-50 overflow-hidden bg-neutral-950 text-white ${
        minimized
          ? "bottom-28 right-3 h-44 w-32 rounded-2xl border border-base-300 shadow-2xl sm:bottom-32 sm:h-40 sm:w-64"
          : "inset-0 h-dvh"
      }`}
    >
      <video ref={remoteRef} autoPlay playsInline className="absolute inset-0 size-full object-contain" />

      {showPhoto && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-neutral-900 px-6 text-center [@media(max-height:480px)]:pb-16">
          <img
            src={photo}
            alt=""
            className={`rounded-full object-cover ring-4 ring-white/10 ${
              minimized ? "size-12" : "size-32 sm:size-40 [@media(max-height:480px)]:size-20"
            } ${phase === "ringing" ? "animate-pulse" : ""}`}
          />
          {!minimized && (
            <>
              <p className="max-w-full truncate text-2xl font-semibold sm:text-3xl [@media(max-height:480px)]:text-xl">{name}</p>
              <p className="text-white/70" role="status">{status}</p>
              {isRingingIncoming && ringtoneBlocked && (
                <p className="text-sm text-white/70">Your browser muted the ringtone. Tap anywhere to hear it.</p>
              )}
            </>
          )}
        </div>
      )}

      {reconnecting && !minimized && (
        <p role="status" className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/70 px-5 py-2.5 text-lg font-medium">
          {status}
        </p>
      )}

      <video
        ref={localRef}
        autoPlay
        muted
        playsInline
        className={`absolute right-[max(0.75rem,env(safe-area-inset-right))] top-[calc(4rem+env(safe-area-inset-top))] h-auto max-h-[30%] w-auto max-w-[30%] rounded-xl border-2 border-white/40 bg-black object-contain shadow-lg sm:max-w-[22%] ${
          localStream && !minimized ? "" : "hidden"
        }`}
      />

      {minimized ? (
        <>
          <button
            type="button"
            className="absolute inset-0 flex items-end p-2 text-left"
            onClick={() => setMinimized(false)}
            aria-label="Return to call"
            title="Return to call"
          >
            <span className="flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-xs">
              <Maximize2 size={12} /> {status}
            </span>
          </button>
          <button
            type="button"
            className="btn btn-error btn-circle btn-sm absolute right-2 top-2"
            onClick={phase === "ringing" ? cancelCall : () => endCall("ended")}
            aria-label="End call"
            title="End call"
          >
            <PhoneOff size={16} />
          </button>
        </>
      ) : (
        <>
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-3 bg-gradient-to-b from-black/70 to-transparent pb-6 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.75rem,env(safe-area-inset-top))]">
            <div className="min-w-0">
              {!showPhoto && (
                <>
                  <p className="truncate font-semibold">{name}</p>
                  {!reconnecting && <p className="text-xs text-white/70">{status}</p>}
                </>
              )}
              {error && <p role="alert" className="mt-1 text-sm text-red-300">{error}</p>}
            </div>
            {!isRingingIncoming && (
              <button
                type="button"
                className="btn btn-circle btn-sm shrink-0 border-none bg-white/20 text-white hover:bg-white/30"
                onClick={() => setMinimized(true)}
                aria-label="Minimize call"
                title="Minimize call"
              >
                <Minimize2 size={18} />
              </button>
            )}
          </div>

          <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-5 bg-gradient-to-t from-black/70 to-transparent px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-8 [@media(max-height:480px)]:pb-[calc(0.75rem+env(safe-area-inset-bottom))] [@media(max-height:480px)]:pt-2">
            {isRingingIncoming ? (
              <div className="flex gap-16">
                <button type="button" onClick={rejectCall} className="flex flex-col items-center gap-2 text-sm" title="Decline">
                  <span className="btn btn-error btn-circle size-16 [@media(max-height:480px)]:size-12"><PhoneOff size={26} /></span>
                  Decline
                </button>
                <button type="button" onClick={acceptCall} className="flex flex-col items-center gap-2 text-sm" title="Accept">
                  <span className="btn btn-success btn-circle size-16 [@media(max-height:480px)]:size-12"><Video size={26} /></span>
                  Accept
                </button>
              </div>
            ) : (
              <>
                <button type="button" onClick={toggleMute} className="btn btn-circle size-14" title={muted ? "Unmute" : "Mute"} aria-label={muted ? "Unmute" : "Mute"}>
                  {muted ? <MicOff size={22} /> : <Mic size={22} />}
                </button>
                <button type="button" onClick={toggleCamera} className="btn btn-circle size-14" title={cameraEnabled ? "Turn camera off" : "Turn camera on"} aria-label={cameraEnabled ? "Turn camera off" : "Turn camera on"}>
                  {cameraEnabled ? <Video size={22} /> : <VideoOff size={22} />}
                </button>
                <button
                  type="button"
                  onClick={phase === "ringing" ? cancelCall : () => endCall("ended")}
                  className="btn btn-error btn-circle size-14"
                  title="End call"
                  aria-label="End call"
                >
                  <PhoneOff size={22} />
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default CallPanel;
