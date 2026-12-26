import type { CaptureBehavior } from "@/types";
import type { TranscriptSource } from "@/types/system-audio";

// The response policy for a finalized utterance, lifted out of the
// `speech-detected` listener so it is a pure, directly testable function. The
// listener used to inline this branch inside a React effect closure, which made
// it impossible to exercise without real audio.

// "Auto · On questions" gate: an utterance reaches the AI only when it reads
// as a question — a trailing question mark (Latin `?` or Arabic/Urdu `؟`) or a
// question opener in English or native Urdu script.
const QUESTION_OPENER =
  /^(what|why|how|when|where|who|whom|whose|which|can|could|would|should|is|are|was|were|do|does|did|may|might|shall|will)\b/i;

// Native Urdu interrogatives (written right-to-left; the string still begins
// with the opening word). Kept to unambiguous question words so statements
// such as "یہ ہے" are not treated as questions.
const URDU_QUESTION_OPENER =
  /^(?:کیا|کیوں|کیسے|کیسا|کیسی|کہاں|کب|کون|کس|کسے|کتنے|کتنا|کتنی|کونسا|کونسی)(?=\s|$|[؟?])/;

export const looksLikeQuestion = (text: string): boolean => {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    trimmed.endsWith("?") ||
    trimmed.endsWith("؟") ||
    QUESTION_OPENER.test(trimmed) ||
    URDU_QUESTION_OPENER.test(trimmed)
  );
};

/**
 * What the handler should do with one finalized utterance.
 *
 * - `send`          — call processWithAI now with `text`.
 * - `hold`          — buffer, call nothing; `pending` is the new buffer.
 * - `stop-and-send` — a stop was requested while this utterance was
 *                     transcribing: send `text` and stop the engine.
 */
export type UtterancePlan =
  | { kind: "send"; text: string; pending: "" }
  | { kind: "hold"; pending: string }
  | { kind: "stop-and-send"; text: string; pending: "" };

export const planUtterance = (
  behavior: CaptureBehavior,
  transcript: string,
  pending: string,
  stopRequested: boolean,
  /**
   * D1 Gap 2: the channel the utterance arrived on. "Auto · On questions"
   * may only fire for the room (`source === "system"`); the user's own
   * microphone words can never trigger the AI, whichever words they use.
   */
  source?: TranscriptSource
): UtterancePlan => {
  // A stop pressed while this utterance was transcribing is applied here, once,
  // so a fast press still sends it. Any text already held rides along.
  if (stopRequested) {
    return {
      kind: "stop-and-send",
      text: pending ? `${pending} ${transcript}` : transcript,
      pending: "",
    };
  }

  // Manual holds every utterance. "Auto · On questions" holds everything that
  // does not read as a question — a question does not flush what is
  // already held — AND holds every microphone utterance regardless of shape:
  // only the room (`source === "system"`) may trigger the AI (D1 Gap 2), so
  // the user's own "can you explain that" can never answer itself. Callers
  // that predate the source parameter pass nothing, in which case the gate
  // defaults to open (system) — a safe default only because the system path
  // is the one that always passes it explicitly.
  if (
    behavior === "manual" ||
    (behavior === "questions" &&
      (source === "microphone" || !looksLikeQuestion(transcript)))
  ) {
    return {
      kind: "hold",
      pending: pending ? `${pending} ${transcript}` : transcript,
    };
  }

  // Auto sends every utterance. Text held from a Manual or "On questions"
  // stretch of the same session rides along on the first send rather than
  // being fired at the switch.
  return {
    kind: "send",
    text: behavior === "auto" && pending ? `${pending} ${transcript}` : transcript,
    pending: "",
  };
};
