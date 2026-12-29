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

export const ocrScanScreen = (): Promise<OcrScanResult> =>
  invoke<OcrScanResult>("ocr_scan_screen");
