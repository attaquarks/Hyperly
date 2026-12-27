/**
 * Microphone acquisition for the browser/WebView side of the app.
 *
 * # Why this file exists
 *
 * The Audio settings page lists microphones through the WebView's own
 * `navigator.mediaDevices.enumerateDevices()` (see `enumerateMicrophoneInputs`
 * below). There is no Rust device-enumeration command anymore — device
 * enumeration and acquisition both belong to the WebView.
 *
 * WebView2 reports its inputs with opaque, per-WebView
 * `MediaDeviceInfo.deviceId` values. Passing an id that is not from this
 * WebView's own list (for example a stored id from another session) to
 * `getUserMedia` as `deviceId: { exact: ... }` fails with `OverconstrainedError`,
 * and the microphone silently never records: the mic indicator may light up,
 * but no frames reach the VAD and no transcript is ever produced.
 *
 * This module bridges a stored/saved device reference to the WebView's live id
 * list by *id* first and *name* as a fallback, plus the fallbacks that keep
 * voice input alive when even the name is unknown.
 *
 * Consent (Phase 4 R7): every path here sits behind the in-app consent gate in
 * `@/lib/mic-consent`. Nothing reaches `getUserMedia` before an explicit,
 * remembered decision, and a decline is surfaced as a real refusal.
 */
import { hasMicConsent, requestMicConsent } from "./mic-consent.ts";
import type { AecStatus } from "./aec/index.ts";

let currentAecStatus: AecStatus | undefined;
let lastAecStatusLog: string | undefined;

/** AEC telemetry is deliberately separate from WebView-applied constraints. */
export const setAecStatus = (status: AecStatus | undefined): void => {
  currentAecStatus = status;
  const serialized = status ? JSON.stringify(status) : "undefined";
  if (serialized === lastAecStatusLog) return;
  lastAecStatusLog = serialized;
  console.info(`[mic] aec: ${serialized}`);
};

export const getAecStatus = (): AecStatus | undefined => currentAecStatus;

/**
 * Constraints REQUESTED for every capture. They are not guarantees: a WebView may
 * grant none of them, which is why `appliedProcessing` reads back what actually
 * took effect instead of this app claiming echo handling works (Phase 4 R8).
 */
const PROCESSING_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  autoGainControl: true,
  noiseSuppression: true,
};

/**
 * What the WebView actually granted, read back from the track itself (Phase 4 R8,
 * issue #20).
 *
 * The constraints above are requests. `MediaTrackSettings` reports what was really
 * applied, so this app measures rather than assumes: a denied `echoCancellation`
 * stays false here, and nothing downstream may present it as working. There is no
 * software AEC fallback in this build.
 */
export const appliedProcessing = (
  settings: MediaTrackSettings | undefined
): {
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  noiseSuppression?: boolean;
  channelCount?: number;
} => ({
  echoCancellation: settings?.echoCancellation,
  autoGainControl: settings?.autoGainControl,
  noiseSuppression: settings?.noiseSuppression,
  channelCount: settings?.channelCount,
});

/** Log what the stream's own settings say, then hand the stream straight back. */
const reporting = (stream: MediaStream): MediaStream => {
  // Defensive: a stream without tracks — or a test double — reports nothing
  // rather than throwing. Measuring must never be able to break acquisition.
  const track = stream.getAudioTracks?.()[0];
  const settings = track?.getSettings?.();
  console.info(
    "[mic] requested echoCancellation/autoGainControl/noiseSuppression; " +
      `applied=${JSON.stringify(appliedProcessing(settings))}`
  );
  return stream;
};

/** True for a genuine user/permission refusal, which a fallback must not mask. */
const isPermissionError = (error: unknown): boolean =>
  error instanceof DOMException &&
  (error.name === "NotAllowedError" || error.name === "SecurityError");

const normalizeName = (name?: string | null): string =>
  (name ?? "").trim().toLocaleLowerCase();

/**
 * Ask for the microphone briefly so `enumerateDevices()` starts reporting
 * labels.
 *
 * Chromium withholds device labels until the page has been granted microphone
 * access, which means a name-based lookup silently finds nothing on a first run.
 * Opening a throwaway stream unlocks them; the tracks are stopped immediately
 * and no audio is retained.
 */
