// Chrome on Android exposes Notification but only lets a service worker show one.
const isAndroid = () => /Android/i.test(globalThis.navigator?.userAgent || "");

// "unsupported", or the browser's own "default", "granted" or "denied".
export const getNotificationStatus = () =>
  typeof Notification === "undefined" || isAndroid() ? "unsupported" : Notification.permission;

// Call this from a click: browsers ignore or block prompts that the user did not start.
export async function requestNotificationPermission() {
  if (getNotificationStatus() === "default") {
    try {
      await Notification.requestPermission();
    } catch {
      // The status below still tells the caller what happened.
    }
  }
  return getNotificationStatus();
}

export function showNotification(title, options) {
  if (getNotificationStatus() !== "granted") return null;
  try {
    return new Notification(title, options);
  } catch {
    return null;
  }
}
