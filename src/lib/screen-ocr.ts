/**
 * OCR01 shared screen-OCR text helpers.
 *
 * The pixels never live here: `ocr_scan_screen` returns only text from the
 * in-memory capture. These pure helpers pin the exact Ask instruction, the
 * Listen txt-attachment format, and the cross-window result/error event used by
 * the overlay shortcut and button.
 */
import type { OcrScanResult } from "./rust/ocr.ts";
import type { OcrCaptureMode } from "@/types";

export const SCREEN_OCR_INSTRUCTION = "Analyze this from screen";
export const SCREEN_OCR_ATTACHMENT_NAME = "screen_ocr.txt";
export const SCREEN_OCR_ATTACHMENT_TYPE = "text/plain";
export const SCREEN_OCR_EVENT = "hyperly:screen-ocr-result";
export const SCREEN_OCR_NO_TEXT_MESSAGE = "No text was found on the screen.";

export type ScreenOcrTextAttachment = {
  name: string;
  type: typeof SCREEN_OCR_ATTACHMENT_TYPE;
  text: string;
};

export type ScreenOcrEventDetail =
  | { mode: "ask" | "listen"; text: string; error?: undefined }
  | { mode: "ask" | "listen"; text?: undefined; error: string };

export const normalizeScreenOcrText = (text: string): string =>
  String(text ?? "").trim();

/** The exact Ask system-prompt block. The instruction must not be reworded. */
export const screenOcrInstructionBlock = (ocrText: string): string =>
  `${SCREEN_OCR_INSTRUCTION}\n${normalizeScreenOcrText(ocrText)}`;

/** Append one prompt section without disturbing the base prompt. */
export const appendSystemPromptSection = (
  basePrompt: string | undefined,
  section: string
): string => {
  const base = basePrompt?.trim();
  const body = section.trim();
  return base && body ? `${base}\n\n${body}` : base || body;
};

/** Append OCR text to a base system prompt for Ask mode. */
export const appendScreenOcrToSystemPrompt = (
  basePrompt: string | undefined,
  ocrText: string
): string =>
  appendSystemPromptSection(basePrompt, screenOcrInstructionBlock(ocrText));

/** Model the OCR result as a plain-text attachment (same shape as a .txt file). */
export const screenOcrTextAttachment = (
  ocrText: string
): ScreenOcrTextAttachment => ({
  name: SCREEN_OCR_ATTACHMENT_NAME,
  type: SCREEN_OCR_ATTACHMENT_TYPE,
  text: normalizeScreenOcrText(ocrText),
});

/** Attach OCR text to a Listen prompt without changing transcript blocks. */
export const appendTextAttachmentToPrompt = (
  basePrompt: string | undefined,
  attachment: ScreenOcrTextAttachment
): string =>
  appendSystemPromptSection(
    basePrompt,
    `Attachment "${attachment.name}" (${attachment.type}):\n${attachment.text}`
  );

/** Build the Listen system prompt with the OCR .txt attachment appended. */
export const appendScreenOcrToListenPrompt = (
  basePrompt: string | undefined,
  ocrText: string
): string =>
  appendTextAttachmentToPrompt(basePrompt, screenOcrTextAttachment(ocrText));

/** Normalize an invoke/Rust error into a non-empty user-facing message. */
export const screenOcrErrorMessage = (error: unknown): string => {
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message?: unknown }).message ?? "").trim();
    if (message) return message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return "Screen OCR failed. Please try again.";
};

/** Result of running the command, split into trimmed text or a clean error. */
export const normalizeScreenOcrResult = (
  result: Pick<OcrScanResult, "text">
): { ok: true; text: string } | { ok: false; error: string } => {
  const text = normalizeScreenOcrText(result.text);
  return text
    ? { ok: true, text }
    : { ok: false, error: SCREEN_OCR_NO_TEXT_MESSAGE };
};

/**
 * Run the local OCR scan for the configured capture mode.
 * - `full`: OCR the monitor under the overlay (`ocr_scan_screen`).
 * - `selection`: open the selection overlay, then OCR the selected region via
 *   `ocr_scan_image` (the selected pixels never leave memory).
 * Returns the trimmed OCR text or throws a user-facing error (empty text is
 * reported with the same "No text was found" message as OCR01).
 */
export const runScreenOcrScan = async (
  captureMode: OcrCaptureMode = "full"
): Promise<string> => {
  const { ocrScanImage, ocrScanScreen } = await import("./rust/ocr");
  const result =
    captureMode === "selection"
      ? await scanSelectedRegionForOcr(ocrScanImage)
      : await ocrScanScreen();
  const normalized = normalizeScreenOcrResult(result);
  if (!normalized.ok) throw new Error(normalized.error);
  return normalized.text;
};

const scanSelectedRegionForOcr = async (
  ocrScanImage: (base64: string) => Promise<OcrScanResult>
): Promise<OcrScanResult> => {
  const [{ listen }, { invoke }] = await Promise.all([
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/core"),
  ]);
  return new Promise<OcrScanResult>((resolve, reject) => {
    let settled = false;
    let unlistenSelection: (() => void) | null = null;
    let unlistenClosed: (() => void) | null = null;
    const cleanup = () => {
      unlistenSelection?.();
      unlistenClosed?.();
      unlistenSelection = null;
      unlistenClosed = null;
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    void (async () => {
      try {
        unlistenSelection = await listen<string>("captured-selection", (event) => {
          const base64 = event.payload;
          if (!base64) {
            finish(() =>
              reject(new Error("No screen region was selected for OCR."))
            );
            return;
          }
          void ocrScanImage(base64)
            .then((result) => finish(() => resolve(result)))
            .catch((error) =>
              finish(() =>
                reject(
                  error instanceof Error
                    ? error
                    : new Error(screenOcrErrorMessage(error))
                )
              )
            );
        });
        unlistenClosed = await listen("capture-closed", () => {
          finish(() =>
            reject(new Error("Screen region selection was cancelled."))
          );
        });
        await invoke("start_screen_capture");
      } catch (error) {
        finish(() =>
          reject(
            error instanceof Error
              ? error
              : new Error(screenOcrErrorMessage(error))
          )
        );
      }
    })();
  });
};

/** UTF-8 safe base64 encode/decode for the screen_ocr.txt attachment content. */
export const textToBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

export const base64ToText = (base64: string): string => {
  try {
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
};
