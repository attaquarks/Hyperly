import { useVoiceInput } from "@/hooks/useVoiceInput";

type ListenUserMicProps = {
  capturing: boolean;
  /**
   * Voice sensitivity, 0.0-1.0. Passed through to `useVoiceInput`, which applies
   * later changes to the live VAD with `setOptions` (Phase 4 R11).
   */
  sensitivity?: number;
  onPartial: (text: string) => void;
  onUtterance: (text: string) => void;
  onError: (message: string) => void;
  /** Live mic WebSocket: post-AEC frames + utterance boundary + fallback
      switch. See useVoiceInput's VoiceInputOptions doc. */
  micStreamEnabled?: boolean;
  onMicFrame?: (frame: Float32Array) => void;
  onUtteranceEnd?: () => void;
  batchFallbackEnabled?: boolean;
  onAecActiveChange?: (active: boolean) => void;
};

/**
 * Browser-side "User" mic for Listen — headless; a finished utterance joins the
 * shared transcript instead of starting an AI turn. All the VAD and STT
 * plumbing lives in `useVoiceInput`, the same hook the Ask room uses.
 *
 * Loaded with React.lazy by speech/index.tsx so the VAD runtime is not
 * evaluated during overlay boot. The caller must key this on the selected
 * microphone id — `useVoiceInput` builds its VAD once per device and will not
 * rebuild it when only the device changes without a remount. The sensitivity is
 * NOT a key component (Phase 4 R11): it is passed as a prop and applied to the
 * live VAD with `setOptions`.
 */
export const ListenUserMic = ({
  capturing,
  sensitivity,
  onPartial,
  onUtterance,
  onError,
  micStreamEnabled,
  onMicFrame,
  onUtteranceEnd,
  batchFallbackEnabled,
  onAecActiveChange,
}: ListenUserMicProps) => {
  useVoiceInput({
    active: capturing,
    sensitivity,
    onPartial,
    onUtterance,
    onError,
    // No mid-utterance partial uploads: the round model does not display mic
    // partials, and the whole-buffer re-uploads were the HTTP 408
    // SLOW_UPLOAD storms competing with the final that matters.
    partialsEnabled: false,
    // LIVE MIC STREAMING (Option A): frames only reach the WebSocket while
    // GTCRN is confirmed active; the batch queue is skipped only while the
    // WebSocket is live, and becomes the fallback when AEC or the WS fails.
    micStreamEnabled,
    onMicFrame,
    onUtteranceEnd,
    batchFallbackEnabled,
    onAecActiveChange,
  });
  return null;
};
