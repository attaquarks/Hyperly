import { useEffect, useState, useCallback, useRef } from "react";
import { useGlobalShortcuts } from "./useGlobalShortcuts";
import { invoke } from "@tauri-apps/api/core";
import {
  AecReferenceFeed,
  setActiveAecReferenceFeed,
} from "@/lib/aec/reference";
import { readAecEnabled } from "@/lib/aec";
import { listen } from "@tauri-apps/api/event";
import { useApp } from "@/contexts";
import { fetchSTT, fetchAIResponse } from "@/lib/functions";
import { isStreamingCapableStt, isSttStreamingReady } from "@/lib/byok";
import { configureSttStreaming } from "@/lib/rust/stt";
import { getSttVariable } from "@/lib/stt-request";
import { captureOwnership, type CaptureToken } from "@/lib/capture-owner";
import { SpeechBlockQueue } from "@/lib/speech-block-queue";
import { getTranscriptStore } from "@/lib/database/transcript-adapter";
import {
  DEFAULT_QUICK_ACTIONS,
  DEFAULT_SYSTEM_PROMPT,
  LISTEN_MODE_PROMPTS,
} from "@/config";
import {
  getSetting,
  setSetting,
  SETTINGS_KEYS,
} from "@/lib/rust/settings";
import { subscribeSettingsChanged } from "@/lib/rust/settings-sync";
import {
  generateConversationTitle,
  saveConversation,
  CONVERSATION_SAVE_DEBOUNCE_MS,
  generateConversationId,
  generateMessageId,
  getConversationById,
} from "@/lib";
import { AiTurnGate } from "@/lib/ai-turn";
import { chronological } from "@/lib/message-order";
import { PendingSave } from "@/lib/pending-save";
import { modelSourceTag } from "@/lib/transcript-label";
import {
  findMicEcho,
  micTokensContained,
  type DedupCandidate,
} from "@/lib/mic-echo-dedup";
import { stripEcho } from "@/lib/echo-align";
import { MicPcmPump, MicUtteranceAssembler } from "@/lib/mic-stream";
import { StreamUtteranceAssembler } from "@/lib/stream-utterance";
import { PartialTracker } from "@/lib/partial-tracking";
import { TURN_HANGOVER_MS, TurnSilenceGate } from "@/lib/turn-boundary";
import {
  CaptureBehavior,
  KnowledgeFile,
  ListenMode,
  TranscriptSegment,
  TranscriptSource,
} from "@/types/system-audio";
import { useKnowledge } from "./useKnowledge";
import { planUtterance } from "@/lib/response-policy";
import {
  DEFAULT_VAD_CONFIG,
  persistVadConfig,
  readStoredVadConfig,
  type VadConfig,
} from "@/lib/vad-config";
import {
  SCREEN_OCR_EVENT,
  appendScreenOcrToListenPrompt,
  runScreenOcrScan,
  screenOcrErrorMessage,
  type ScreenOcrEventDetail,
} from "@/lib/screen-ocr";

// VAD configuration lives in @/lib/vad-config so the Audio Settings page and
// this hook share one definition instead of two that drift apart.
// Re-exported here because the Listen settings panel imports `VadConfig` from
// this module.
export type { VadConfig };

/// Persisted preference for Listen's "Mic + system audio" toggle.

/// D1b: crash recovery restores the interrupted session, not all history.
/// Orphans older than this stay in the store (until the 90-day prune) but no
/// longer replay into the thread on every reopen.
const ORPHAN_RESTORE_WINDOW_MS = 24 * 60 * 60 * 1000;

// Compose the system prompt for listen-panel AI calls: the active mode's
// preset (when it has one) rides on top of the user's configured prompt.
const composeListenPrompt = (base: string, mode: ListenMode): string => {
  const preset = LISTEN_MODE_PROMPTS[mode];
  // D1 Gap 1: every message reaching the model carries its channel label â€”
  // "User: ..." is the person wearing the headset speaking directly to the
  // model, "System: ..." is audio captured from the system/room (someone
  // else talking). The model must answer questions FROM the room without
  // treating the user's own words as a question to answer.
  const legend =
    'Each message - the current one AND every past message in this ' +
    'conversation - is prefixed with its source channel. ' +
    '"User: ..." is the user speaking directly to you â€” their words are the ' +
    'request and the context, never a question for you to answer on their behalf. ' +
    '"System: ..." is audio captured from the system/room: someone else ' +
    'talking. In "Auto - On questions" mode, questions in System messages ' +
    "are what you answer; answer them in first person as the user. " +
    "Address the user directly.";
  return preset
    ? `${base}\n\n${legend}\n\n${preset}`
    : `${base}\n\n${legend}`;
};

// Chat message interface (reusing from useCompletion)
interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
}

// Conversation interface (reusing from useCompletion)
export interface ChatConversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export type useSystemAudioType = ReturnType<typeof useSystemAudio>;

/// The capture engine reads its VAD settings from the spawn payload, not from
/// `get_vad_config`, so every start has to carry the current config. Reading
/// storage here instead of closing over React state is what lets a change made
/// on the Audio Settings page â€” a separate component tree â€” reach the engine.
const currentSpawnVadConfig = (): VadConfig => ({
  ...readStoredVadConfig(),
  // The engine is always the Rust VAD loop; the stored flag only seeds the
  // numeric fields below.
  enabled: true,
});

