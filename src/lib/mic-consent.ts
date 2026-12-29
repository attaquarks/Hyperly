/**
 * In-app microphone consent (Phase 4 R7, issue #12).
 *
 * The app must never open the microphone without an explicit, remembered
 * decision from the user. The Rust side (src-tauri/src/mic_permission.rs)
 * denies every WebView2 microphone request until `set_mic_consent(true)` has
 * been called, so this module is the single door:
 *
 *   * `getMicrophoneStream` (src/lib/microphone.ts) calls
 *     `requestMicConsent()` before its first `getUserMedia`, and
 *   * the prompt (`MicConsentDialog`, mounted at the app root) resolves the
 *     request and persists the answer under `mic_consent`.
 *
 * The decision is persisted in the Rust settings store (`mic_consent`) and
 * re-asserted at boot via `sync_mic_consent`. The localStorage copy is kept
 * only during the F07 transition so the synchronous `hasMicConsent()` gate
 * works before the async Rust read resolves.
 */
// NOTE: this module is loaded directly by node in the check scripts
// (`mic-consent-check.ts`, `mic-resolver-check.ts`), so it must stay
// import-light: a relative, extension-qualified import for the storage helper
// (allowed by `allowImportingTsExtensions` in tsconfig), and the Tauri API only
// through the lazy dynamic import inside `invokeTauri`.
import { safeLocalStorage } from "./storage/helper.ts";

/** Best-effort bridge to the Rust consent commands; a no-op outside the app. */
const invokeTauri = async <T = unknown>(
  command: string,
  args: Record<string, unknown>
): Promise<T | undefined> => {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<T>(command, args);
  } catch {
    // Non-fatal: capture paths will surface a refusal if the flag is wrong.
    return undefined;
  }
};

export const MIC_CONSENT_STORAGE_KEY = "mic_consent";
const GRANTED = "granted";

type Listener = () => void;

const listeners = new Set<Listener>();
let pending: Array<(granted: boolean) => void> = [];
let promptOpen = false;
/**
 * Rust-hydrated consent decision. `syncMicConsent()` returns the persisted
 * `mic_consent` setting at boot; until that resolves (`null`) the transition
 * localStorage copy is the fallback. Once hydrated, this cache is authoritative
 * so deleting the boot-imported localStorage key cannot re-prompt every launch.
 */
let hydratedConsent: boolean | null = null;

const emit = (): void => {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // A broken subscriber must not take the prompt down with it.
    }
  });
};

/**
 * Rehydrate the UI gate from the persisted Rust decision (boot / cross-window
 * sync). Keeps the transition localStorage copy in step and clears it on a
 * denial so a revoked decision cannot survive as a stale "granted".
 */
export const hydrateMicConsent = (granted: boolean): void => {
  hydratedConsent = granted;
  if (granted) safeLocalStorage.setItem(MIC_CONSENT_STORAGE_KEY, GRANTED);
  else safeLocalStorage.removeItem(MIC_CONSENT_STORAGE_KEY);
};

/** True once the user has accepted the prompt at least once. */
export const hasMicConsent = (): boolean =>
  hydratedConsent !== null
    ? hydratedConsent
    : safeLocalStorage.getItem(MIC_CONSENT_STORAGE_KEY) === GRANTED;

/** Snapshot for `useSyncExternalStore` in the dialog. */
export const isMicConsentPromptOpen = (): boolean => promptOpen;

export const subscribeMicConsent = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * Re-assert the stored decision on the Rust side and hydrate the UI gate from
 * its answer. Called once per boot, since the WebView2 handler starts denying
 * again with every process.
 */
export const syncMicConsentToBackend = async (): Promise<boolean> => {
  const result = await invokeTauri<boolean>("sync_mic_consent", {});
  if (typeof result !== "boolean") return false;
  hydrateMicConsent(result);
  return result;
};

/**
 * The single entry point every capture path goes through. Resolves `true`
 * immediately when consent is already stored; otherwise opens the prompt and
 * resolves with the user's answer. Resolves `false` on a decline.
 */
export const requestMicConsent = (): Promise<boolean> => {
  if (hasMicConsent()) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    pending.push(resolve);
    promptOpen = true;
    emit();
  });
};

/** Called by the dialog with the user's answer. Persists and unblocks waiters. */
export const answerMicConsent = async (granted: boolean): Promise<void> => {
  promptOpen = false;
  hydrateMicConsent(granted);
  await invokeTauri("settings_set", {
    key: MIC_CONSENT_STORAGE_KEY,
    value: granted,
  });
  const waiters = pending;
  pending = [];
  waiters.forEach((resolve) => resolve(granted));
  emit();
};
