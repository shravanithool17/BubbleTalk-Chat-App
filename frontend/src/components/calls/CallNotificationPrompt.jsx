import { useState } from "react";
import { Bell, X } from "lucide-react";
import { getNotificationStatus, requestNotificationPermission } from "../../lib/notifications";

const DISMISSED_KEY = "call-notifications-dismissed";

const MESSAGES = {
  default: "See who's calling when BubbleTalk is in the background.",
  granted: "On. You'll be notified of calls while BubbleTalk is open in the background.",
  denied: "Blocked. Allow notifications for BubbleTalk in your browser's site settings to turn them on.",
  unsupported: "This browser can't show call notifications. Calls still ring while BubbleTalk is open.",
};

// `compact` is the one-time offer in the sidebar; Settings always shows the current status.
const CallNotificationPrompt = ({ compact = false }) => {
  const [status, setStatus] = useState(getNotificationStatus);
  const [dismissed, setDismissed] = useState(() => compact && localStorage.getItem(DISMISSED_KEY) === "true");

  if (compact && (dismissed || status !== "default")) return null;

  const dismiss = () => {
    localStorage.setItem(DISMISSED_KEY, "true");
    setDismissed(true);
  };

  return (
    <div className="flex items-center gap-3 rounded-lg border border-base-300 bg-base-200/50 p-3">
      <Bell className="size-5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Call notifications</p>
        <p className="text-xs text-base-content/70">{MESSAGES[status]}</p>
      </div>
      {status === "default" && (
        <button
          type="button"
          className="btn btn-primary btn-xs"
          onClick={async () => setStatus(await requestNotificationPermission())}
        >
          Turn on
        </button>
      )}
      {compact && (
        <button type="button" className="btn btn-ghost btn-xs btn-circle" onClick={dismiss} aria-label="Not now">
          <X size={14} />
        </button>
      )}
    </div>
  );
};

export default CallNotificationPrompt;
