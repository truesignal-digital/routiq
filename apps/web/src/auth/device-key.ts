const STORAGE_KEY = "routiq.device.v1";
const KEY_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * What this phone shows the server at sign-in, so that wrong PINs typed
 * elsewhere against the same username do not lock it out (#962). It proves
 * nothing without the PIN, so signing out keeps it. Undefined when the browser
 * cannot keep it: sign-in then works as on any new device.
 */
export function deviceKey(): string | undefined {
  try {
    const kept = localStorage.getItem(STORAGE_KEY);
    if (kept !== null && KEY_SHAPE.test(kept)) return kept;
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace("=", "");
    localStorage.setItem(STORAGE_KEY, key);
    return key;
  } catch {
    return undefined;
  }
}