export const primeMicrophoneLabels = async (): Promise<void> => {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) return;
  // Phase 4 R7: never probe before consent exists. The WebView gate would deny
  // the probe and the labels would stay blank anyway; consent is asked for by
  // `getMicrophoneStream`, on the user's first real capture action.
  if (!hasMicConsent()) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
  } catch {
    // No permission yet, or no device at all. The caller's real acquisition
    // attempt will surface that properly; this is only a best-effort unlock.
  }
};

/** WebView-visible audio inputs, or an empty list if enumeration is unavailable. */
const webAudioInputs = async (): Promise<MediaDeviceInfo[]> => {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === "audioinput");
  } catch {
    return [];
  }
};

/**
 * Find the WebView id for a device named `deviceName`.
 *
 * Falls back to a partial match because native and WebView names frequently
 * differ only in a vendor suffix or a trailing "(2)".
 */
const findWebInputByName = async (
  deviceName?: string
): Promise<string | undefined> => {
  const wanted = normalizeName(deviceName);
  if (!wanted) return undefined;

  const inputs = await webAudioInputs();
  const exact = inputs.find(
    (device) => normalizeName(device.label) === wanted
  );
  if (exact) return exact.deviceId;

  return inputs.find((device) =>
    normalizeName(device.label).includes(wanted)
  )?.deviceId;
};

export interface MicrophoneInput {
  id: string;
  name: string;
  is_default: boolean;
}

/**
 * WebView-visible audio inputs, shaped like the device rows this page renders.
 *
 * The WebView reports the system default under the literal id `"default"`.
 * Entries whose label is still blank (permission not yet granted, or a device
 * with no friendly name) get a placeholder so the dropdown never renders a
 * nameless, unselectable row.
 */
export const enumerateMicrophoneInputs = async (): Promise<
  MicrophoneInput[]
> => {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) return [];

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((device) => device.kind === "audioinput")
      .map((device, index) => ({
        id: device.deviceId,
        name: device.label?.trim() || `Microphone ${index + 1}`,
        is_default: device.deviceId === "default",
      }));
  } catch (error) {
    console.warn("Could not enumerate microphones:", error);
    return [];
  }
};

/**
 * Open the user's microphone.
 *
 * `deviceId` is a WebView device id (or absent). Rather than trusting a saved
 * id, it is verified against the WebView's live device list and, when it does
 * not match, the device is recovered by name. Only if both fail do we fall
 * back to the system default, which keeps voice input working instead of
 * failing outright on a stale id.
 *
 * A refused microphone permission is rethrown: that is a real user decision,
 * not something to paper over by quietly switching devices.
 */
export const getMicrophoneStream = async (
  deviceId?: string,
  deviceName?: string
): Promise<MediaStream> => {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) {
    throw new Error("Microphone capture requires a browser mediaDevices API.");
  }

  // Phase 4 R7: the single consent door. Nothing reaches `getUserMedia` before
  // an explicit decision, and a decline is a real refusal — callers treat it
  // exactly like an OS-level denial instead of retrying another device.
  if (!(await requestMicConsent())) {
    throw new DOMException("Microphone access was declined.", "NotAllowedError");
  }

  const wantsSpecificDevice = Boolean(
    deviceId && deviceId !== "default" && deviceId.trim() !== ""
  );

  if (wantsSpecificDevice) {
    // Prefer the id only when the WebView actually knows it.
    const inputs = await webAudioInputs();
    const known = inputs.some((device) => device.deviceId === deviceId);

    if (known) {
      try {
        return reporting(
          await navigator.mediaDevices.getUserMedia({
            audio: { ...PROCESSING_CONSTRAINTS, deviceId: { exact: deviceId } },
          })
        );
      } catch (error) {
        if (isPermissionError(error)) throw error;
        // Device vanished between enumeration and capture: fall through.
      }
    }
  }

  const byName = await findWebInputByName(deviceName);
  if (byName) {
    try {
      return reporting(
        await navigator.mediaDevices.getUserMedia({
          audio: { ...PROCESSING_CONSTRAINTS, deviceId: { exact: byName } },
        })
      );
    } catch (error) {
      if (isPermissionError(error)) throw error;
    }
  }

  // Last resort: whatever the system considers the default input.
  return reporting(
    await navigator.mediaDevices.getUserMedia({
      audio: PROCESSING_CONSTRAINTS,
    })
  );
};
