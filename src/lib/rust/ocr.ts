/**
 * OCR01 — typed wrapper for the Rust `ocr_scan_screen` command.
 * The overlay shortcut/button and Ask/Listen routing live in the shared
 * `screen-ocr` helpers + overlay app shell.
 */
import { invoke } from "@tauri-apps/api/core";

export interface OcrScanResult {
  text: string;
  width: number;
  height: number;
  lineCount: number;
  engine: string;
}

type OcrE2eWindow = Window & {
  __HYPERLY_E2E_OCR_MOCK__?: () => Promise<OcrScanResult>;
};

export const ocrScanScreen = (): Promise<OcrScanResult> => {
  const mock =
    typeof window === "undefined"
      ? undefined
      : (window as unknown as OcrE2eWindow).__HYPERLY_E2E_OCR_MOCK__;
  // Tauri's __TAURI_INTERNALS__.invoke is non-writable, so E2E specs replace
  // this optional hook instead of monkey-patching invoke.
  if (mock) return mock();
  return invoke<OcrScanResult>("ocr_scan_screen");
};

/** OCR a captured image (region selection) supplied as base64 PNG. */
export const ocrScanImage = (imageBase64: string): Promise<OcrScanResult> => {
  const mock =
    typeof window === "undefined"
      ? undefined
      : (window as unknown as OcrE2eWindow).__HYPERLY_E2E_OCR_MOCK__;
  if (mock) return mock();
  return invoke<OcrScanResult>("ocr_scan_image", {
    imageBase64,
  });
};
