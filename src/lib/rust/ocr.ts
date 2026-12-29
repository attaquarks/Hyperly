/**
 * OCR01 (slice 1) — typed wrapper for the Rust `ocr_scan_screen` command.
 * No UI wiring yet; the overlay button/shortcut land in a later slice.
 */
import { invoke } from "@tauri-apps/api/core";

export interface OcrScanResult {
  text: string;
  width: number;
  height: number;
  lineCount: number;
  engine: string;
}

export const ocrScanScreen = (): Promise<OcrScanResult> =>
  invoke<OcrScanResult>("ocr_scan_screen");
