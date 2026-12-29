# 0004 — Single turn-finalization boundary (`TURN_HANGOVER_MS`)

- **Status:** Accepted; behavior unchanged (current value **3000 ms**)
- **Date:** 2026-12-29
- **Scope:** `src/lib/turn-boundary.ts`,
  `src-tauri/src/speaker/commands.rs`, `scripts/turn-boundary-check.ts`,
  `scripts/latency-budget-check.ts`, `scripts/stream-turn-assembly-check.ts`,
  `scripts/pipeline-simulation-check.ts`

## Context

Both capture sources finalize spoken turns: the microphone segments inside
vad-web in the WebView, and system audio segments inside the Rust VAD capture
loop. If the two sides use different silence thresholds, the same pause can
split a sentence on one channel but not the other, and tiny changes can
fragment turns under scheduling jitter. The product contract is that a pause of
up to about 1 second must not split a turn.

## Decision

- There is exactly one number and one semantic boundary:
  `TURN_HANGOVER_MS = 3000` in `src/lib/turn-boundary.ts` (TS source of truth),
  mirrored as `TURN_HANGOVER_MS: u64 = 3000` in
  `src-tauri/src/speaker/commands.rs`. Both must remain equal.
- `TURN_SPLIT_UX_MS = 1000` is the lower-bound UX contract: pauses up to 1 s
  must never split a turn. The hangover above that absorbs scheduling jitter.
- The hangover is **resettable**: any detected speech restarts the countdown in
  both implementations (vad-web resets its redemption counter; Rust resets
  `silence_chunks`). It applies to both User/microphone and System/speaker
  channels.
- Finalization modes: **Auto** sends after the trailing silence hangover;
  **Manual** only sends when the user presses Stop; **Auto — On questions**
  sends question-shaped utterances immediately and holds the rest. The shared
  silence gate (`TurnSilenceGate`) is used by streaming/timed commits for both
  channels.
- Frame rounding must never shorten the hangover: microphone redemption rounds
  up to whole 96 ms frames (3000 ms → 32 frames = 3072 ms); system-audio chunk
  counts round up per sample rate (at 48 kHz, 141 × 1024 samples ≈ 3008 ms; at
  44.1 kHz, 130 chunks ≈ 3018 ms).

## Consequences / discrepancy note

- Current behavior is **3000 ms** on both channels and all guards assert 3000.
- **Open discrepancy:** older migration notes (the Listen transcription-display
  invariant note) describe Auto silence detection as **2 s**, while the source
  and guards are 3000 ms. This documentation slice records the actual current
  behavior and does **not** change it; the discrepancy has been flagged to the
  coordinator/reviewer. If the product decision is to make the gate 2 s, change
  the TS constant, the Rust mirror, and the guard expectations together in one
  dedicated change — never edit one side alone.
- Any change must keep the 1 s UX contract and both channels aligned.

## Verification

- `scripts/turn-boundary-check.ts` asserts TS/Rust equality, the 1 s contract,
  and fixture turn-splitting behavior.
- `scripts/latency-budget-check.ts`, `scripts/stream-turn-assembly-check.ts` and
  `scripts/pipeline-simulation-check.ts` assert the 3000 ms boundary and
  fixture timings; Rust `speaker/commands.rs` tests assert derived chunk counts.
