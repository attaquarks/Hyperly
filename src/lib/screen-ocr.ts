/**
 * OCR01 shared screen-OCR text helpers.
 *
 * The pixels never live here: `ocr_scan_screen` returns only text from the
 * in-memory capture. These pure helpers pin the exact Ask instruction, the
 * Listen txt-attachment format, and the cross-window result/error event used by
 * the overlay shortcut and button.
 */
import type { OcrScanResult } from "./rust/ocr.ts";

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