/// `active` scopes this hook's keyboard shortcuts to the panel that is on
/// screen. Both panels stay mounted and are hidden with CSS, so a global
/// listener would let Space start a system-audio capture while the user is
/// looking at Ask.
export function useSystemAudio({ active = true }: { active?: boolean } = {}) {
  const globalShortcuts = useGlobalShortcuts();
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isAIProcessing, setIsAIProcessing] = useState(false);
  const [lastTranscription, setLastTranscription] = useState<string>("");
  const [lastAIResponse, setLastAIResponse] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [setupRequired, setSetupRequired] = useState<boolean>(false);
  const [quickActions, setQuickActions] = useState<string[]>([]);
  const [isManagingQuickActions, setIsManagingQuickActions] =
    useState<boolean>(false);
  const [vadConfig, setVadConfig] = useState<VadConfig>(DEFAULT_VAD_CONFIG);
  // Live, growing transcript shown while audio is still being captured. Each "speech-partial"
  // event from the Rust side yields an STT result that is appended here so the user can see the
  // running text. When they hit Stop & Send, the final canonical transcript replaces this.
  const [livePartial, setLivePartial] = useState<string>("");
  const [transcriptSegments, setTranscriptSegments] = useState<TranscriptSegment[]>([]);
  // The CURRENT round id (see TranscriptSegment.roundId). Bumped by every
  // dispatch (a trip to the model closes the round) and by a fresh Start.
  const roundRef = useRef(1);
  const [listenMode, setListenMode] = useState<ListenMode>("auto");
  // Ref mirror so the speech-detected listener â€” whose effect deps don't
  // include listenMode â€” always reads the current mode.
  const listenModeRef = useRef<ListenMode>("auto");
  // Listening-bar behavior. All three modes run the same VAD capture engine;
  // they differ only in when an utterance reaches the AI: "auto" sends every
  // pause, "manual" holds everything until the user stops, and "questions"
  // sends question-shaped utterances immediately and holds the rest.
  const [captureBehavior, setCaptureBehaviorState] = useState<CaptureBehavior>(
    () =>
      getSetting<CaptureBehavior>(SETTINGS_KEYS.CAPTURE_BEHAVIOR, "auto")
  );
  const captureBehaviorRef = useRef<CaptureBehavior>(captureBehavior);
  // Mirrors `capturing` for callbacks that must not act on a stale closure â€” a
  // mode switch that read `false` while the engine was live would try to start
  // a second capture and hit "Capture already running".
  const capturingRef = useRef<boolean>(false);
  // Mirrors the `active` option for the same reason `capturingRef` exists: the
  // Space listener is registered once and must not read a stale panel state.
  const panelActiveRef = useRef<boolean>(active);
  // ROUND MODEL (2026-11-18, user spec): one capture round = Start â†’ Stop,
  // and its trip to the model carries ONE System block and ONE User block â€”
  // not one labelled turn per utterance. Pauses never split the block: the
  // room's text keeps accumulating under the same label until Stop. Manual /
  // "Auto Â· On questions" hold per channel here; Stop composes the two blocks
  // into one dispatch (stopAndSend). Auto still dispatches each room
  // utterance immediately â€” that is Auto's contract â€” but the DISPLAY stays
  // round-shaped (TranscriptThread renders one block per channel).
  const pendingSystemRef = useRef<string>("");
  const pendingUserRef = useRef<string>("");
  // Mirrors `livePartial` so a stop can include the in-progress utterance that
  // React state has not committed yet.
  const livePartialRef = useRef<string>("");
  // Epoch gate for partial STT results: a partial whose utterance was
  // finalized (or whose session stopped) while its STT was in flight is stale
  // by construction â€” the Rust snapshot is a prefix of the audio the final
  // came from. Without this gate the stale partial resurfaced after the
  // final cleared it, and the stop path sent the same words to the model a
  // second time (the reported "llm gets same transcription twice").
  const partialTrackerRef = useRef(new PartialTracker());
  // True from engine start until the stop invoke RESOLVES â€” not the React
  // `capturing` state, which flips a render before the engine's flush event
  // arrives. The listeners gate on this so the flush-on-stop utterance can
  // never be dropped by a re-render race.
  const engineActiveRef = useRef<boolean>(false);
  // Set when a speech-detected event is enqueued while a stop is pending, so
  // the stop fallback knows the flushed utterance is on its way.
  const stopFlushSeenRef = useRef<boolean>(false);
  // Always-fresh handle for the stop fallback paths (the speech queue is
  // built once at mount, so a callback captured there would close over stale
  // conversation history).
  const stopAndSendRef = useRef<
    ((text: string, source: TranscriptSource) => Promise<void>) | null
  >(null);
  // Mirror of conversation.id for callbacks that must not read stale state.
  const conversationIdRef = useRef<string>("");
  useEffect(() => {
    conversationIdRef.current = conversation.id;
  });
  // The conversation id whose ROW actually exists in the conversations table.
  // transcript_events has a real FK to conversations(id): "New" (and
  // startCapture) generate the id in state while the row is only written by
  // the debounced save â€” which skips empty conversations â€” so without an
  // on-demand row every event persist failed with FOREIGN KEY constraint
  // failed and the session's transcript/answers were lost from the log.
  const persistedConversationIdRef = useRef<string | null>(null);
  // True while a `speech-detected` utterance is being transcribed, and set when
  // a stop arrives during that window so the stop is applied once the
  // transcript lands instead of dropping it.
  const sttInFlightRef = useRef<boolean>(false);
  // Aborts the in-flight delta-partial STT upload when a stop is pressed, so
  // the flush utterance's upload gets the bandwidth instead of racing it.
  const partialAbortRef = useRef<AbortController | null>(null);
  // Mic-confirmed user words waiting for the room's final. When the close mic
  // transcribes text the room is ALSO hearing (the user's own voice in the
  // meeting mix, or the mic simply finalizes first), the mic copy is
  // suppressed as an echo â€” and the room's final then dispatched as
  // "System: <the user's words>", which is exactly the "no user label" bug.
  // The echo check now records WHAT matched; the system final checks this ref
  // and dispatches those words as "User: ..." instead. Cleared per session.
  const micConfirmedRef = useRef<DedupCandidate | null>(null);
  // Tier 2 streaming STT: true while the Rust WebSocket session is live, in
  // which case transcripts arrive as `stt-stream-*` TEXT events and the
  // batch audio round trip is skipped entirely.
  const streamingActiveRef = useRef<boolean>(false);
  // True when the SELECTED provider is streaming-only (Deepgram, ElevenLabs,
  // OpenAI, AssemblyAI, Gemini, BYOK streaming), independent of whether its
  // WebSocket session is currently open. Streaming providers have no batch
  // endpoint, so the batch system/mic paths are disabled for them even when
  // the session fails to start â€” the failure is reported instead.
  const streamingProviderRef = useRef<boolean>(false);
  const [streamingProviderSelected, setStreamingProviderSelected] =
    useState<boolean>(false);
  // System streaming utterance assembly: Deepgram emits `is_final` segments
  // every ~300 ms pause, which are fragments rather than turns. Finals and the
  // current interim accumulate here until the shared turn hangover (or the
  // Rust VAD boundary) commits ONE utterance.
  const systemStreamAssemblerRef = useRef(new StreamUtteranceAssembler());
  const systemStreamFlushTimerRef = useRef<number | null>(null);
  const systemSilenceGateRef = useRef(new TurnSilenceGate(TURN_HANGOVER_MS));
  // React-state mirror so the Listen room can SHOW the streaming state â€”
  // the user must be able to see that the WebSocket path is live.
  const [sttStreaming, setSttStreaming] = useState<boolean>(false);
  // LIVE MIC STREAMING: an INDEPENDENT microphone WebSocket fed with post-AEC
  // frames (Option A â€” only while GTCRN is confirmed active). While it is
  // live the batch mic hop is skipped; when GTCRN or the websocket fails the
  // streaming error is reported and NO batch upload is attempted (streaming
  // providers have no batch endpoint). `micProvisional` is the echo-stripped
  // interim text shown as provisional UI â€” never dispatched.
  const micStreamingActiveRef = useRef(false);
  const [micProvisional, setMicProvisional] = useState("");
  const micProvisionalRef = useRef("");
  const micInterimRawRef = useRef("");
  const micPumpRef = useRef<MicPcmPump | null>(null);
  const micAssemblerRef = useRef<MicUtteranceAssembler>(
    new MicUtteranceAssembler()
  );
  const micFlushTimerRef = useRef<number | null>(null);
  const micStreamProviderIdRef = useRef<string | null>(null);
  // Fresh handle for the registered-once streaming flush path.
  const submitUtteranceRef = useRef<
    ((text: string) => Promise<void>) | null
  >(null);
  // Quiet window after the last streaming transcript event before the
  // utterance is committed. Uses the shared 2 s turn hangover: a mid-sentence
  // pause must not split a turn, and new interims reset this timer so a
  // continuing sentence is never flushed after a short provider endpointing
  // pause. In Manual mode the commit only finalizes the held paragraph; the
  // LLM is never called until the user's Stop click.
  const micSilenceGateRef = useRef(new TurnSilenceGate(TURN_HANGOVER_MS));
  // STALE-EVENT GUARD: a mic event already sitting in the Tauri queue when a
  // session tears down must not update the NEXT session (stop â†’ start
  // mid-flight). Teardown stamps a short ignore window; the mic handlers
  // check it alongside the active flag.
  const micIgnoreEventsUntilRef = useRef(0);
  const micStreamEventAllowed = (): boolean =>
    micStreamingActiveRef.current && Date.now() >= micIgnoreEventsUntilRef.current;
  const stopRequestedRef = useRef<boolean>(false);
  // True while Stop was pressed during an in-flight STT upload: the engine is
  // already being stopped, but held/flushed text must wait for that final to
  // land so the round is sent once. The capture-stopped ack skips its early
  // flush path while this is set; the landing final applies the deferred stop.
  const stopDeferredForSttRef = useRef<boolean>(false);
  // Guards the async spawn against a concurrent start.
  const startingRef = useRef<boolean>(false);
  const aecReferenceFeedRef = useRef<AecReferenceFeed | null>(null);
  const startReferenceTap = useCallback(async () => {
    if (!readAecEnabled()) return;
    if (aecReferenceFeedRef.current) return;
    const feed = new AecReferenceFeed();
    aecReferenceFeedRef.current = feed;
    setActiveAecReferenceFeed(feed);
    await feed.connect();
  }, []);
  const stopReferenceTap = useCallback(async () => {
    const feed = aecReferenceFeedRef.current;
    aecReferenceFeedRef.current = null;
    if (feed) setActiveAecReferenceFeed(null);
    if (feed) await feed.close();
  }, []);
  // Regression guard for the UI/backend capture desync: if the UI is stopped
  // (capturingRef false) but the backend still owns a capture task, release it
  // before starting again. The backend's "Capture already running" guard stays
  // intact for genuine duplicate starts while the UI is capturing.
  const releaseStaleBackendCapture = useCallback(async () => {
    try {
      const backendCapturing = await invoke<boolean>("get_capture_status");
      if (backendCapturing) {
        console.warn(
          "[listen] UI is stopped but backend capture is still active â€” releasing stale capture"
        );
        await stopReferenceTap();
        await invoke<string>("stop_system_audio_capture");
      }
    } catch (err) {
      console.warn("Stale capture release check failed:", err);
    }
  }, [stopReferenceTap]);

  // AI-suggested follow-ups, regenerated after each answer.
  const [suggestedFollowUps, setSuggestedFollowUps] = useState<string[]>([]);
  // Library knowledge: the folder's file list plus the selected file's text,
  // injected into the next AI call's system prompt.
  const {
    folderName: knowledgeFolderName,
    folderFiles: knowledgeFolderFiles,
    knowledgeFile,
    isReading: isKnowledgeReading,
    readError: knowledgeReadError,
    pickFolder: pickKnowledgeFolder,
    selectFile: selectKnowledgeFile,
    clearKnowledge: clearKnowledgeFile,
    applyExternalKnowledge: applyExternalKnowledgeFile,
  } = useKnowledge();

  // The Library wing (its own window, opened by the toolbar's library button)
  // owns folder picking and file reading. It ships the finished KnowledgeFile
  // over this event; the overlay applies it verbatim. A previously selected
  // file is replaced, mirroring selectFile's behaviour.
  useEffect(() => {
    const unlisten = listen<KnowledgeFile>("library-wing-pick", (event) => {
      applyExternalKnowledgeFile(event.payload);
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [applyExternalKnowledgeFile]);
  const knowledgeFileRef = useRef<KnowledgeFile | null>(null);
  useEffect(() => {
    knowledgeFileRef.current = knowledgeFile;
  }, [knowledgeFile]);
  const sessionStartRef = useRef<number>(Date.now());
  // Screenshots captured via the listen panel â€” attached to the next AI call when manual stop fires.
  // D11: an ARRAY, mirroring the Ask panel's attached-files behaviour: each
  // capture appends, so taking a second screenshot no longer replaces the
  // first. The whole batch rides on the next call and is cleared after it.
  const [pendingScreenshots, setPendingScreenshots] = useState<string[]>([]);
  // Mirror in a ref so callbacks always see the latest value without rebuilding deps.
  const pendingScreenshotsRef = useRef<string[]>([]);
  useEffect(() => {
    pendingScreenshotsRef.current = pendingScreenshots;
  }, [pendingScreenshots]);
  // OCR01: pending screen OCR text rides the same in-memory attachment
  // lifecycle as pending screenshots (the next AI call consumes and clears it;
  // no OCR-only store/persistence).
  const [pendingScreenOcr, setPendingScreenOcr] = useState<string | null>(null);
  const pendingScreenOcrRef = useRef<string | null>(null);
  const [isScreenOcrBusy, setIsScreenOcrBusy] = useState(false);
  useEffect(() => {
    pendingScreenOcrRef.current = pendingScreenOcr;
  }, [pendingScreenOcr]);
  // OCR01: the shared overlay handler dispatches captured text to the active
  // room. In Listen it becomes a pending .txt-style attachment for the next
  // transcription AI call; the transcript segments/blocks stay untouched.
  useEffect(() => {
    const onScreenOcr = (event: Event) => {
      const detail = (event as CustomEvent<ScreenOcrEventDetail>).detail;
      if (!detail || detail.mode !== "listen") return;
      if (detail.error) {
        setError(screenOcrErrorMessage(detail.error));
        return;
      }
      if (!detail.text) return;
      pendingScreenOcrRef.current = detail.text;
      setPendingScreenOcr(detail.text);
      setError("");
    };
    window.addEventListener(SCREEN_OCR_EVENT, onScreenOcr);
    return () => window.removeEventListener(SCREEN_OCR_EVENT, onScreenOcr);
  }, []);

  // Overlay OCR button in the Listen start bar (next to Capture / Selection /
  // Attach): run the configured OCR capture mode and route the text through
  // the same pending .txt attachment path the OCR event listener uses.
  const runOverlayOcr = useCallback(async () => {
    if (isScreenOcrBusy) return;
    const ocrConfig = screenshotConfigurationRef.current?.ocr ?? {
      captureMode: "full" as const,
      mode: "manual" as const,
      autoPrompt: "Analyze this from screen",
    };
    setIsScreenOcrBusy(true);
    try {
      const text = await runScreenOcrScan(ocrConfig.captureMode);
      window.dispatchEvent(
        new CustomEvent<ScreenOcrEventDetail>(SCREEN_OCR_EVENT, {
          detail: { mode: "listen", text },
        })
      );
    } catch (error) {
      setError(screenOcrErrorMessage(error));
    } finally {
      setIsScreenOcrBusy(false);
    }
  }, [isScreenOcrBusy, setError]);

  // Monotonic counter for transcript segment ids. `Date.now()` collides when a
  // partial and a final land in the same millisecond, which produced duplicate
  // React keys; a counter can never repeat.
  const segmentIdRef = useRef(0);
  const nextSegmentId = () => `segment-${++segmentIdRef.current}`;
  // Live partial from the Listen "User" mic. The VAD itself runs in
  // ListenUserMic, lazy-loaded so the VAD runtime stays off the overlay's
  // first-paint graph. Rust still owns system audio.
  const [userMicPartial, setUserMicPartial] = useState<string>("");
  // Listen's "Mic + system audio" toggle. Off by default: system audio alone is
  // the mode that needs no browser microphone at all, and turning the mic on is
  // a deliberate choice. The two sources are captured and labelled separately â€”
  // system audio as "Speaker", the browser mic as "User" â€” so this adds a
  // stream, it never merges one. Persisted so the choice survives a restart.
  const [micWithSystem, setMicWithSystemState] = useState<boolean>(() =>
    getSetting<boolean>(SETTINGS_KEYS.MIC_WITH_SYSTEM, false)
  );
  // Mirror so registered-once callbacks read the current toggle.
  const micWithSystemRef = useRef<boolean>(micWithSystem);
  useEffect(() => {
    micWithSystemRef.current = micWithSystem;
  }, [micWithSystem]);
  const setMicWithSystem = useCallback((next: boolean) => {
    setMicWithSystemState(next);
    micWithSystemRef.current = next;
    void setSetting(SETTINGS_KEYS.MIC_WITH_SYSTEM, next);
    // Live mic streaming follows the toggle: turning the mic on mid-capture
    // opens the mic channel; turning it off closes it. There is no batch
    // fallback for a streaming provider.
    if (next) {
      if (
        engineActiveRef.current &&
        micStreamProviderIdRef.current &&
        !micStreamingActiveRef.current
      ) {
        void startMicStream(micStreamProviderIdRef.current);
      }
    } else if (micStreamingActiveRef.current) {
      flushMicUtterance(true);
      teardownMicStream();
    }
  }, []);

  const [conversation, setConversation] = useState<ChatConversation>({
    id: "",
    title: "",
    messages: [],
    createdAt: 0,
    updatedAt: 0,
  });

  const {
    selectedSttProvider,
    allSttProviders,
    selectedAIProvider,
    allAiProviders,
    systemPrompt,
    selectedAudioDevices,
    screenshotConfiguration,
  } = useApp();
  const screenshotConfigurationRef = useRef(screenshotConfiguration);
  useEffect(() => {
    screenshotConfigurationRef.current = screenshotConfiguration;
  }, [screenshotConfiguration]);
  /**
   * One in-flight AI turn per session (Phase 4 R6, issue #19). The gate owns the
   * AbortController, so the signal that reaches `fetchAIResponse` is exactly the
   * one Stop aborts, and an answer may only be recorded while its turn is still
   * the current one.
   */
  const aiTurnsRef = useRef<AiTurnGate | null>(null);
  const getAiTurns = (): AiTurnGate => {
    if (!aiTurnsRef.current) {
      aiTurnsRef.current = new AiTurnGate();
    }
    return aiTurnsRef.current;
  };
  /**
   * The debounced conversation save (Phase 4 R9). Coalescing and never-dropping:
   * a change arriving while a save is in flight is written afterwards, and unmount
   * flushes instead of clearing the timer. The old `saveTimeoutRef` + `isSavingRef`
   * pair lost the newest answer in exactly those two windows.
   */
  const pendingSaveRef = useRef<PendingSave<ChatConversation> | null>(null);
  const getPendingSave = (): PendingSave<ChatConversation> => {
    if (!pendingSaveRef.current) {
      pendingSaveRef.current = new PendingSave<ChatConversation>({
        // Exactly what R6 decided is publishable is what is written: this path
        // never inspects or rewrites the answer (R9).
        save: async (state) => {
          await saveConversation(state);
        },
        delayMs: CONVERSATION_SAVE_DEBOUNCE_MS,
        onError: (error) =>
          console.error("Failed to save system audio conversation:", error),
      });
    }
    return pendingSaveRef.current;
  };
  /**
   * The conversation row must exist before any transcript_events row can
   * reference it (real FK). The debounced save skips empty conversations, so
   * a session started via "New" ran its whole life with the id set but the
   * row absent â€” every event persist failed with FOREIGN KEY constraint
   * failed. This creates the row on demand (title from the first text; the
   * debounced save upserts the full conversation afterwards).
   */
  const ensureConversationPersisted = useCallback(
    async (firstText: string): Promise<void> => {
      const id = conversationIdRef.current;
      if (!id || persistedConversationIdRef.current === id) return;
      await saveConversation({
        id,
        title: generateConversationTitle(firstText),
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      persistedConversationIdRef.current = id;
    },
    []
  );
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  // Load VAD config on mount (the legacy SYSTEM_AUDIO_CONTEXT override is
  // retired and no longer read or written).
  useEffect(() => {
    // Load VAD config. `readStoredVadConfig` merges what is stored over the
    // defaults, so a config written before a field existed â€” everyone
    // upgrading past `peak_threshold` becoming `voice_sensitivity` â€” cannot
    // load with that field undefined and bind a slider to NaN.
    setVadConfig(readStoredVadConfig());

    const savedListenMode = getSetting<string>(
      SETTINGS_KEYS.LISTEN_MODE,
      "auto"
    );
    if (["auto", "general", "interview", "coding", "translate", "meeting"].includes(savedListenMode)) {
      setListenMode(savedListenMode as ListenMode);
      listenModeRef.current = savedListenMode as ListenMode;
    }

    // Nothing else sets the capture behavior: the dropdown is its only author,
    // and the state initializer above has already read what it stored. Deriving
    // a mode from the legacy `vad_config.enabled` flag used to drop anyone with
    // an old `enabled: false` into Manual without them ever choosing it â€” the
    // bar showed Auto while every utterance was held.
  }, []);

  // Keep the capture-state ref in step with the React state.
  useEffect(() => {
    capturingRef.current = capturing;
  }, [capturing]);

  // D3+D8: report the live system-capture shape to the ownership registry on
  // every change, so the Ctrl+Shift+A decision reads exact state instead of
  // inferring it: system-only leaves the mic free, mic+system refuses.
  useEffect(() => {
    captureOwnership.reportSystemCapture({ capturing, micWithSystem });
  }, [capturing, micWithSystem]);

  // Phase 4 R5: the Listen capture is one of the two capture owners, and it owns
  // the token for exactly as long as it captures. `take` (not `request`) because
  // the product rule is explicit â€” a starting system-audio capture pauses the Ask
  // mic, so a mic that is still holding on must not be able to refuse it. The
  // release is identity-checked, so a stale token can never free a later owner,
  // and it runs on both edges: the capture ending, and this hook unmounting.
  const systemTokenRef = useRef<CaptureToken | null>(null);
  useEffect(() => {
    if (capturing) {
      systemTokenRef.current = captureOwnership.take("system");
      return;
    }
    // [D4] INSTRUMENTATION (temporary, kept deliberately â€” see PR): point (a)
    // the moment a Listen capture stops. Logs the released token id and the
    // owner/token left behind, for reading a Listen->Ask cycle.
    const released = systemTokenRef.current;
    captureOwnership.release(released);
    systemTokenRef.current = null;
    console.log(
      `[D4][listen-stop] released token id=${released?.id ?? "none"}; owner=${
        captureOwnership.owner ?? "null"
      }; token=${captureOwnership.token?.id ?? "null"}`
    );
  }, [capturing]);

  // Load quick actions from the Rust settings store on mount.
  useEffect(() => {
    setQuickActions(
      getSetting<string[]>(SETTINGS_KEYS.QUICK_ACTIONS, DEFAULT_QUICK_ACTIONS)
    );
  }, []);

  // Keep the migrated Listen preferences in step with other windows.
  useEffect(
    () =>
      subscribeSettingsChanged((key) => {
        if (key === "*" || key === SETTINGS_KEYS.VAD_CONFIG) {
          setVadConfig(readStoredVadConfig());
        }
        if (key === "*" || key === SETTINGS_KEYS.LISTEN_MODE) {
          const mode = getSetting<ListenMode>(SETTINGS_KEYS.LISTEN_MODE, "auto");
          setListenMode(mode);
          listenModeRef.current = mode;
        }
        if (key === "*" || key === SETTINGS_KEYS.CAPTURE_BEHAVIOR) {
          const behavior = getSetting<CaptureBehavior>(
            SETTINGS_KEYS.CAPTURE_BEHAVIOR,
            "auto"
          );
          setCaptureBehaviorState(behavior);
          captureBehaviorRef.current = behavior;
        }
        if (key === "*" || key === SETTINGS_KEYS.QUICK_ACTIONS) {
          setQuickActions(
            getSetting<string[]>(
              SETTINGS_KEYS.QUICK_ACTIONS,
              DEFAULT_QUICK_ACTIONS
            )
          );
        }
        if (key === "*" || key === SETTINGS_KEYS.MIC_WITH_SYSTEM) {
          const next = getSetting<boolean>(SETTINGS_KEYS.MIC_WITH_SYSTEM, false);
          setMicWithSystemState(next);
          micWithSystemRef.current = next;
        }
      }),
    []
  );

  // Handle capture error events. Phase 4 cleanup: the `recording-progress`,
  // `continuous-recording-start` and `continuous-recording-stopped` listeners
  // went with the vestigial continuous-mode path, since they only ever fed
  // `recordingProgress` / `isRecordingInContinuousMode`, which nothing read.
  // Same disposed-flag pattern as the speech listeners below: an await that
  // resolves after cleanup must unlisten itself, not strand a copy.
  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];

    const setupCaptureListeners = async () => {
      try {
        // Audio encoding errors
        const errorUnlisten = await listen("audio-encoding-error", (event) => {
          if (disposed) return;
          const errorMsg = event.payload as string;
          console.error("Audio encoding error:", errorMsg);
          setError(`Failed to process audio: ${errorMsg}`);
          setIsProcessing(false);
          setIsAIProcessing(false);
        });
        if (disposed) {
          errorUnlisten();
          return;
        }
        unlistens.push(errorUnlisten);

        // Speech discarded (too short)
        const discardedUnlisten = await listen("speech-discarded", (event) => {
          if (disposed) return;
          const reason = event.payload as string;
          console.log("Speech discarded:", reason);
          // Don't show error - this is expected behavior
        });
        if (disposed) {
          discardedUnlisten();
          return;
        }
        unlistens.push(discardedUnlisten);
      } catch (err) {
        console.error("Failed to setup capture listeners:", err);
      }
    };

    void setupCaptureListeners();

    return () => {
      disposed = true;
      unlistens.forEach((unlisten) => unlisten());
    };
  }, []);

  const elapsedSeconds = () =>
    Math.max(0, Math.floor((Date.now() - sessionStartRef.current) / 1000));

  const upsertPartialSegment = (text: string) => {
    const timestamp = elapsedSeconds();
    setTranscriptSegments((segments) => {
      const last = segments[segments.length - 1];
      if (last?.isPartial) {
        return [
          ...segments.slice(0, -1),
          { ...last, timestamp, text, isPartial: true },
        ];
      }
      return [
        ...segments,
        {
          id: nextSegmentId(),
          timestamp,
          roundId: roundRef.current,
          source: "system",
          text,
          isPartial: true,
        },
      ];
    });
  };

  const finalizeTranscriptSegment = (text: string) => {
    const timestamp = elapsedSeconds();
    setTranscriptSegments((segments) => {
      const last = segments[segments.length - 1];
      if (last?.isPartial) {
        return [
          ...segments.slice(0, -1),
          { ...last, timestamp, text, isPartial: false },
        ];
      }
      return [
        ...segments,
        {
          id: nextSegmentId(),
          timestamp,
          roundId: roundRef.current,
          source: "system",
          text,
          isPartial: false,
        },
      ];
    });
  };

  // Typed input (quick actions, custom follow-ups) joins the transcript as
  // "User" so the thread reads as one conversation.
  const pushUserSegment = (text: string) => {
    const timestamp = elapsedSeconds();
    setTranscriptSegments((segments) => [
      ...segments,
      {
        id: nextSegmentId(),
        timestamp,
        roundId: roundRef.current,
        source: "microphone",
        text,
        isPartial: false,
      },
    ]);
  };

  // ---- Live microphone streaming helpers -----------------------------------
  //
  // The mic WebSocket is an independent channel: its own session, its own
  // events ("channel": "microphone"), its own lifecycle. Audio reaches it
  // ONLY through vad-web's post-AEC frames (Option A); the pipeline below is
  // display/assembly only and never touches the AEC chain.

  const clearMicFlushTimer = (): void => {
    if (micFlushTimerRef.current !== null) {
      window.clearTimeout(micFlushTimerRef.current);
      micFlushTimerRef.current = null;
    }
    micSilenceGateRef.current.clear();
  };

  /**
   * Echo-strip + display for one mic transcript segment. Returns the KEPT
   * text ("" when the whole segment was echo). Shared by the batch utterance
   * path and the WS final assembler â€” one echo-protection implementation,
   * never a second pipeline.
   */
  const ingestMicTranscript = (transcript: string): string => {
    const nowSeconds = elapsedSeconds();
    const systemCandidates: DedupCandidate[] = [
      ...systemHistoryRef.current,
      ...(livePartialRef.current.trim()
        ? [{ atSeconds: nowSeconds, text: livePartialRef.current.trim() }]
        : []),
    ];
    const strip = stripEcho(
      transcript,
      systemCandidates.map((candidate) => candidate.text)
    );
    if (strip.fullyEchoed) {
      const echo = findMicEcho(transcript, systemCandidates, nowSeconds);
      if (echo && echo.atSeconds === nowSeconds) {
        micConfirmedRef.current = { atSeconds: echo.atSeconds, text: transcript };
      }
      return "";
    }
    const kept = strip.keptText.trim();
    if (kept) pushUserSegment(kept);
    return kept;
  };

  /**
   * Flush the assembled mic utterance EXACTLY ONCE. `holdForRound` is the
   * Stop case: the words ride the round composite (System + User blocks in
   * one trip) instead of opening a new one.
   */
  /** Ask the provider to finalize the current utterance. OpenAI (manual
   * transcription commits), AssemblyAI (`ForceEndpoint`) and Gemini
   * (`audioStreamEnd`) act on this signal; Deepgram and ElevenLabs drive
   * their own boundaries. No-op in Rust for protocols that ignore it. */
  const commitSttStream = (channel: "system" | "microphone"): void => {
    void invoke("commit_stt_streaming", { channel }).catch(() => {});
  };

  const flushMicUtterance = (holdForRound: boolean): void => {
    clearMicFlushTimer();
    micInterimRawRef.current = "";
    commitSttStream("microphone");
    const text = micAssemblerRef.current.take();
    setMicProvisional("");
    micProvisionalRef.current = "";
    if (!text) return;
    if (holdForRound) {
      const kept = ingestMicTranscript(text);
      if (!kept) return;
      pendingUserRef.current = pendingUserRef.current
        ? `${pendingUserRef.current} ${kept}`
        : kept;
      return;
    }
    // Normal utterance end: the existing pipeline (strip, dedup, plan,
    // dispatch) owns everything after this.
    void submitUtteranceRef.current?.(text);
  };

  const scheduleMicFlush = (): void => {
    clearMicFlushTimer();
    const gate = micSilenceGateRef.current;
    const now = Date.now();
    const deadline = gate.noteActivity(now);
    const arm = (): void => {
      micFlushTimerRef.current = window.setTimeout(() => {
        micFlushTimerRef.current = null;
        if (gate.remainingMs(Date.now()) === null) return;
        if (!gate.isSatisfied(Date.now())) {
          arm();
          return;
        }
        flushMicUtterance(false);
      }, Math.max(0, deadline - Date.now()));
    };
    arm();
  };

  /** Echo-strip and show the accumulated mic utterance (finals + current
   * interim) as ONE provisional paragraph instead of clearing between
   * Deepgram's short endpointing segments. */
  const showMicProvisional = (text: string): void => {
    const systemTexts = [
      ...systemHistoryRef.current.map((candidate) => candidate.text),
      ...(livePartialRef.current.trim() ? [livePartialRef.current.trim()] : []),
    ];
    const strip = stripEcho(text, systemTexts);
    const next = strip.fullyEchoed ? "" : strip.keptText.trim();
    if (next !== micProvisionalRef.current) {
      micProvisionalRef.current = next;
      setMicProvisional(next);
    }
  };

  /** Provisional UI text: assembled finals plus the current interim, echo-
   * stripped. A changed interim also restarts the quiet window so a
   * continuation inside the same sentence never flushes its first words. */
  const handleMicInterim = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed || trimmed === micInterimRawRef.current) return;
    micInterimRawRef.current = trimmed;
    const pending = micAssemblerRef.current.peek();
    showMicProvisional(pending ? `${pending} ${trimmed}` : trimmed);
    if (micAssemblerRef.current.hasPending()) scheduleMicFlush();
  };

  /** Option A teardown: stop feeding AND close the mic channel. There is no
   * batch fallback: a streaming provider's failure is reported instead. */
  const teardownMicStream = (): void => {
    clearMicFlushTimer();
    micAssemblerRef.current.clear();
    micInterimRawRef.current = "";
    setMicProvisional("");
    micProvisionalRef.current = "";
    micPumpRef.current?.close();
    micPumpRef.current = null;
    micStreamingActiveRef.current = false;
    micIgnoreEventsUntilRef.current = Date.now() + 500;
    void configureSttStreaming({ channel: "microphone" }).catch(() => {});
  };

  const startMicStream = async (providerId: string): Promise<void> => {
    micStreamProviderIdRef.current = providerId;
    try {
      await configureSttStreaming({
        providerId,
        channel: "microphone",
      });
      micPumpRef.current = new MicPcmPump((audioB64) =>
        invoke("feed_stt_streaming_audio", {
          channel: "microphone",
          audioB64,
        })
      );
      micStreamingActiveRef.current = true;
      console.info(
        "[listen] mic streaming STT active (post-AEC frames, Option A)"
      );
    } catch (error) {
      // No fallback: streaming providers have no batch endpoint. Report the
      // actual failure instead of uploading the utterance anywhere else.
      const message = error instanceof Error ? error.message : String(error);
      console.error("[listen] mic streaming failed to start:", message);
      setError(`Microphone streaming transcription failed to start: ${message}`);
      micPumpRef.current?.close();
      micPumpRef.current = null;
      micStreamingActiveRef.current = false;
    }
  };

  // ---- Phase 4 R2: durable speech blocks (the room's side) ------------------
  //
  // The listener effect below re-runs whenever the STT provider changes or the
  // conversation grows, so a queue created inside it would be rebuilt - and
  // would drop blocks it was still retrying. The queue therefore lives for the
  // hook's lifetime and reads state through refs.

  /** Latest STT provider config, so a retry uses what the user has now. */
  const sttConfigRef = useRef({
    selected: selectedSttProvider,
    providers: allSttProviders,
  });
  useEffect(() => {
    sttConfigRef.current = {
      selected: selectedSttProvider,
      providers: allSttProviders,
    };
    const provider = allSttProviders.find(
      (p) => p.id === selectedSttProvider.provider
    );
    const streaming = isStreamingCapableStt(provider, selectedSttProvider.variables);
    streamingProviderRef.current = streaming;
    setStreamingProviderSelected(streaming);
  }, [selectedSttProvider, allSttProviders]);

  /**
   * Open the system + microphone streaming sessions for the selected provider.
   * Streaming providers are streaming-only: a missing config or a failed
   * session is REPORTED as an error â€” there is no batch fallback. Groq and
   * custom batch providers resolve no stream config and keep the batch path.
   */
  const configureStreamingSessions = async (): Promise<void> => {
    const { selected, providers } = sttConfigRef.current;
    const streamProvider = providers.find((p) => p.id === selected.provider);
    const streamingSelected = isStreamingCapableStt(
      streamProvider,
      selected.variables
    );
    const streamReady = isSttStreamingReady(
      streamProvider,
      selected.variables
    );
    const providerId = selected.provider;
    streamingProviderRef.current = streamingSelected;
    streamingActiveRef.current = false;
    micStreamProviderIdRef.current = streamReady ? providerId : null;

    if (streamReady && providerId) {
      console.info(
        "[listen] starting streaming STT session:",
        streamProvider?.name ?? providerId,
        "model=",
        getSttVariable(selected.variables, "model")
      );
      let started = true;
      try {
        await configureSttStreaming({
          providerId,
          channel: "system",
        });
      } catch (streamError) {
        started = false;
        const message =
          streamError instanceof Error
            ? streamError.message
            : String(streamError);
        console.error("[listen] streaming STT failed to start:", message);
        setError(`Streaming transcription failed to start: ${message}`);
      }
      // LIVE MIC CHANNEL: an independent session on the same provider. It
      // opens here; feeding is gated on GTCRN being confirmed active inside
      // useVoiceInput (Option A), so no audio can reach it before then.
      if (started && micWithSystemRef.current) {
        await startMicStream(providerId);
      }
      return;
    }

    // Not a streaming session: close any previous stream on both channels.
    void configureSttStreaming({ channel: "system" }).catch(() => {});
    if (micStreamingActiveRef.current) teardownMicStream();
    if (streamingSelected) {
      setError(
        `${streamProvider?.name ?? "The selected provider"} uses streaming transcription only, ` +
          `but its streaming configuration is incomplete. Check the API key, model and ` +
          `language in Settings. Batch transcription is disabled for this provider.`
      );
    }
  };

  /** One attempt, with the 30 s ceiling the old inline handler enforced. */
  const withSttTimeout = <T,>(promise: Promise<T>): Promise<T> =>
    Promise.race([
      promise,
      new Promise<T>((_, reject) =>
        setTimeout(
          () => reject(new Error("Speech transcription timed out (30s)")),
          30000
        )
      ),
    ]);

  /**
   * Everything that happens once a room utterance has text: persist it to the
   * transcript, then let `planUtterance` decide send / hold / apply a deferred
   * stop. Moved here verbatim from the listener so a retried block runs the
   * same path as one that succeeded first time.
   */
  const applyTranscriptionRef = useRef<(text: string) => Promise<void>>(
    async () => {}
  );
  // Recent finalized SYSTEM utterances, newest last, for the mic-echo dedup
  // (D1 Gap 3). Bounded: only the window matters, so old entries are dropped.
  const systemHistoryRef = useRef<DedupCandidate[]>([]);
  // Keep the stop fallback's handle fresh on every render (no dep array).
  useEffect(() => {
    stopAndSendRef.current = stopAndSend;
  });

  useEffect(() => {
    applyTranscriptionRef.current = async (text: string) => {
      setLastTranscription(text);
      finalizeTranscriptSegment(text);
      // The final supersedes every partial of this utterance: bump the epoch
      // so any in-flight partial STT for the same audio is discarded when it
      // lands instead of resurfacing superseded text.
      partialTrackerRef.current.finalize();
      // D1 Gap 3: the room's finalized words feed the dedup window the mic
      // path checks against. Bounded to the last 32: only an 8 s window
      // matters, so this never grows.
      systemHistoryRef.current = [
        ...systemHistoryRef.current.slice(-31),
        { atSeconds: elapsedSeconds(), text },
      ];
      // The full transcript just arrived - clear the live running one so the UI
      // shows the canonical final text and the AI response.
      setLivePartial("");
      livePartialRef.current = "";
      setError("");

      // Phase 4 R3: the event is durable BEFORE any AI step runs, so a provider
      // failure - or the app dying - can never lose the utterance. A persistence
      // error is reported but must not stop the answer.
      try {
        // The events table has a real FK to conversations(id): an event may
        // only reference the id AFTER the row exists. "New" generates the id
        // in state while the row is only written by the debounced save (which
        // skips empty conversations), so without this the whole session's
        // events failed with FOREIGN KEY constraint failed.
        await ensureConversationPersisted(text);
        const store = await getTranscriptStore();
        await store.addEvent({
          source: "system",
          kind: "final",
          text,
          conversationId: conversation.id || null,
        });
      } catch (persistError) {
        console.warn("Could not persist transcript event:", persistError);
      }

      // The close mic may have already proven these words are the USER's (see
      // micConfirmedRef): the echo suppression dropped the mic copy, so the
      // label has to flip here or the model reads the user's own words as the
      // room. Only the finalized utterance itself is retagged â€” an accumulated
      // Manual blob stays channel-truth, because one label cannot cover mixed
      // speakers.
      const confirmed = micConfirmedRef.current;
      const micProvedTheseWords =
        !!confirmed && micTokensContained(text, confirmed.text);
      if (micProvedTheseWords) {
        micConfirmedRef.current = null;
      }
      const modelSource: TranscriptSource = micProvedTheseWords
        ? "microphone"
        : "system";

      // One call decides the outcome for every mode - send now, hold, or apply a
      // stop pressed while this utterance was transcribing - so Auto cannot
      // drift into the Manual/Questions path. D1: the room path â€” only
      // `source === "system"` utterances may trigger the AI.
      const plan = planUtterance(
        captureBehaviorRef.current,
        text,
        pendingSystemRef.current,
        stopRequestedRef.current,
        "system"
      );
      stopRequestedRef.current = false;
      stopDeferredForSttRef.current = false;
      pendingSystemRef.current = plan.pending;

      if (plan.kind === "hold") {
        // A final that lands after the capture ended cannot wait for a stop
        // that already happened â€” that is the stop-during-flight race where
        // the engine's flushed utterance (or a late block) finalizes after
        // the deferred stop sent. Flush the held text now, or it strands
        // unsent until the next session. The composite carries the User
        // block too if the mic held anything.
        if (!engineActiveRef.current && pendingSystemRef.current) {
          const held = pendingSystemRef.current;
          pendingSystemRef.current = "";
          await stopAndSend(held, modelSource);
        }
        return;
      }

      if (plan.kind === "stop-and-send") {
        await stopAndSend(plan.text, modelSource);
        return;
      }

      // System prompt is the SINGLE context source the dashboard controls.
      // The legacy SYSTEM_AUDIO_CONTEXT override is retired: its UI no longer
      // exists, so a stale stored value could silently replace every prompt
      // edit with old, invisible text.
      const baseSystemPrompt = systemPrompt || DEFAULT_SYSTEM_PROMPT;
      const effectiveSystemPrompt = composeListenPrompt(
        baseSystemPrompt,
        listenModeRef.current
      );

      // The stored messages go to the boundary as-is; it orders them once (R6).
      // D1 Gap 1: the room's words reach the model labelled `System: ...`,
      // never bare â€” `modelInput` is prompt-only, the stored message stays
      // the plain transcript (R8).
      await processWithAI(
        plan.text,
        effectiveSystemPrompt,
        conversation.messages ?? [],
        modelSourceTag(modelSource, plan.text),
        modelSource
      );
    };
  });

  // ---- System streaming utterance assembly --------------------------------
  //
  // The streaming URL uses endpointing=300 ms, so Deepgram's `is_final` marks a
  // sentence fragment, not a turn. Auto used to dispatch every `stt-stream-final`
  // immediately (and each final finalized its own transcript row), which split
  // one sentence at every short breath and sent five-word fragments to the
  // model. Finals accumulate here instead; ONLY the 2 s transcript-silence gate
  // commits ONE utterance (Manual commits only on the user's Stop click), while
  // the live partial row grows smoothly through the whole sentence.
  const clearSystemStreamFlushTimer = (): void => {
    if (systemStreamFlushTimerRef.current !== null) {
      window.clearTimeout(systemStreamFlushTimerRef.current);
      systemStreamFlushTimerRef.current = null;
    }
  };

  const resetSystemStreamState = (): void => {
    clearSystemStreamFlushTimer();
    systemStreamAssemblerRef.current.clear();
    systemSilenceGateRef.current.clear();
  };

  const systemStreamDisplay = (): string =>
    systemStreamAssemblerRef.current.display();

  const showSystemStreamDisplay = (display: string): void => {
    if (!display) return;
    if (
      partialTrackerRef.current.replace(
        partialTrackerRef.current.request(),
        display
      )
    ) {
      setLivePartial(display);
      livePartialRef.current = display;
      upsertPartialSegment(display);
    }
  };

  const flushSystemStreamUtterance = (): void => {
    clearSystemStreamFlushTimer();
    systemSilenceGateRef.current.clear();
    commitSttStream("system");
    const text = systemStreamAssemblerRef.current.take();
    if (!text) return;
    setLivePartial("");
    livePartialRef.current = "";
    void applyTranscriptionRef.current(text);
  };

  const scheduleSystemStreamFlush = (): void => {
    clearSystemStreamFlushTimer();
    const gate = systemSilenceGateRef.current;
    const now = Date.now();
    const deadline = gate.noteActivity(now);
    const arm = (): void => {
      systemStreamFlushTimerRef.current = window.setTimeout(() => {
        systemStreamFlushTimerRef.current = null;
        if (gate.remainingMs(Date.now()) === null) return;
        if (!gate.isSatisfied(Date.now())) {
          arm();
          return;
        }
        flushSystemStreamUtterance();
      }, Math.max(0, deadline - Date.now()));
    };
    arm();
  };

  const handleSystemStreamInterim = (text: string): void => {
    const trimmed = text.trim();
    // Repeated identical interims during silence must not keep pushing the
    // quiet timer out; only new words reset it.
    if (!trimmed || !systemStreamAssemblerRef.current.setInterim(trimmed)) {
      return;
    }
    showSystemStreamDisplay(systemStreamDisplay());
    scheduleSystemStreamFlush();
  };

  const handleSystemStreamFinal = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    systemStreamAssemblerRef.current.addFinal(trimmed);
    showSystemStreamDisplay(systemStreamDisplay());
    scheduleSystemStreamFlush();
  };

  /** The durable queue. Built once; disposed on unmount. */
  const speechQueueRef = useRef<SpeechBlockQueue<Blob> | null>(null);
  const getSpeechQueue = () => {
    if (!speechQueueRef.current) {
      speechQueueRef.current = new SpeechBlockQueue<Blob>({
        transcribe: async (block) => {
          const { selected, providers } = sttConfigRef.current;
          if (!selected.provider) {
            throw new Error("No speech provider selected.");
          }
          const providerConfig = providers.find(
            (p) => p.id === selected.provider
          );
          if (!providerConfig) {
            throw new Error("Speech provider config not found.");
          }
          // R4: the queue's contract is "resolve with text, or throw to retry".
          // A typed `error` becomes a throw, so a provider that used to answer
          // with an error string is retried and then dead-lettered with its
          // audio intact instead of being shown as speech.
          const result = await withSttTimeout(
            fetchSTT({
              provider: providerConfig,
              selectedProvider: selected,
              audio: block.audio,
            })
          );
          if (result.status === "error") throw new Error(result.message);
          return result.status === "ok" ? result.text : "";
        },
        onText: async (text) => {
          if (!text.trim()) {
            setError("Received empty transcription");
            return;
          }
          await applyTranscriptionRef.current(text);
        },
        onError: (error) => {
          console.error("STT Error:", error);
          setError((error as Error)?.message || "Failed to transcribe audio");
          setIsPopoverOpen(true);
        },
        onDeadLetter: (block, error) => {
          // The block is retained in the queue's dead letters, and R3 gives that
          // audio somewhere durable: transcription can fail, the speech cannot
          // be lost.
          void (async () => {
            try {
              const store = await getTranscriptStore();
              const audio = new Uint8Array(await block.audio.arrayBuffer());
              await store.addDeadLetter({
                source: "system",
                audio,
                attempts: block.attempts,
                error: (error as Error)?.message ?? String(error),
                conversationId: conversation.id || null,
              });
            } catch (persistError) {
              console.warn("Could not persist dead-letter audio:", persistError);
            }
          })();
          setError(
            `Audio could not be transcribed after ${block.attempts} attempts: ` +
              `${(error as Error)?.message ?? String(error)}`
          );
          setIsPopoverOpen(true);
        },
        onOverflow: () => {
          setError("Speech queue is full; this utterance was not transcribed.");
        },
        onIdle: () => {
          sttInFlightRef.current = false;
          setIsProcessing(false);
          // The queue drained with a stop still pending: either the flushed
          // block was dead-lettered after retries (its audio is preserved in
          // the dead-letter store, but no text will ever land) or a stop was
          // requested with nothing left in flight. Whatever held text remains
          // must go out now â€” the session is over.
          if (stopRequestedRef.current) {
            stopRequestedRef.current = false;
            stopDeferredForSttRef.current = false;
            stopFlushSeenRef.current = false;
            const held = pendingSystemRef.current;
            pendingSystemRef.current = "";
            void stopAndSendRef.current?.(held, "system");
          }
        },
      });
    }
    return speechQueueRef.current;
  };

  // Disposed on unmount, and the capture token goes with it: a hook that
  // disappears must not leave the app believing Listen still owns the
  // microphone (Phase 4 R5).
  useEffect(
    () => () => {
      speechQueueRef.current?.dispose();
      resetSystemStreamState();
      captureOwnership.release(systemTokenRef.current);
      systemTokenRef.current = null;
    },
    []
  );

  // Handle single speech detection event (both VAD and continuous modes)
  // The speech event listeners register ONCE for the hook's lifetime.
  //
  // This effect used to re-run on `capturing`, the STT provider and
  // `conversation.messages.length`, and registered its listeners inside an
  // async setup whose cleanup read unlisten handles that were still
  // `undefined` whenever cleanup beat the await. Every such cycle stranded a
  // listener pair on the webview event bus FOREVER: React StrictMode
  // guarantees one leak per mount in dev, and every navigation remount adds
  // another. The room then processed each speech-detected event once per
  // leaked copy â€” the same utterance transcribed and sent to the model two,
  // three, N times (the reported duplicate/triplicate prompts, in one merged
  // payload in Manual and as separate prompts in Auto). The leaked partial
  // handlers also multiplied STT load until main-thread jank starved the AEC
  // reference delivery into burst-then-drain underruns and the honest
  // overload bypass. Handlers therefore read ONLY refs, and the disposed
  // flag self-unlistens a registration whose effect was torn down mid-await.
  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];

    const setupEventListener = async () => {
      try {
        // Listen for incremental audio chunks and update the live transcript as we go.
        const partialUnlisten = await listen(
          "speech-partial",
          async (event: { payload: string }) => {
            if (disposed) return;
            // Engine lifetime, not React state: the flush-on-stop utterance
            // arrives in the same window the state flips to false.
            if (!engineActiveRef.current) return;
            // Streaming mode: transcripts arrive as stt-stream-* TEXT events;
            // the batch audio round trip would duplicate them.
            if (streamingActiveRef.current) return;
            // Streaming-only provider with a failed/inactive session: no batch
            // fallback â€” the failure is reported, never uploaded.
            if (streamingProviderRef.current) return;
            const base64Audio = event.payload as string;
            try {
              const binaryString = atob(base64Audio);
              const bytes = new Uint8Array(binaryString.length);
              for (let i = 0; i < binaryString.length; i++) {
                bytes[i] = binaryString.charCodeAt(i);
              }
              const audioBlob = new Blob([bytes], { type: "audio/wav" });

              // Refs, not closure state: the provider can change while this
              // once-registered listener stays alive.
              const { selected, providers } = sttConfigRef.current;
              if (!selected.provider) return;
              const providerConfig = providers.find(
                (p) => p.id === selected.provider
              );
              if (!providerConfig) return;

              // Stamp the epoch BEFORE the STT round-trip: a final (or a
              // stop) landing during it must invalidate this result.
              const epoch = partialTrackerRef.current.request();

              // The abort controller lets a Stop press cancel the in-flight
              // upload instead of sharing bandwidth with the flush that is
              // about to race it.
              const controller = new AbortController();
              partialAbortRef.current = controller;

              // R4: a partial is best-effort. Only a real transcript is shown;
              // an error/empty/cancelled result is ignored here (the final block
              // path reports errors), so a provider hiccup can never inject error
              // text into the live transcript.
              const partial = await fetchSTT({
                provider: providerConfig,
                selectedProvider: selected,
                audio: audioBlob,
                signal: controller.signal,
              });
              partialAbortRef.current = null;

              if (partial.status === "ok" && partial.text.trim()) {
                // The partial is a DELTA (new audio since the previous one):
                // the tracker accumulates it, so the live text and the
                // transcript segment reflect the whole utterance so far.
                if (partialTrackerRef.current.apply(epoch, partial.text)) {
                  const accumulated = partialTrackerRef.current.current();
                  setLivePartial(accumulated);
                  livePartialRef.current = accumulated;
                  upsertPartialSegment(accumulated);
                }
              }
            } catch (err) {
              // Swallow partial errors so they don't interrupt the recording.
              console.warn("Partial STT failed:", err);
            }
          }
        );
        if (disposed) {
          // The effect was torn down while this registration was in flight;
          // unlisten immediately instead of stranding it on the event bus.
          partialUnlisten();
          return;
        }
        unlistens.push(partialUnlisten);

        const speechUnlisten = await listen("speech-detected", async (event) => {
          if (disposed) return;
          // Engine lifetime, not React state â€” see the partial listener.
          if (!engineActiveRef.current) {
            return;
          }
          // Streaming mode: the provider's finals arrive as stt-stream-final
          // text; the flushed batch audio would duplicate them. In streaming
          // mode the ONLY commit trigger is the 2 s transcript-silence gate
          // (scheduleSystemStreamFlush) or the user's Stop; a VAD boundary
          // must never send on its own.
          if (streamingActiveRef.current) return;
          // Streaming-only provider with a failed/inactive session: no batch
          // fallback â€” the failure is reported, never uploaded.
          if (streamingProviderRef.current) return;
          // Multiplicity probe: if a listener leak ever regresses, this logs
          // once per leaked copy per event and the count is visible directly.
          console.info("[listen] speech-detected delivered");
          // The stop fallback waits on this: a speech-detected enqueued while
          // a stop is pending is the engine's flush-on-stop utterance.
          if (stopRequestedRef.current) {
            stopFlushSeenRef.current = true;
          }

          let audioBlob: Blob;
          try {
            const base64Audio = event.payload as string;
            const binaryString = atob(base64Audio);
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            audioBlob = new Blob([bytes], { type: "audio/wav" });
          } catch (err) {
            console.warn("Discarding malformed speech payload:", err);
            return;
          }

          // Durable (Phase 4 R2). The block goes to the queue, which transcribes
          // it, retries on failure with capped backoff, and dead-letters it with
          // the audio intact rather than dropping it. The provider lookup and the
          // 30 s ceiling moved into the queue's transcribe step, so a retry reads
          // the *current* provider instead of a stale closure. `sttInFlightRef`
          // keeps a Stop deferred until the block lands, however many attempts
          // that takes.
          sttInFlightRef.current = true;
          setIsProcessing(true);
          // A stop press makes this block the flush-on-stop utterance: it
          // jumps ahead of every waiter so the LLM is asked as soon as its
          // STT lands.
          getSpeechQueue().enqueue("system", audioBlob, {
            front: stopRequestedRef.current,
          });
        });
        if (disposed) {
          speechUnlisten();
          return;
        }
        unlistens.push(speechUnlisten);

        // Event-driven stop resolution: the Rust side emits `capture-stopped`
        // once per capture loop exit (after any flush-on-stop utterance was
        // emitted). If a stop is still pending and no flushed utterance was
        // seen, the held text goes out IMMEDIATELY instead of waiting out the
        // 600 ms fallback timer â€” the timer below stays only as a backstop
        // for a backend that never emits the event.
        const stopAckUnlisten = await listen("capture-stopped", () => {
          if (disposed) return;
          if (
            stopRequestedRef.current &&
            !stopDeferredForSttRef.current &&
            !stopFlushSeenRef.current
          ) {
            stopRequestedRef.current = false;
            stopDeferredForSttRef.current = false;
            // Round model: flush BOTH channels' held text â€” stopAndSend
            // composes the one System block + one User block trip.
            const held = pendingSystemRef.current;
            pendingSystemRef.current = "";
            void stopAndSendRef.current?.(held, "system");
          }
          // Backend ended the capture while the UI still thinks it is running
          // (natural stream end, device loss, or an external stop): sync the
          // UI to stopped so the next Start can never hit "Capture already
          // running" against a capture the UI no longer shows.
          if (capturingRef.current && !stopRequestedRef.current) {
            console.warn(
              "[listen] backend capture stopped while UI was capturing â€” syncing stopped state"
            );
            capturingRef.current = false;
            setCapturing(false);
            setIsProcessing(false);
            setLivePartial("");
            livePartialRef.current = "";
            partialTrackerRef.current.stop();
            resetSystemStreamState();
            engineActiveRef.current = false;
            stopDeferredForSttRef.current = false;
            stopFlushSeenRef.current = false;
            if (micStreamingActiveRef.current) teardownMicStream();
            void stopReferenceTap();
          }
        });
        if (disposed) {
          stopAckUnlisten();
          return;
        }
        unlistens.push(stopAckUnlisten);

        // Tier 2 streaming STT: the Rust WebSocket session reports its
        // lifecycle, and its TEXT transcripts feed the exact same paths the
        // batch results use â€” partials through the epoch tracker, finals
        // through applyTranscription â€” with NO audio upload or fetchSTT.
        const statusUnlisten = await listen<{
          active: boolean;
          channel?: string;
          reason?: string;
        }>("stt-stream-status", (event) => {
          if (disposed) return;
          const channel = event.payload.channel ?? "system";
          if (channel === "microphone") {
            // The mic channel has its own lifecycle and must NEVER touch the
            // system stream. On failure the real reason is reported â€” there is
            // no batch fallback for a streaming provider.
            if (!event.payload.active && micStreamingActiveRef.current) {
              console.warn(
                "Microphone STT stream ended:",
                event.payload.reason ?? "session closed"
              );
              if (event.payload.reason) {
                setError(
                  `Microphone streaming transcription failed: ${event.payload.reason}`
                );
              }
              micPumpRef.current?.close();
              micPumpRef.current = null;
              micStreamingActiveRef.current = false;
            }
            return;
          }
          const wasActive = streamingActiveRef.current;
          streamingActiveRef.current = event.payload.active;
          setSttStreaming(event.payload.active);
          if (event.payload.active) {
            console.info("[listen] streaming STT active â€” live words incoming");
          } else if (wasActive) {
            // The system stream session ended (stop or failure): drop its
            // pending assembler and timer so a stale utterance can never
            // flush into a later batch result. A graceful stop folded its
            // held text before teardown; on failure the batch VAD path
            // re-transcribes the utterance.
            resetSystemStreamState();
            setLivePartial("");
            livePartialRef.current = "";
            if (event.payload.reason) {
              console.warn("STT stream ended:", event.payload.reason);
            }
          }
        });
        if (disposed) {
          statusUnlisten();
          return;
        }
        unlistens.push(statusUnlisten);

        const streamPartialUnlisten = await listen<{
          text: string;
          channel?: string;
        }>("stt-stream-partial", (event) => {
            if (disposed) return;
            const text = event.payload.text.trim();
            if (!text) return;
            // MIC INTERIMS: provisional UI ONLY â€” echo-stripped for display,
            // never accumulated into the utterance, never dispatched.
            if ((event.payload.channel ?? "system") === "microphone") {
              if (!micStreamEventAllowed()) return;
              handleMicInterim(text);
              return;
            }
            if (!streamingActiveRef.current) return;
            handleSystemStreamInterim(text);
          }
        );
        if (disposed) {
          streamPartialUnlisten();
          return;
        }
        unlistens.push(streamPartialUnlisten);

        const streamFinalUnlisten = await listen<{
          text: string;
          channel?: string;
        }>("stt-stream-final", (event) => {
            if (disposed) return;
            const finalText = event.payload.text.trim();
            if (!finalText) return;
            // MIC FINALS: one Deepgram utterance may produce several
            // cumulative segments â€” they assemble here and flush EXACTLY
            // ONCE (vad utterance end, or the quiet window below). The
            // flushed text goes through the normal mic pipeline unchanged.
            if ((event.payload.channel ?? "system") === "microphone") {
              if (!micStreamEventAllowed()) return;
              micAssemblerRef.current.addFinal(finalText);
              micInterimRawRef.current = "";
              showMicProvisional(micAssemblerRef.current.peek());
              scheduleMicFlush();
              return;
            }
            if (!streamingActiveRef.current) return;
            handleSystemStreamFinal(finalText);
          }
        );
        if (disposed) {
          streamFinalUnlisten();
          return;
        }
        unlistens.push(streamFinalUnlisten);
      } catch (err) {
        if (!disposed) setError("Failed to setup speech listener");
      }
    };

    void setupEventListener();

    return () => {
      disposed = true;
      unlistens.forEach((unlisten) => unlisten());
    };
  }, []);

  // Phase 4 R3: bring back the transcript of the session the app was killed in.
  //
  // Events are written as they happen and only become a saved conversation at
  // the end, so an interrupted session leaves ORPHANS - and they are the last
  // thing the user saw. They are restored oldest-first on mount, and the same
  // call runs retention, so nothing accumulates.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const store = await getTranscriptStore();
        await store.pruneOrphans();
        const orphans = await store.listRecentOrphans();
        if (cancelled || orphans.length === 0) return;
        // D1b: the thread is speech only. `ai_response` events stay persisted
        // (the conversation list is a projection of the event log), but they
        // must never enter the rendered transcript â€” and recovery is bounded
        // to the interrupted session, so orphans older than the restore
        // window stay in the store (until the 90-day prune) instead of
        // replaying into every reopen.
        const recoverable = orphans.filter(
          (event) =>
            event.kind !== "ai_response" &&
            event.created_at >= Date.now() - ORPHAN_RESTORE_WINDOW_MS
        );
        if (recoverable.length === 0) return;
        setTranscriptSegments((segments) => {
          // Never clobber a transcript that is already on screen.
          if (segments.length > 0) return segments;
          return recoverable.map((event) => ({
            id: `restored-${event.id}`,
            timestamp: 0,
            // Restored orphans form one historical round (round 0).
            roundId: 0,
            // R8: the row records the CHANNEL, and the real speaker label only
            // when one was actually stored. It used to derive a label from the
            // source, which is exactly the identity claim this item removes.
            source: event.source,
            speakerLabel: event.speaker_label,
            text: event.text,
            isPartial: false,
          }));
        });
      } catch (error) {
        console.warn("Could not restore the previous transcript:", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Quick actions management
  const saveQuickActions = useCallback((actions: string[]) => {
    void setSetting(SETTINGS_KEYS.QUICK_ACTIONS, actions);
  }, []);

  const addQuickAction = useCallback(
    (action: string) => {
      if (action && !quickActions.includes(action)) {
        const newActions = [...quickActions, action];
        setQuickActions(newActions);
        saveQuickActions(newActions);
      }
    },
    [quickActions, saveQuickActions]
  );

  const removeQuickAction = useCallback(
    (action: string) => {
      const newActions = quickActions.filter((a) => a !== action);
      setQuickActions(newActions);
      saveQuickActions(newActions);
    },
    [quickActions, saveQuickActions]
  );

  const handleQuickActionClick = async (action: string) => {
    setError("");
    // Typed input joins the transcript labeled "User".
    pushUserSegment(action);

    // System prompt is the SINGLE context source the dashboard controls
    // (the legacy SYSTEM_AUDIO_CONTEXT override is retired â€” see the other
    // Listen prompt sites).
    const baseSystemPrompt = systemPrompt || DEFAULT_SYSTEM_PROMPT;
    const effectiveSystemPrompt = composeListenPrompt(baseSystemPrompt, listenMode);

    // Include the most recent transcription in conversation history if it exists
    let updatedMessages = [...(conversation.messages ?? [])];

    if (lastTranscription && lastTranscription.trim()) {
      const lastMessage = updatedMessages[updatedMessages.length - 1];
      // Only add if it's not already the last message
      if (!lastMessage || lastMessage.content !== lastTranscription) {
        const timestamp = Date.now();
        const userMessage = {
          id: generateMessageId("user", timestamp),
          role: "user" as const,
          // The quick action is a typed user action â€” the stored message
          // carries the User label like every other Listen turn.
          content: modelSourceTag("microphone", lastTranscription),
          timestamp,
        };
        updatedMessages.push(userMessage);

        // Update conversation state with the latest transcription
        setConversation((prev) => ({
          ...prev,
          messages: [userMessage, ...(prev.messages ?? [])],
          updatedAt: timestamp,
          title: prev.title || generateConversationTitle(lastTranscription),
        }));
      }
    }

    // The stored messages go to the boundary as-is; it orders them once (R6).
    // D1 Gap 1: the quick action is a TYPED user action, not room audio, so it
    // is labelled `User: ...`. That matches what the transcript row already
    // shows â€” `pushUserSegment` stores typed input with `source: "microphone"`
    // one screen above â€” so the model and the thread now agree. It was sent
    // bare here, which let the model read a clicked chip as unattributed
    // speech.
    await processWithAI(
      action,
      effectiveSystemPrompt,
      updatedMessages,
      modelSourceTag("microphone", action),
      "microphone"
    );
  };

  // After each answer, ask the provider for a few conversation-specific
  // follow-ups. Failures are silent â€” the four fixed chips always remain.
  const generateFollowUps = useCallback(
    async (userText: string, assistantText: string, signal?: AbortSignal) => {
      if (!selectedAIProvider.provider) return;
      const provider = allAiProviders.find(
        (p) => p.id === selectedAIProvider.provider
      );
      if (!provider) return;

      try {
        let out = "";
        for await (const chunk of fetchAIResponse({
          provider,
          selectedProvider: selectedAIProvider,
          systemPrompt:
            "You suggest short follow-up prompts for an ongoing conversation. Reply with one suggestion per line, no numbering, no bullets, at most 8 words each.",
          history: [],
          userMessage: `Conversation excerpt:\nThem: ${userText}\nYou: ${assistantText}\n\nSuggest 3 follow-ups the user might ask next.`,
          // Abandoned with the turn it belongs to (R6), so a stopped answer does
          // not keep a request running behind it.
          signal,
        })) {
          out += chunk;
        }
        const suggestions = out
          .split("\n")
          .map((line) => line.replace(/^[-*â€¢\d.)\s]+/, "").trim())
          .filter((line) => line.length > 0 && line.length <= 60)
          .slice(0, 3);
        setSuggestedFollowUps(suggestions);
      } catch (err) {
        console.warn("Follow-up suggestions failed:", err);
      }
    },
    [selectedAIProvider, allAiProviders]
  );

  // AI Processing function
  const processWithAI = useCallback(
    async (
      transcription: string,
      prompt: string,
      priorMessages: ChatMessage[],
      /**
       * What the model is asked with for the CURRENT turn when it must differ
       * from what is stored. The source tag ("User: ..."/"System: ...")
       * belongs here.
       */
      modelInput?: string,
      /**
       * The capture channel this turn's words came from. DECISION CHANGE
       * (2026-11-18, user instruction "make sure llm gets the user and system
       * labels right every time"): the stored conversation message now carries
       * the channel label, because the model reads PRIOR turns as history and
       * unlabelled history collapsed both channels into one speaker â€” the
       * exact "no user label" report. R8's prompt-only rule survives for what
       * it was protecting: the transcript EVENTS store (kind=final rows) keeps
       * its own channel-truth source column and never sees the tag.
       */
      source: TranscriptSource = "system",
      /**
       * Verbatim stored content for composite turns (the round trip carries a
       * labelled System block AND a labelled User block â€” `modelSourceTag`
       * only prefixes one channel, so the composite brings its own labels).
       */
      storedContent?: string
    ) => {
      // R6: one in-flight turn per session. `begin()` supersedes (and cancels) a
      // turn that is still streaming, so two answers can no longer interleave;
      // its signal is what Stop aborts, and `mayPublish` is what refuses a
      // partial answer.
      const turn = getAiTurns().begin();
      // A trip to the model CLOSES the current round: every utterance that
      // lands from now on belongs to the next one, so the thread shows each
      // turn in its own block pair. (The trigger utterance was stamped
      // before this, so it stays in the round it belongs to.)
      roundRef.current += 1;

      try {
        setIsAIProcessing(true);
        setLastAIResponse("");
        setError("");

        let fullResponse = "";

        if (!selectedAIProvider.provider) {
          setError("No AI provider selected.");
          return;
        }

        const provider = allAiProviders.find(
          (p) => p.id === selectedAIProvider.provider
        );
        if (!provider) {
          setError("AI provider config not found.");
          return;
        }

        // Capture the current pending screenshots (if any) and clear them so they are
        // only attached to the next call. D11: the whole accumulated batch goes â€”
        // Ask sends every attached file, and Listen now does the same.
        const screenshotsForThisCall = pendingScreenshotsRef.current;
        pendingScreenshotsRef.current = [];
        setPendingScreenshots([]);

        // OCR01: consume the pending screen OCR text on the same lifecycle as
        // screenshots, and attach it to the model prompt like a .txt file
        // without replacing or merging the User/System transcript blocks.
        const screenOcrForThisCall = pendingScreenOcrRef.current;
        pendingScreenOcrRef.current = null;
        setPendingScreenOcr(null);

        // Library knowledge rides on top of the system prompt for this call only.
        const knowledge = knowledgeFileRef.current;
        let promptWithKnowledge = knowledge
          ? `${prompt}\n\nKnowledge from "${knowledge.name}":\n${knowledge.text}`
          : prompt;
        if (screenOcrForThisCall) {
          promptWithKnowledge = appendScreenOcrToListenPrompt(
            promptWithKnowledge,
            screenOcrForThisCall
          );
        }

        // R6: order once, at the boundary. The session stores messages
        // newest-first (and the quick-action path pushes onto the end of that
        // array), so project them from their timestamps here - the same order a
        // reload produces (`chat-history.action.ts` reads ORDER BY timestamp ASC).
        const history = chronological(priorMessages).map(({ role, content }) => ({
          role,
          content,
        }));

        try {
          for await (const chunk of fetchAIResponse({
            provider,
            selectedProvider: selectedAIProvider,
            systemPrompt: promptWithKnowledge,
            history,
            userMessage: modelInput ?? transcription,
            imagesBase64: screenshotsForThisCall,
            // The signal Stop aborts. Without it the request kept streaming and
            // Stop was a no-op for anything already in flight (R6).
            signal: turn.signal,
          })) {
            // A superseded or stopped turn must not keep writing into the UI.
            if (!turn.isCurrent()) break;
            fullResponse += chunk;
            setLastAIResponse((prev) => prev + chunk);
          }
        } catch (aiError: any) {
          // An aborted turn is not an error to show: stopping is a user action.
          if (!turn.isCurrent()) return;
          setError(aiError.message || "Failed to get AI response");
        }

        // R6: never record a partial answer. A stopped or superseded turn has no
        // answer to publish, and this is exactly where the old code wrote one.
        if (!getAiTurns().mayPublish(turn)) return;

        if (fullResponse) {
          const timestamp = Date.now();
          setConversation((prev) => ({
            ...prev,
            messages: [
              {
                id: generateMessageId("user", timestamp),
                role: "user" as const,
                // The stored message carries the channel label ("User: ..."/
                // "System: ..."): the model reads prior turns as HISTORY, and
                // unlabelled history is exactly how the user's words ended up
                // inside the System stream (decision change, 2026-11-18). The
                // transcript EVENTS store keeps its plain channel-truth text.
                // Composite round trips bring both labels verbatim.
                content: storedContent ?? modelSourceTag(source, transcription),
                timestamp,
              },
              {
                id: generateMessageId("assistant", timestamp + 1),
                role: "assistant" as const,
                content: fullResponse,
                timestamp: timestamp + 1,
              },
              ...prev.messages,
            ],
            updatedAt: timestamp,
            title: prev.title || generateConversationTitle(transcription),
          }));
          void generateFollowUps(transcription, fullResponse, turn.signal);
          // Phase 4 R3: the answer is an event too - the conversation list is a
          // projection of the event log, and this is what makes a reloaded
          // session show its answers even before the conversation is saved.
          void (async () => {
            try {
              await ensureConversationPersisted(transcription);
              const store = await getTranscriptStore();
              await store.addEvent({
                source: "system",
                kind: "ai_response",
                text: fullResponse,
                conversationId: conversation.id || null,
              });
            } catch (persistError) {
              console.warn("Could not persist AI response event:", persistError);
            }
          })();
        }
      } catch (err) {
        if (turn.isCurrent()) setError("Failed to get AI response");
      } finally {
        // Only the current turn may clear the processing state: a superseded
        // turn finishing must not switch off the newer turn's spinner.
        const wasCurrent = turn.isCurrent();
        getAiTurns().finish(turn.id);
        if (wasCurrent) {
          setIsAIProcessing(false);
        }
        // No auto-restart - user manually controls when to start next recording
      }
    },
    [
      selectedAIProvider,
      allAiProviders,
      conversation.messages,
      conversation.id,
      generateFollowUps,
    ]
  );

  // Stop the capture engine without tearing the session down, then send what
  // was collected. Used by the spacebar / Stop button in Manual and
  // "Auto Â· On questions", and by the deferred in-flight stop. It never closes
  // the popover and never clears the conversation â€” that full teardown is
  // `stopCapture`, which belongs to Auto's Stop button.
  const stopAndSend = useCallback(
    async (text: string, source: TranscriptSource) => {
      // LIVE MIC: any assembled-but-unflushed words ride this round. The
      // hold keeps them in the User block of the composite below instead of
      // opening a second trip. The mic channel then closes with the capture.
      if (micStreamingActiveRef.current) {
        flushMicUtterance(true);
        teardownMicStream();
      }
      resetSystemStreamState();
      // Round model: the triggering utterance folds into ITS channel's
      // accumulator, and ONE trip carries both blocks â€” `System: <room>` and
      // `User: <user>` â€” however long the pause between them was. A block is
      // omitted when its channel said nothing this round.
      if (source === "system") {
        pendingSystemRef.current = pendingSystemRef.current
          ? `${pendingSystemRef.current} ${text}`.trim()
          : text.trim();
      } else {
        pendingUserRef.current = pendingUserRef.current
          ? `${pendingUserRef.current} ${text}`.trim()
          : text.trim();
      }
      // Streaming mode: the WS teardown at engine-stop means the provider's
      // final for the unfinalized tail will never arrive â€” fold the live
      // tail (room audio) into the system block instead of losing it.
      if (streamingActiveRef.current) {
        const tail = partialTrackerRef.current.current().trim();
        if (tail && !pendingSystemRef.current.includes(tail)) {
          pendingSystemRef.current = pendingSystemRef.current
            ? `${pendingSystemRef.current} ${tail}`.trim()
            : tail;
        }
      }
      const systemText = pendingSystemRef.current.trim();
      const userText = pendingUserRef.current.trim();
      pendingSystemRef.current = "";
      pendingUserRef.current = "";
      if (!systemText && !userText) {
        // Nothing was said in this round â€” still stop the engine cleanly.
        await stopReferenceTap();
        try {
          await invoke<string>("stop_system_audio_capture");
        } catch (err) {
          console.error("Failed to stop capture:", err);
        }
        engineActiveRef.current = false;
        capturingRef.current = false;
        partialTrackerRef.current.stop();
        stopRequestedRef.current = false;
        stopDeferredForSttRef.current = false;
        setCapturing(false);
        setIsProcessing(false);
        setLivePartial("");
        livePartialRef.current = "";
        return;
      }
      // The plain text the turn is ABOUT (titles, follow-ups): both blocks in
      // speech order. The labelled composite is what the model receives and
      // what gets stored (see storedContent below).
      const roundText = [systemText, userText].filter(Boolean).join(" ");
      await stopReferenceTap();
      try {
        await invoke<string>("stop_system_audio_capture");
      } catch (err) {
        console.error("Failed to stop capture:", err);
      }
      // The engine is stopped (and has flushed); events after this point are
      // stale by definition.
      engineActiveRef.current = false;
      capturingRef.current = false;
      partialTrackerRef.current.stop();
      stopRequestedRef.current = false;
      stopDeferredForSttRef.current = false;
      stopFlushSeenRef.current = false;

      setCapturing(false);
      setIsProcessing(false);
      setLivePartial("");
      livePartialRef.current = "";

      const outbound = roundText.trim();
      if (!outbound) return;
      // The labelled round trip: one System block and/or one User block.
      const composite = [
        systemText ? `System: ${systemText}` : "",
        userText ? `User: ${userText}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      // System prompt is the SINGLE context source the dashboard controls.
      // The legacy SYSTEM_AUDIO_CONTEXT override is retired: its UI no longer
      // exists, so a stale stored value could silently replace every prompt
      // edit with old, invisible text.
      const baseSystemPrompt = systemPrompt || DEFAULT_SYSTEM_PROMPT;
      const effectiveSystemPrompt = composeListenPrompt(
        baseSystemPrompt,
        listenModeRef.current
      );

      // ROUND MODEL: one trip carries both blocks, each with its own channel
      // label â€” never one label for a mixed blob. The stored message is the
      // same composite (verbatim), so the model's history keeps the identity
      // of both channels for every later turn.
      await processWithAI(
        outbound,
        effectiveSystemPrompt,
        conversation.messages ?? [],
        composite,
        source,
        composite
      );
    },
    [systemPrompt, conversation.messages, processWithAI, stopReferenceTap]
  );

  // A finalized microphone utterance. It is shown in the transcript under the
  // "User" label and then sent to the AI through exactly the same policy the
  // system-audio path uses, so all three capture behaviours behave identically
  // whichever source the words came from.
  //
  // This used to be `pushUserSegment` on its own, which only appended the label
  // to the transcript. The mic audio was captured, transcribed and displayed,
  // but never reached the model â€” and because the transcript is React state that
  // is not persisted, the words vanished when capture stopped.
  //
  // Declared after `processWithAI` and `stopAndSend` on purpose: the dependency
  // array below is evaluated during render, so referencing them any earlier would
  // hit the temporal dead zone.
  const submitUserUtterance = useCallback(
    async (text: string) => {
      const transcript = text.trim();
      if (!transcript) return;

      // SUB-SEGMENT ECHO CANCELLATION (user spec): the mic always hears some
      // room audio, so its transcript is stripped against the room's words â€”
      // finals AND the live partial â€” BEFORE anything is displayed. The
      // shared `ingestMicTranscript` is the ONE implementation (the WS final
      // path uses it too), preserving casing and recording the mic-confirm
      // retag when the match was the room's live partial.
      const kept = ingestMicTranscript(transcript);
      if (!kept) return;

      // D1 Gap 2: the microphone path. Passing `source: "microphone"` is
      // what keeps "Auto Â· On questions" from answering the user's own
      // words â€” the gate holds every mic utterance regardless of shape.
      const plan = planUtterance(
        captureBehaviorRef.current,
        kept,
        pendingUserRef.current,
        stopRequestedRef.current,
        "microphone"
      );
      stopRequestedRef.current = false;
      pendingUserRef.current = plan.pending;

      if (plan.kind === "hold") return;

      if (plan.kind === "stop-and-send") {
        await stopAndSend(plan.text, "microphone");
        return;
      }

      // The model's source tag is applied at the processWithAI call below;
      // the stored record carries the same label (see processWithAI).
      // System prompt is the SINGLE context source the dashboard controls.
      // The legacy SYSTEM_AUDIO_CONTEXT override is retired: its UI no longer
      // exists, so a stale stored value could silently replace every prompt
      // edit with old, invisible text.
      const baseSystemPrompt = systemPrompt || DEFAULT_SYSTEM_PROMPT;
      const effectiveSystemPrompt = composeListenPrompt(
        baseSystemPrompt,
        listenModeRef.current
      );

      await processWithAI(
        plan.text,
        effectiveSystemPrompt,
        conversation.messages ?? [],
        modelSourceTag("microphone", plan.text),
        "microphone"
      );
    },
    [
      conversation.messages,
      processWithAI,
      stopAndSend,
      systemPrompt,
    ]
  );

  // Registered-once listeners read the live handles through refs.
  useEffect(() => {
    submitUtteranceRef.current = submitUserUtterance;
  }, [submitUserUtterance]);

  const startCapture = useCallback(async () => {
    if (startingRef.current || capturingRef.current) return;
    startingRef.current = true;
    let backendStarted = false;
    try {
      setError("");

      const hasAccess = await invoke<boolean>("check_system_audio_access");
      if (!hasAccess) {
        setSetupRequired(true);
        setIsPopoverOpen(true);
        return;
      }

      // Set up conversation
      const conversationId = generateConversationId("sysaudio");
      persistedConversationIdRef.current = null;
      setConversation({
        id: conversationId,
        title: "",
        messages: [],
        createdAt: 0,
        updatedAt: 0,
      });

      setIsPopoverOpen(true);
      setLivePartial("");
      livePartialRef.current = "";
      resetSystemStreamState();
      setTranscriptSegments([]);
      pendingSystemRef.current = "";
      pendingUserRef.current = "";
      stopRequestedRef.current = false;
      stopDeferredForSttRef.current = false;
      stopFlushSeenRef.current = false;
      micConfirmedRef.current = null;
      roundRef.current = 1;
      sessionStartRef.current = Date.now();

      // Manual and Auto both start capturing audio immediately. Manual used
      // to arm first and wait for a separate Space/button press, which read
      // as dead (button clicked, nothing happens) and made `capturing` claim
      // audio was flowing while nothing was being captured.

      // Stop any existing capture
      await stopReferenceTap();
      await invoke<string>("stop_system_audio_capture");

      const deviceId =
        selectedAudioDevices.output?.id &&
        selectedAudioDevices.output.id !== "default"
          ? selectedAudioDevices.output.id
          : null;

      // Start capture with the VAD config. `enabled` is forced on: the loop
      // type is fixed when the Rust task spawns, and every session runs the
      // VAD loop so the listening-bar behavior can change mid-session without
      // restarting capture.
      await invoke<string>("start_system_audio_capture", {
        vadConfig: currentSpawnVadConfig(),
        deviceId: deviceId,
      });
      backendStarted = true;
      await startReferenceTap();
      // Open the streaming sessions (system + independent microphone channel)
      // for a streaming provider. Streaming providers never fall back to batch;
      // a missing/invalid streaming config is reported as an error. Groq and
      // custom batch providers resolve no stream config and keep the batch path.
      await configureStreamingSessions();
      // The engine may emit events from this point on; the listeners gate on
      // the engine lifetime, not on the React state that flips a render later.
      engineActiveRef.current = true;
      partialTrackerRef.current.stop();
      stopRequestedRef.current = false;
      stopDeferredForSttRef.current = false;
      stopFlushSeenRef.current = false;
      capturingRef.current = true;
      setCapturing(true);
    } catch (err) {
      if (backendStarted) {
        try {
          await stopReferenceTap();
          await invoke<string>("stop_system_audio_capture");
        } catch (cleanupErr) {
          console.warn("Failed to release partially-started capture:", cleanupErr);
        }
        engineActiveRef.current = false;
        capturingRef.current = false;
      }
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(errorMessage);
      setIsPopoverOpen(true);
    } finally {
      startingRef.current = false;
    }
  }, [vadConfig, selectedAudioDevices.output?.id, startReferenceTap, stopReferenceTap]);

  // Start the VAD engine inside a session that is already on screen: no
  // conversation reset, no transcript wipe, no stop-then-start. Called only
  // from explicit gestures: the Start button, the spacebar in Manual /
  // "Auto Â· On questions", and the global hotkey.
  const startSessionCapture = useCallback(async () => {
    if (startingRef.current || capturingRef.current) return;
    startingRef.current = true;
    let backendStarted = false;
    try {
      setError("");

      const hasAccess = await invoke<boolean>("check_system_audio_access");
      if (!hasAccess) {
        setSetupRequired(true);
        setIsPopoverOpen(true);
        return;
      }

      setIsPopoverOpen(true);
      setLivePartial("");
      livePartialRef.current = "";
      resetSystemStreamState();
      sessionStartRef.current = Date.now();
      // ROUND BOUNDARY: Stop â†’ Start begins a new round. The previous turn's
      // blocks stay on screen (frozen); everything captured from here stacks
      // into the next pair.
      roundRef.current += 1;

      const deviceId =
        selectedAudioDevices.output?.id &&
        selectedAudioDevices.output.id !== "default"
          ? selectedAudioDevices.output.id
          : null;

      // A stopped UI must not inherit a backend capture left over from a
      // deferred/interrupted stop; release it before starting a fresh task.
      stopRequestedRef.current = false;
      stopDeferredForSttRef.current = false;
      stopFlushSeenRef.current = false;
      await releaseStaleBackendCapture();

      await invoke<string>("start_system_audio_capture", {
        vadConfig: currentSpawnVadConfig(),
        deviceId: deviceId,
      });
      backendStarted = true;
      await startReferenceTap();
      // Open the streaming sessions (system + independent microphone channel)
      // for a streaming provider. Streaming providers never fall back to batch;
      // a missing/invalid streaming config is reported as an error. Groq and
      // custom batch providers resolve no stream config and keep the batch path.
      await configureStreamingSessions();
      // The engine may emit events from this point on; the listeners gate on
      // the engine lifetime, not on the React state that flips a render later.
      engineActiveRef.current = true;
      partialTrackerRef.current.stop();
      stopRequestedRef.current = false;
      stopDeferredForSttRef.current = false;
      stopFlushSeenRef.current = false;
      capturingRef.current = true;
      setCapturing(true);
    } catch (err) {
      if (backendStarted) {
        try {
          await stopReferenceTap();
          await invoke<string>("stop_system_audio_capture");
        } catch (cleanupErr) {
          console.warn("Failed to release partially-started capture:", cleanupErr);
        }
        engineActiveRef.current = false;
        capturingRef.current = false;
      }
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(errorMessage);
      setIsPopoverOpen(true);
    } finally {
      startingRef.current = false;
    }
  }, [
    vadConfig,
    selectedAudioDevices.output?.id,
    startReferenceTap,
    stopReferenceTap,
    releaseStaleBackendCapture,
  ]);

  const stopCapture = useCallback(async () => {
    try {
      // Stop anything still streaming mid-answer. This used to abort a
      // controller whose signal never reached the request, so Stop was a no-op
      // for anything already in flight (R6).
      getAiTurns().cancel();
      // Full teardown: no dispatch happens after a cancel, so the live mic
      // channel closes and its unflushed assembly is discarded.
      if (micStreamingActiveRef.current) {
        teardownMicStream();
      }

      // Stop the audio capture
      await stopReferenceTap();
      await invoke<string>("stop_system_audio_capture");
      engineActiveRef.current = false;
      capturingRef.current = false;
      partialTrackerRef.current.stop();
      stopRequestedRef.current = false;
      stopDeferredForSttRef.current = false;
      stopFlushSeenRef.current = false;

      // Reset ALL states
      setCapturing(false);
      setIsProcessing(false);
      setIsAIProcessing(false);
      setLastTranscription("");
      setLastAIResponse("");
      setError("");
      setIsPopoverOpen(false);
      setLivePartial("");
      livePartialRef.current = "";
      resetSystemStreamState();
      pendingSystemRef.current = "";
      pendingUserRef.current = "";
      stopRequestedRef.current = false;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Failed to stop capture: ${errorMessage}`);
      console.error("Stop capture error:", err);
    }
  }, [stopReferenceTap]);

  // Spacebar / Stop in Manual and "Auto Â· On questions".
  //
  // The engine now FLUSHES an in-flight utterance when it is stopped (the
  // Rust VAD emits the buffered speech as a final instead of dropping it),
  // so the stop sequence is: freeze partials, request the stop, stop the
  // engine, and let the flushed final ride the normal queue â€” the deferred
  // stop policy sends held text + flushed text exactly once. The fallback
  // covers the case where the VAD was NOT mid-utterance: no flush will ever
  // arrive, so the held text is sent directly instead of stranding.
  const manualStopAndSend = useCallback(async () => {
    if (!capturingRef.current || startingRef.current) return;
    startingRef.current = true;
    const deferredForStt = sttInFlightRef.current;
    try {
      // Freeze partials FIRST: from here every partial response describes
      // audio the engine is about to flush as a final, so applying one would
      // resurface words the final will also carry. Streaming mode: the WS is
      // torn down at stop, so fold the live tail into the held text instead.
      if (streamingActiveRef.current) {
        const tail = partialTrackerRef.current.current();
        if (tail.trim()) {
          pendingSystemRef.current = pendingSystemRef.current
            ? `${pendingSystemRef.current} ${tail}`
            : tail;
        }
      }
      partialTrackerRef.current.stop();
      resetSystemStreamState();
      // Cancel the in-flight delta-partial upload: its audio is flushed as a
      // final anyway, and aborting frees the connection for the flush.
      partialAbortRef.current?.abort();
      partialAbortRef.current = null;
      setLivePartial("");
      livePartialRef.current = "";
      stopRequestedRef.current = true;
      stopFlushSeenRef.current = false;
      stopDeferredForSttRef.current = deferredForStt;

      // LIVE MIC: flush assembled words into the round composite (held, not
      // dispatched) and close the mic channel with the capture.
      if (micStreamingActiveRef.current) {
        flushMicUtterance(true);
        teardownMicStream();
      }

      // Stop the engine IMMEDIATELY in both cases. When a final is mid-STT we
      // still release the backend capture here; the deferred send waits for
      // that final (stopDeferredForSttRef) instead of leaving the backend
      // capturing while the UI already shows stopped â€” the old desync that
      // made the next Start fail with "Capture already running".
      await stopReferenceTap();
      try {
        await invoke<string>("stop_system_audio_capture");
      } catch (err) {
        console.error("Failed to stop capture:", err);
      }
      capturingRef.current = false;
      setCapturing(false);
      setIsProcessing(false);

      if (!deferredForStt) {
        // Grace window for the flushed final to arrive. If none did, the VAD
        // was not mid-utterance and nothing more will come: send the held text.
        window.setTimeout(() => {
          if (stopRequestedRef.current && !stopFlushSeenRef.current) {
            stopRequestedRef.current = false;
            stopDeferredForSttRef.current = false;
            stopFlushSeenRef.current = false;
            const held = pendingSystemRef.current;
            pendingSystemRef.current = "";
            void stopAndSendRef.current?.(held, "system");
          }
        }, 600);
      }
    } finally {
      startingRef.current = false;
    }
  }, [stopAndSend, stopReferenceTap]);

  const handleSetup = useCallback(async () => {
    try {
      const platform = (navigator.platform || navigator.userAgent || "").toLowerCase();

      if (platform.includes("mac") || platform.includes("win")) {
        await invoke("request_system_audio_access");
      }

      // Delay to give the user time to grant permissions in the system dialog.
      await new Promise((resolve) => setTimeout(resolve, 3000));

      const hasAccess = await invoke<boolean>("check_system_audio_access");
      if (hasAccess) {
        setSetupRequired(false);
        await startCapture();
      } else {
        setSetupRequired(true);
        setError("Permission not granted. Please try the manual steps.");
      }
    } catch (err) {
      setError("Failed to request access. Please try the manual steps below.");
      setSetupRequired(true);
    }
  }, [startCapture]);

  // The panel is always expanded, so "popover open" is only a UI hint now â€”
  // it drives the answer/error sections, never the window geometry. The
  // auto-resize that used to live here is gone: the footer's size presets are
  // the single authority over window size.
  useEffect(() => {
    setIsPopoverOpen(
      capturing || setupRequired || isAIProcessing || !!lastAIResponse || !!error
    );
  }, [capturing, setupRequired, isAIProcessing, lastAIResponse, error]);

  // The global hotkey is the same Start/Stop toggle as the button and the
  // spacebar â€” the non-wiping start and the stop-and-send â€” so the hotkey no
  // longer throws away the conversation on screen. The full reset stays behind
  // the separately labelled "New" button. Reading `capturingRef` instead of
  // the closed-over `capturing` is what keeps a start from being unreachable
  // without `capturing` in the dependency list.
  useEffect(() => {
    globalShortcuts.registerSystemAudioCallback(async () => {
      if (capturingRef.current) {
        await manualStopAndSend();
      } else {
        await startSessionCapture();
      }
    });
  }, [manualStopAndSend, startSessionCapture]);

  useEffect(() => {
    return () => {
      getAiTurns().cancel();
      void stopReferenceTap();
      invoke("stop_system_audio_capture").catch(() => {});
    };
  }, [stopReferenceTap]);

  // Debounced save (Phase 4 R9): coalescing, and it never drops the newest state.
  useEffect(() => {
    if (
      !conversation.id ||
      conversation.updatedAt === 0 ||
      (conversation.messages?.length ?? 0) === 0
    ) {
      return;
    }
    getPendingSave().schedule(conversation);
  }, [
    conversation.messages?.length ?? 0,
    conversation.title,
    conversation.id,
    conversation.updatedAt,
  ]);

  // Unmount: write what is still pending. Clearing the timer (the old behaviour)
  // silently discarded the last change before teardown.
  useEffect(
    () => () => {
      void getPendingSave().flush();
    },
    []
  );

  const startNewConversation = useCallback(() => {
    persistedConversationIdRef.current = null;
    setConversation({
      id: generateConversationId("sysaudio"),
      title: "",
      messages: [],
      createdAt: 0,
      updatedAt: 0,
    });
    setLastTranscription("");
    setLastAIResponse("");
    setError("");
    setSetupRequired(false);
    setIsProcessing(false);
    setIsAIProcessing(false);
    setIsPopoverOpen(false);
    setLivePartial("");    setSuggestedFollowUps([]);
    // D1b: a new conversation starts from an empty thread â€” the same wipe
    // `startCapture` performs. Without this the previous transcript stayed on
    // screen behind the new conversation.
    setTranscriptSegments([]);
  }, []);

  // Load an existing conversation from history into the listen panel. Used by the
  // conversation sidebar so the user can pick up a previous session.
  const loadConversation = useCallback(async (conversationId: string) => {
    try {
      const parsed = await getConversationById(conversationId);
      if (!parsed || !parsed.id) return;

      const messages = parsed.messages ?? [];
      setConversation({ ...parsed, messages });
      // Restore the last visible user message and assistant response so the panel
      // immediately shows context without requiring a new recording.
      const lastUser = messages.find((m) => m.role === "user");
      const lastAssistant = [...messages]
        .reverse()
        .find((m) => m.role === "assistant");
      setLastTranscription(lastUser?.content ?? "");
      setLastAIResponse(lastAssistant?.content ?? "");
      setLivePartial("");      setError("");
    } catch (err) {
      console.error("Failed to load conversation:", err);
    }
  }, []);

  const setListenModeValue = useCallback((mode: ListenMode) => {
    setListenMode(mode);
    listenModeRef.current = mode;
    void setSetting(SETTINGS_KEYS.LISTEN_MODE, mode);
  }, []);

  // Update VAD configuration
  const updateVadConfiguration = useCallback(async (config: VadConfig) => {
    try {
      setVadConfig(config);
      // Writes the Rust settings store and the Rust engine together â€” see the
      // module for why both are needed.
      await persistVadConfig(config);
    } catch (error) {
      console.error("Failed to update VAD config:", error);
    }
  }, []);

  // The listening bar's three-way mode. The capture engine is deliberately
  // never touched here: a session that is already capturing keeps capturing,
  // uninterrupted, and the mode only changes how its utterances reach the AI.
  // Whether Auto should be listening is decided in one place â€” the autostart
  // effect below â€” so an idle switch into Auto is not a special case.
  const setCaptureBehavior = useCallback(
    (behavior: CaptureBehavior) => {
      setCaptureBehaviorState(behavior);
      captureBehaviorRef.current = behavior;
      void setSetting(SETTINGS_KEYS.CAPTURE_BEHAVIOR, behavior);
    },
    []
  );

  // Capture never starts on its own (Phase 4 R7, owner decision 2026-09-30,
  // issue #12). This used to be an Auto-mode autostart effect; the owner chose
  // the explicit model, so Listen runs only from the Start button, the
  // spacebar (Manual / "Auto Â· On questions"), the global hotkey, or
  // push-to-talk. `scripts/mic-consent-check.ts` fails if an autostart effect
  // returns here.

  // Keyboard arrow key support for scrolling (local shortcut)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isPopoverOpen) return;

      const scrollElement = scrollAreaRef.current?.querySelector(
        "[data-radix-scroll-area-viewport]"
      ) as HTMLElement;

      if (!scrollElement) return;

      const scrollAmount = 100; // pixels to scroll

      if (e.key === "ArrowDown") {
        e.preventDefault();
        scrollElement.scrollBy({ top: scrollAmount, behavior: "smooth" });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        scrollElement.scrollBy({ top: -scrollAmount, behavior: "smooth" });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPopoverOpen]);

  // Spacebar owns capture start/stop in Manual and "Auto Â· On questions".
  //
  // Registered in the capture phase on purpose: a focused button â€” the mode
  // trigger in the listening bar, the history button, the quick-action chips,
  // the size and hide controls â€” activates on Space natively, and no bubble
  // phase React handler can pre-empt that. Swallowing the key here stops it
  // doubling as a click without taking any of those controls out of the tab
  // order. Typing is untouched: text fields return before the event is
  // modified, so the Ask composer and every other input keep Space. Enter and
  // Escape are not bound.
  useEffect(() => {
    panelActiveRef.current = active;
  }, [active]);

  useEffect(() => {
    const TEXT_FIELD_TAGS = ["INPUT", "TEXTAREA", "SELECT"];

    const isTextTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      if (TEXT_FIELD_TAGS.includes(target.tagName)) return true;
      const role = target.getAttribute("role");
      return (
        target.isContentEditable ||
        role === "textbox" ||
        role === "searchbox"
      );
    };

    const handleCaptureSpace = (e: KeyboardEvent) => {
      if (e.key !== " ") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTextTarget(e.target)) return;

      // Space is scoped to the Listen panel. The Ask panel binds the same key
      // for push-to-talk, so returning before preventDefault leaves it for that
      // handler instead of starting a system-audio capture from the Ask tab.
      if (!panelActiveRef.current) return;

      // Swallow the key for whatever has focus, then act.
      e.preventDefault();
      e.stopPropagation();

      if (e.repeat) return;

      const behavior = captureBehaviorRef.current;
      if (behavior !== "manual" && behavior !== "questions") return;

      if (capturingRef.current) {
        void manualStopAndSend();
      } else {
        void startSessionCapture();
      }
    };

    window.addEventListener("keydown", handleCaptureSpace, true);
    return () =>
      window.removeEventListener("keydown", handleCaptureSpace, true);
  }, [manualStopAndSend, startSessionCapture]);

  return {
    capturing,
    sttStreaming,
    // Live mic streaming: the Listen room wires this into ListenUserMic
    // (frame feed + utterance boundary) and renders the stripped provisional
    // text. `enabled` means the selected provider is streaming-only, so the
    // microphone frames belong to the WebSocket and never to the batch queue.
    micProvisional,
    micStream: {
      enabled: streamingProviderSelected,
      onMicFrame: (frame: Float32Array) => {
        micPumpRef.current?.push(frame);
      },
      onUtteranceEnd: () => {
        // Streaming mic: the browser VAD boundary is NOT a commit trigger.
        // The only Auto trigger is the 2 s transcript-silence gate; Manual
        // commits only on the user's Stop click. The VAD boundary only feeds
        // the batch queue for batch providers (Groq / custom batch).
        if (micStreamingActiveRef.current) return;
        flushMicUtterance(false);
      },
      onAecActiveChange: (active: boolean) => {
        if (active) {
          // GTCRN confirmed healthy again (e.g. the next mic session) â€”
          // resume streaming if the mic is on and a provider supports it.
          if (
            micWithSystemRef.current &&
            micStreamProviderIdRef.current &&
            !micStreamingActiveRef.current
          ) {
            void startMicStream(micStreamProviderIdRef.current);
          }
        } else if (micStreamingActiveRef.current) {
          // OPTION A: GTCRN is gone. Suspend the mic stream; do not upload the
          // utterance anywhere else â€” streaming providers have no batch path.
          console.warn("[listen] GTCRN inactive; suspending mic streaming");
          teardownMicStream();
        }
      },
    },
    isProcessing,
    isAIProcessing,
    lastTranscription,
    lastAIResponse,
    error,
    setupRequired,
    startCapture,
    stopCapture,
    // Non-wiping start used by the spacebar and the Start button
    startSessionCapture,
    handleSetup,
    isPopoverOpen,
    setIsPopoverOpen,
    // Conversation management
    conversation,
    setConversation,
    // AI processing
    processWithAI,
    startNewConversation,
    loadConversation,
    quickActions,
    addQuickAction,
    removeQuickAction,
    isManagingQuickActions,
    setIsManagingQuickActions,
    handleQuickActionClick,
    // VAD configuration
    vadConfig,
    updateVadConfiguration,
    // Continuous recording
    manualStopAndSend,
    // Screenshot captured in the listen panel â€” sent with the next AI call
    pendingScreenshots,
    setPendingScreenshots,
    // Live running transcript shown while audio is still being captured
    livePartial,
    transcriptSegments,
    listenMode,
    setListenMode: setListenModeValue,
    // Listening-bar behavior (Auto / Manual / Auto Â· On questions)
    captureBehavior,
    setCaptureBehavior,
    // AI-generated follow-ups for the latest answer
    suggestedFollowUps,
    // Library knowledge (folder â†’ file â†’ prompt context)
    knowledgeFolderName,
    knowledgeFolderFiles,
    knowledgeFile,
    isKnowledgeReading,
    knowledgeReadError,
    pickKnowledgeFolder,
    selectKnowledgeFile,
    clearKnowledgeFile,
    // Typed input and the browser-side mic both join the transcript as "User".
    // `pushUserSegment` only labels the row; `submitUserUtterance` is the one to
    // wire to a mic's `onUtterance`, because it also routes the words to the AI.
    pushUserSegment,
    submitUserUtterance,
    // Live in-progress text from the browser-side "User" mic.
    // ListenUserMic writes these; the transcript thread only reads the partial.
    userMicPartial,
    setUserMicPartial,
    // Listen's "Mic + system audio" toggle â€” see the state declaration.
    micWithSystem,
    setMicWithSystem,
    setError,
    // Scroll area ref for keyboard navigation
    scrollAreaRef,
    // OCR text attached as screen_ocr.txt - sent with the next AI call
    ocrPendingText: pendingScreenOcr,
    setOcrPendingText: setPendingScreenOcr,
    runOverlayOcr,
    isScreenOcrBusy,
  };
}
