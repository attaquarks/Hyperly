# 0004 — Single turn-finalization boundary (`TURN_HANGOVER_MS`)

- **Status:** Accepted — user decision 2026-12-29: **2000 ms** (mismatch
  closed; implementation on `m/39-turn-hangover-2s`, previously recorded as
  3000 ms pending decision)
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
up to about 1 second must not split a turn. The 2 s silence trigger is the
resolved user decision (option B, 2026-12-29), matching the older Listen
transcription-display note that originally described Auto silence detection as
2 s.

## Decision

- There is exactly one number and one semantic boundary:
  `TURN_HANGOVER_MS = 2000` in `src/lib/turn-boundary.ts` (TS source of truth),
  mirrored as `TURN_HANGOVER_MS: u64 = 2000` in
  `src-tauri/src/speaker/commands.rs`. Both must remain equal.
- `TURN_SPLIT_UX_MS = 1000` stays the UX split contract: pauses up to 1 s must
  never split a turn, and the hangover must remain strictly above that
  contract.
- The hangover is **resettable**: any detected speech restarts the countdown in
  both implementations (vad-web resets its redemption counter; Rust resets
  `silence_chunks`). It applies to both User/microphone and System/speaker
  channels.
- Finalization modes: **Auto** sends after the 2 s trailing silence hangover;
  **Manual** only sends when the user presses Stop; **Auto — On questions**
  sends question-shaped utterances immediately and holds the rest. The shared
  silence gate (`TurnSilenceGate`) is used by streaming/timed commits for both
  channels.
- Frame rounding must never shorten the hangover: microphone redemption rounds
  up to whole 96 ms frames (`ceil(2000 / 96) = 21` frames = 2016 ms);
  system-audio chunk counts round up per sample rate (at 48 kHz, 94 chunks ×
  1024 samples ≈ 2005 ms; at 44.1 kHz, 87 chunks ≈ 2020 ms).

## Consequences / resolution note

- User decision 2026-12-29: the Auto silence trigger is **2 s (2000 ms)** on
  both channels; the implementation and guard fixtures are updated together on
  `m/39-turn-hangover-2s` (TS source of truth, Rust mirror, and all
  turn-boundary/stream/latency/pipeline checks). The earlier mismatch with the
  older "2 s" note is closed.
- Any future change must update the TS constant, the Rust mirror, and the
  guard expectations together in one dedicated change — never edit one side
  alone — and must keep the 1 s UX contract on both channels.

## Verification

- `scripts/turn-boundary-check.ts` asserts TS/Rust equality, the 1 s contract,
  `TURN_HANGOVER_MS > TURN_SPLIT_UX_MS`, and fixture turn-splitting behavior.
- `scripts/latency-budget-check.ts`, `scripts/stream-turn-assembly-check.ts` and
  `scripts/pipeline-simulation-check.ts` assert the 2000 ms boundary and
  fixture timings; Rust `speaker/commands.rs` tests assert derived chunk counts.
