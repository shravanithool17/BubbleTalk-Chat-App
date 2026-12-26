import { useCallStore } from "../store/useCallStore";
import { showNotification } from "./notifications";
import { isAudioUnlocked, onAudioUnlocked, startRingtone, unlockAudio } from "./ringtone";

const RING_LOCK = "bubbletalk-ringtone";
const NOTIFY_LOCK = "bubbletalk-call-notification";
const VISIBLE_LOCK = "bubbletalk-visible-call";
const SETTLE_MS = 250;

// The incoming call being announced by this tab, or null.
let alert = null;

const isVisible = () => document.visibilityState === "visible";

// Runs `task` in one tab only and holds that role until `signal` aborts. If the tab closes, another takes over.
function inOneTab(name, signal, task) {
  if (!navigator.locks) return void task();
  navigator.locks.request(name, { signal }, () => {
    if (signal.aborted) return undefined;
    task();
    return new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  }).catch(() => {});
}

async function isShownInAnotherTab() {
  const locks = await navigator.locks?.query().catch(() => null);
  return Boolean(locks?.held?.some(({ name }) => name === VISIBLE_LOCK));
}

function ring(current) {
  if (current.ringing || alert !== current) return;
  current.ringing = true;
  useCallStore.setState({ ringtoneBlocked: false });
  inOneTab(RING_LOCK, current.controller.signal, () => { current.stopRingtone = startRingtone(); });
}

function closeNotification(current) {
  current.notification?.close();
  current.notification = null;
}

function notify(current) {
  if (alert !== current || isVisible() || current.notification) return;
  const notification = showNotification(current.peerUser?.fullName || "BubbleTalk", {
    body: "Incoming video call",
    icon: current.peerUser?.profilePic || "/avatar.png",
    tag: `bubbletalk-call-${current.callId}`,
    requireInteraction: true,
    silent: isAudioUnlocked(),
  });
  if (!notification) return;
  current.notification = notification;
  // Only brings the call back into view. Answering stays an explicit choice.
  notification.onclick = () => {
    window.focus();
    notification.close();
  };
}

async function updateVisibility() {
  const current = alert;
  if (!current) return;
  current.visible?.abort();
  current.visible = null;

  if (isVisible()) {
    closeNotification(current);
    current.visible = new AbortController();
    if (navigator.locks) {
      const { signal } = current.visible;
      navigator.locks.request(VISIBLE_LOCK, { signal, mode: "shared" }, () => (signal.aborted
        ? undefined
        : new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })))).catch(() => {});
    }
    return;
  }

  // Give a visible tab time to say that it is already showing this call.
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  if (alert !== current || isVisible() || await isShownInAnotherTab()) return;
  if (current.ownsNotification) return void notify(current);
  inOneTab(NOTIFY_LOCK, current.controller.signal, () => {
    current.ownsNotification = true;
    notify(current);
  });
}

function stop() {
  const current = alert;
  if (!current) return;
  alert = null;
  current.controller.abort();
  current.visible?.abort();
  current.stopRingtone?.();
  closeNotification(current);
  useCallStore.setState({ ringtoneBlocked: false });
}

function start({ callId, peerUser }) {
  const current = { callId, peerUser, controller: new AbortController() };
  alert = current;
  void unlockAudio();
  onAudioUnlocked(() => ring(current), current.controller.signal);
  if (isAudioUnlocked()) ring(current);
  else {
    setTimeout(() => {
      if (alert === current && !current.ringing) useCallStore.setState({ ringtoneBlocked: true });
    }, SETTLE_MS);
  }
  void updateVisibility();
}

// Follows the call state, so every way a call can stop ringing also silences it.
function sync({ phase, isIncoming, callId, peerUser }) {
  const ringing = phase === "ringing" && isIncoming;
  if (alert && (!ringing || alert.callId !== callId)) stop();
  if (ringing && !alert) start({ callId, peerUser });
}

export function startCallAlerts() {
  const controller = new AbortController();
  const { signal } = controller;
  for (const event of ["pointerdown", "keydown"]) {
    window.addEventListener(event, unlockAudio, { signal, capture: true });
  }
  document.addEventListener("visibilitychange", updateVisibility, { signal });
  window.addEventListener("pagehide", stop, { signal });
  const unsubscribe = useCallStore.subscribe(sync);
  sync(useCallStore.getState());
  return () => {
    unsubscribe();
    controller.abort();
    stop();
  };
}
