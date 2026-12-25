import { useEffect } from "react";
import { Link } from "react-router-dom";
import { PhoneIncoming, PhoneOutgoing, Phone, Trash2, Video } from "lucide-react";
import { useAuthStore } from "../../store/useAuthStore";
import { useCallHistoryStore } from "../../store/useCallHistoryStore";
import { useCallStore } from "../../store/useCallStore";

function formatDuration(seconds = 0) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  const parts = [minutes, remainingSeconds].map((part) => String(part).padStart(2, "0"));
  return hours ? `${String(hours).padStart(2, "0")}:${parts[0]}:${parts[1]}` : parts.join(":");
}

function getCallLabel(status, incoming) {
  if (status === "missed") return incoming ? "Missed incoming call" : "No answer";
  if (status === "rejected") return incoming ? "Declined call" : "Call declined";
  if (status === "cancelled") return "Cancelled call";
  if (status === "failed") return "Call failed";
  return incoming ? "Incoming video call" : "Outgoing video call";
}

function formatCallDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

const CallHistoryList = ({ withUser, compact = false }) => {
  const { authUser } = useAuthStore();
  const socket = useAuthStore((state) => state.socket);
  const {
    calls,
    nextCursor,
    isLoading,
    historyError,
    fetchCallHistory,
    deleteCall,
    clearCallHistory,
  } = useCallHistoryStore();
  const lastSummary = useCallStore((state) => state.lastCallSummary);
  const startCall = useCallStore((state) => state.startCall);

  useEffect(() => {
    fetchCallHistory({ withUser });
  }, [withUser, lastSummary?.callId, lastSummary?.endedAt, fetchCallHistory]);

  useEffect(() => {
    if (!socket) return undefined;
    const handleHistoryUpdate = () => fetchCallHistory({ withUser });
    socket.on("call:history-updated", handleHistoryUpdate);
    return () => socket.off("call:history-updated", handleHistoryUpdate);
  }, [socket, withUser, fetchCallHistory]);

  const visibleCalls = compact ? calls.slice(0, 5) : calls;
  if (compact && !historyError && visibleCalls.length === 0) return null;

  return (
    <section className={compact ? "border-t border-base-300 pt-3" : "space-y-4"}>
      {!compact && (
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">Call history</h2>
            <p className="text-sm text-base-content/60">Your call details are private to your account.</p>
          </div>
          {calls.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                if (window.confirm("Clear your call history? This only removes it from your account.")) {
                  clearCallHistory();
                }
              }}
            >
              Clear history
            </button>
          )}
        </div>
      )}

      {compact && visibleCalls.length > 0 && (
        <h3 className="text-sm font-semibold text-base-content/70 mb-2">Recent calls</h3>
      )}

      {historyError && <p role="alert" className="text-sm text-error">{historyError}</p>}

      <div className="space-y-2">
        {visibleCalls.map((call) => {
          const caller = call.callerId;
          const recipient = call.recipientId;
          const incoming = String(recipient?._id) === String(authUser?._id);
          const peer = incoming ? caller : recipient;
          const DirectionIcon = incoming ? PhoneIncoming : PhoneOutgoing;
          const label = getCallLabel(call.status, incoming);

          return (
            <div
              key={call._id}
              className="flex items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
            >
              <img
                src={peer?.profilePic || "/avatar.png"}
                alt=""
                className="size-11 rounded-full object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="font-medium truncate">{peer?.fullName || "BubbleTalk user"}</p>
                <p className={`flex items-center gap-1 text-sm ${call.status === "missed" && incoming ? "text-error" : "text-base-content/70"}`}>
                  <DirectionIcon size={15} />
                  <span>{label}</span>
                  {call.status === "completed" && <span>· {formatDuration(call.durationSeconds)}</span>}
                </p>
                <p className="text-xs text-base-content/50">{formatCallDate(call.startedAt)}</p>
              </div>

              <button
                type="button"
                className="btn btn-ghost btn-sm btn-circle"
                title="Call back"
                aria-label={`Call ${peer?.fullName || "user"}`}
                disabled={!peer?._id}
                onClick={() => peer?._id && startCall(peer)}
              >
                <Video size={18} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-circle text-base-content/50"
                title="Delete from your history"
                aria-label="Delete call history entry"
                onClick={() => deleteCall(call._id)}
              >
                <Trash2 size={17} />
              </button>
            </div>
          );
        })}
      </div>

      {!isLoading && visibleCalls.length === 0 && (
        <div className="rounded-xl border border-dashed border-base-300 p-6 text-center text-sm text-base-content/60">
          <Phone className="mx-auto mb-2" size={22} />
          No calls here yet.
        </div>
      )}

      {isLoading && <p className="py-3 text-center text-sm text-base-content/60">Loading call history...</p>}

      {!compact && nextCursor && (
        <button
          type="button"
          className="btn btn-outline btn-sm w-full"
          disabled={isLoading}
          onClick={() => fetchCallHistory({ append: true })}
        >
          Load older calls
        </button>
      )}

      {compact && visibleCalls.length > 0 && (
        <Link to="/calls" className="link link-primary text-xs">View all calls</Link>
      )}
    </section>
  );
};

export default CallHistoryList;
