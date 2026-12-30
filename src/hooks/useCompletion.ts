import { useState, useCallback, useRef, useEffect, useSyncExternalStore } from "react";
import { useGlobalShortcuts } from "@/hooks";
import { useKnowledge } from "./useKnowledge";
import { KnowledgeFile } from "@/types/system-audio";
import { MAX_FILES } from "@/config";
import { useApp } from "@/contexts";
import {
  captureOwnership,
  decideAskMic,
  mayMicrophoneRun,
  type CaptureToken,
} from "@/lib/capture-owner";
import {
  fetchAIResponse,
  saveConversation,
  getConversationById,
  generateConversationTitle,
  MESSAGE_ID_OFFSET,
  generateConversationId,
  generateMessageId,
  generateRequestId,
  getResponseSettings,
} from "@/lib";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  SCREEN_OCR_EVENT,
  SCREEN_OCR_INSTRUCTION,
  SCREEN_OCR_ATTACHMENT_NAME,
  SCREEN_OCR_ATTACHMENT_TYPE,
  appendSystemPromptSection,
  base64ToText,
  runScreenOcrScan,
  screenOcrInstructionBlock,
  screenOcrErrorMessage,
  textToBase64,
  type ScreenOcrEventDetail,
} from "@/lib/screen-ocr";

// Types for completion
interface AttachedFile {
  id: string;
  name: string;
  type: string;
  base64: string;
  size: number;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
}

interface ChatConversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

interface CompletionState {
  input: string;
  response: string;
  isLoading: boolean;
  error: string | null;
  attachedFiles: AttachedFile[];
  currentConversationId: string | null;
  conversationHistory: ChatMessage[];
}

export const useCompletion = (capturing: boolean = false) => {
  const {
    selectedAIProvider,
    allAiProviders,
    systemPrompt,
    screenshotConfiguration,
    setScreenshotConfiguration,
  } = useApp();
  const globalShortcuts = useGlobalShortcuts();

  // Library knowledge: the user points Hyperly at a folder, picks one file
  // inside the overlay, and that file's text rides on top of the system prompt
  // for the next AI call. Same hook the Listen room uses.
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

  // The Library wing serves both rooms: a file picked there ships its text
  // over this event, and Ask applies it exactly like Listen does. A later
  // pick replaces the knowledge riding the next prompt.
  useEffect(() => {
    const unlisten = listen<KnowledgeFile>("library-wing-pick", (event) => {
      applyExternalKnowledgeFile(event.payload);
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [applyExternalKnowledgeFile]);
  // Mirror in a ref so submit/handleScreenshotSubmit read the latest picked
  // file without being rebuilt on every selection.
  const knowledgeFileRef = useRef<KnowledgeFile | null>(null);
  useEffect(() => {
    knowledgeFileRef.current = knowledgeFile;
  }, [knowledgeFile]);

  const [state, setState] = useState<CompletionState>({
    input: "",
    response: "",
    isLoading: false,
    error: null,
    attachedFiles: [],
    currentConversationId: null,
    conversationHistory: [],
  });
  const [micOpen, setMicOpen] = useState(false);
  const [enableVAD, setEnableVAD] = useState(false);
  // Live transcript of the in-progress mic utterance, shown in the Ask panel's
  // mic popover under a "User" label while the user is still speaking.
  const [micTranscript, setMicTranscript] = useState("");
  const [messageHistoryOpen, setMessageHistoryOpen] = useState(false);
  const [isFilesPopoverOpen, setIsFilesPopoverOpen] = useState(false);
  const [isScreenshotLoading, setIsScreenshotLoading] = useState(false);
  const [isScreenOcrBusy, setIsScreenOcrBusy] = useState(false);
  const [keepEngaged, setKeepEngaged] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isProcessingScreenshotRef = useRef(false);
  const screenshotConfigRef = useRef(screenshotConfiguration);
  // Tracks the previous capture state so the mic is paused only on the
  // falseâ†’true transition, not on every render while a capture runs.
  const prevCapturingRef = useRef(false);
  const screenshotInitiatedByThisContext = useRef(false);

  useEffect(() => {
    screenshotConfigRef.current = screenshotConfiguration;
  }, [screenshotConfiguration]);

  const scrollAreaRef = useRef<HTMLDivElement>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const currentRequestIdRef = useRef<string | null>(null);

  const setInput = useCallback((value: string) => {
    setState((prev) => ({ ...prev, input: value }));
  }, []);

  const setResponse = useCallback((value: string) => {
    setState((prev) => ({ ...prev, response: value }));
  }, []);

  const addFile = useCallback(async (file: File) => {
    try {
      const base64 = await fileToBase64(file);
      const attachedFile: AttachedFile = {
        id: Date.now().toString(),
        name: file.name,
        type: file.type,
        base64,
        size: file.size,
      };

      setState((prev) => ({
        ...prev,
        attachedFiles: [...prev.attachedFiles, attachedFile],
      }));
    } catch (error) {
      console.error("Failed to process file:", error);
    }
  }, []);

  const removeFile = useCallback((fileId: string) => {
    setState((prev) => ({
      ...prev,
      attachedFiles: prev.attachedFiles.filter((f) => f.id !== fileId),
    }));
  }, []);

  const clearFiles = useCallback(() => {
    setState((prev) => ({ ...prev, attachedFiles: [] }));
  }, []);

  const submit = useCallback(
    async (
      speechText?: string,
      extraImagesBase64: string[] = [],
      systemPromptAppend?: string
    ) => {
      const input = speechText || state.input;

      if (!input.trim()) {
        return;
      }

      if (speechText) {
        setState((prev) => ({
          ...prev,
          input: speechText,
        }));
      }

      // Generate unique request ID
      const requestId = generateRequestId();
      currentRequestIdRef.current = requestId;

      // Cancel any existing request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      abortControllerRef.current = new AbortController();
      const signal = abortControllerRef.current.signal;

      try {
        // Prepare message history for the AI
        const messageHistory = state.conversationHistory.map((msg) => ({
          role: msg.role,
          content: msg.content,
        }));

        // Handle image attachments (plus any fresh captures passed by the
        // caller, e.g. the Ask panel's "Use image" toggle)
        const imagesBase64: string[] = [...extraImagesBase64];
        // Non-image text attachments (e.g. screen_ocr.txt) ride the system
        // prompt as the same "Attachment" block Listen uses for .txt files.
        let textAttachmentsPrompt = "";
        if (state.attachedFiles.length > 0) {
          state.attachedFiles.forEach((file) => {
            if (file.type.startsWith("image/")) {
              imagesBase64.push(file.base64);
            } else if (
              file.type === SCREEN_OCR_ATTACHMENT_TYPE ||
              file.type.startsWith("text/") ||
              file.name.toLowerCase().endsWith(".txt")
            ) {
              const text = base64ToText(file.base64);
              if (text.trim()) {
                textAttachmentsPrompt = appendSystemPromptSection(
                  textAttachmentsPrompt,
                  `Attachment "${file.name}" (${file.type || "text/plain"}):\n${text}`
                );
              }
            }
          });
        }

        let fullResponse = "";

        // Check if AI provider is configured
        if (!selectedAIProvider.provider) {
          setState((prev) => ({
            ...prev,
            error: "Please select an AI provider in settings",
          }));
          return;
        }

        const provider = allAiProviders.find(
          (p) => p.id === selectedAIProvider.provider
        );
        if (!provider) {
          setState((prev) => ({
            ...prev,
            error: "Invalid provider selected",
          }));
          return;
        }

        // Clear previous response and set loading state
        setState((prev) => ({
          ...prev,
          isLoading: true,
          error: null,
          response: "",
        }));

        // Library knowledge rides on top of the system prompt for this call only.
        const knowledge = knowledgeFileRef.current;
        const promptWithKnowledge = knowledge
          ? `${systemPrompt ?? ""}\n\nKnowledge from "${knowledge.name}":\n${knowledge.text}`
          : systemPrompt || undefined;
        const promptWithOcr = systemPromptAppend
          ? appendSystemPromptSection(promptWithKnowledge, systemPromptAppend)
          : promptWithKnowledge;
        const systemPromptWithOcr = textAttachmentsPrompt
          ? appendSystemPromptSection(
              promptWithOcr,
              textAttachmentsPrompt
            )
          : promptWithOcr;

        try {
          // Use the fetchAIResponse function with signal
          for await (const chunk of fetchAIResponse({
            provider,
            selectedProvider: selectedAIProvider,
            systemPrompt: systemPromptWithOcr,
            history: messageHistory,
            userMessage: input,
            imagesBase64,
            signal,
          })) {
            // Only update if this is still the current request
            if (currentRequestIdRef.current !== requestId) {
              return; // Request was superseded, stop processing
            }

            // Check if request was aborted
            if (signal.aborted) {
              return; // Request was cancelled, stop processing
            }

            fullResponse += chunk;
            setState((prev) => ({
              ...prev,
              response: prev.response + chunk,
            }));
          }
        } catch (e: any) {
          // Only show error if this is still the current request and not aborted
          if (currentRequestIdRef.current === requestId && !signal.aborted) {
            setState((prev) => ({
              ...prev,
              isLoading: false,
              error: e.message || "An error occurred",
            }));
          }
          return;
        }

        // Only proceed if this is still the current request
        if (currentRequestIdRef.current !== requestId || signal.aborted) {
          return;
        }

        setState((prev) => ({ ...prev, isLoading: false }));

        // Focus input after AI response is complete
        setTimeout(() => {
          inputRef.current?.focus();
        }, 100);

        // Save the conversation after successful completion
        if (fullResponse) {
          await saveCurrentConversation(
            input,
            fullResponse,
            state.attachedFiles
          );
          // Clear input and attached files after saving
          setState((prev) => ({
            ...prev,
            input: "",
            attachedFiles: [],
          }));
        }
      } catch (error) {
        // Only show error if not aborted
        if (!signal?.aborted && currentRequestIdRef.current === requestId) {
          setState((prev) => ({
            ...prev,
            error: error instanceof Error ? error.message : "An error occurred",
            isLoading: false,
          }));
        }
      }
    },
    [
      state.input,
      state.attachedFiles,
      selectedAIProvider,
      allAiProviders,
      systemPrompt,
      state.conversationHistory,
    ]
  );

  const cancel = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    currentRequestIdRef.current = null;
    setState((prev) => ({ ...prev, isLoading: false }));
  }, []);

  const reset = useCallback(() => {
    // Don't reset if keep engaged mode is active
    if (keepEngaged) {
      return;
    }
    cancel();
    setState((prev) => ({
      ...prev,
      input: "",
      response: "",
      error: null,
      attachedFiles: [],
    }));
  }, [cancel, keepEngaged]);

  // Helper function to convert file to base64
  const fileToBase64 = useCallback(async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => {
        const base64 = (reader.result as string)?.split(",")[1] || "";
        resolve(base64);
      };
      reader.onerror = reject;
    });
  }, []);

  // Note: saveConversation, getConversationById, and generateConversationTitle
  // are now imported from lib/database/chat-history.action.ts

  const loadConversation = useCallback((conversation: ChatConversation) => {
    setState((prev) => ({
      ...prev,
      currentConversationId: conversation.id,
      conversationHistory: conversation.messages ?? [],
      input: "",
      response: "",
      error: null,
      isLoading: false,
    }));
  }, []);

  const startNewConversation = useCallback(() => {
    setState((prev) => ({
      ...prev,
      currentConversationId: null,
      conversationHistory: [],
      input: "",
      response: "",
      error: null,
      isLoading: false,
      attachedFiles: [],
    }));
  }, []);

  const saveCurrentConversation = useCallback(
    async (
      userMessage: string,
      assistantResponse: string,
      _attachedFiles: AttachedFile[]
    ) => {
      // Validate inputs
      if (!userMessage || !assistantResponse) {
        console.error("Cannot save conversation: missing message content");
        return;
      }

      const conversationId =
        state.currentConversationId || generateConversationId("chat");
      const timestamp = Date.now();

      const userMsg: ChatMessage = {
        id: generateMessageId("user", timestamp),
        role: "user",
        content: userMessage,
        timestamp,
      };

      const assistantMsg: ChatMessage = {
        id: generateMessageId("assistant", timestamp + MESSAGE_ID_OFFSET),
        role: "assistant",
        content: assistantResponse,
        timestamp: timestamp + MESSAGE_ID_OFFSET,
      };

      const newMessages = [...state.conversationHistory, userMsg, assistantMsg];

      // Get existing conversation if updating
      let existingConversation = null;
      if (state.currentConversationId) {
        try {
          existingConversation = await getConversationById(
            state.currentConversationId
          );
        } catch (error) {
          console.error("Failed to get existing conversation:", error);
        }
      }

      const title =
        state.conversationHistory.length === 0
          ? generateConversationTitle(userMessage)
          : existingConversation?.title ||
            generateConversationTitle(userMessage);

      const conversation: ChatConversation = {
        id: conversationId,
        title,
        messages: newMessages,
        createdAt: existingConversation?.createdAt || timestamp,
        updatedAt: timestamp,
      };

      try {
        await saveConversation(conversation);

        setState((prev) => ({
          ...prev,
          currentConversationId: conversationId,
          conversationHistory: newMessages,
        }));
      } catch (error) {
        console.error("Failed to save conversation:", error);
        // Show error to user
        setState((prev) => ({
          ...prev,
          error: "Failed to save conversation. Please try again.",
        }));
      }
    },
    [state.currentConversationId, state.conversationHistory]
  );

  // Listen for conversation events from the main ChatHistory component
  useEffect(() => {
    const handleConversationSelected = async (event: any) => {
      console.log(event, "event");
      // Only the conversation ID is passed through the event
      const { id } = event.detail;
      console.log(id, "id");
      if (!id || typeof id !== "string") {
        console.error("No conversation ID provided");
        setState((prev) => ({
          ...prev,
          error: "Invalid conversation selected",
        }));
        return;
      }
      console.log(id, "id");
      try {
        // Fetch the full conversation from SQLite
        const conversation = await getConversationById(id);

        if (conversation) {
          loadConversation(conversation);
        } else {
          console.error(`Conversation ${id} not found in database`);
          setState((prev) => ({
            ...prev,
            error: "Conversation not found. It may have been deleted.",
          }));
        }
      } catch (error) {
        console.error("Failed to load conversation:", error);
        setState((prev) => ({
          ...prev,
          error: "Failed to load conversation. Please try again.",
        }));
      }
    };

    const handleNewConversation = () => {
      startNewConversation();
    };

    const handleConversationDeleted = (event: any) => {
      const deletedId = event.detail;
      // If the currently active conversation was deleted, start a new one
      if (state.currentConversationId === deletedId) {
        startNewConversation();
      }
    };

    const handleConversationOpen = async (id: unknown) => {
      if (typeof id !== "string" || !id) return;
      try {
        const conversation = await getConversationById(id);
        if (conversation) loadConversation(conversation as never);
      } catch (error) {
        console.error("Failed to load conversation from Rust event:", error);
      }
    };

    const unlistenConversationOpen = listen<{ conversationId?: string }>(
      "conversation-open",
      (event) => {
        void handleConversationOpen(event.payload?.conversationId);
      }
    );

    window.addEventListener("conversationSelected", handleConversationSelected);
    window.addEventListener("newConversation", handleNewConversation);
    window.addEventListener("conversationDeleted", handleConversationDeleted);

    return () => {
      void unlistenConversationOpen.then((fn) => fn());
      window.removeEventListener(
        "conversationSelected",
        handleConversationSelected
      );
      window.removeEventListener("newConversation", handleNewConversation);
      window.removeEventListener(
        "conversationDeleted",
        handleConversationDeleted
      );
    };
  }, [loadConversation, startNewConversation, state.currentConversationId]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const MAX_FILES = 6;

    files.forEach((file) => {
      if (
        file.type.startsWith("image/") &&
        state.attachedFiles.length < MAX_FILES
      ) {
        addFile(file);
      }
    });

    // Reset input so same file can be selected again
    e.target.value = "";
  };

  const handleScreenshotSubmit = useCallback(
    async (base64: string, prompt?: string) => {
      if (state.attachedFiles.length >= MAX_FILES) {
        setState((prev) => ({
          ...prev,
          error: `You can only upload ${MAX_FILES} files`,
        }));
        return;
      }

      try {
        if (prompt) {
          // Auto mode: Submit directly to AI with screenshot
          const attachedFile: AttachedFile = {
            id: Date.now().toString(),
            name: `screenshot_${Date.now()}.png`,
            type: "image/png",
            base64: base64,
            size: base64.length,
          };

          // Generate unique request ID
          const requestId = generateRequestId();
          currentRequestIdRef.current = requestId;

          // Cancel any existing request
          if (abortControllerRef.current) {
            abortControllerRef.current.abort();
          }

          abortControllerRef.current = new AbortController();
          const signal = abortControllerRef.current.signal;

          try {
            // Prepare message history for the AI
            const messageHistory = state.conversationHistory.map((msg) => ({
              role: msg.role,
              content: msg.content,
            }));

            let fullResponse = "";

            // Check if AI provider is configured
            if (!selectedAIProvider.provider) {
              setState((prev) => ({
                ...prev,
                error: "Please select an AI provider in settings",
              }));
              return;
            }

            const provider = allAiProviders.find(
              (p) => p.id === selectedAIProvider.provider
            );
            if (!provider) {
              setState((prev) => ({
                ...prev,
                error: "Invalid provider selected",
              }));
              return;
            }

            // Clear previous response and set loading state
            setState((prev) => ({
              ...prev,
              input: prompt,
              isLoading: true,
              error: null,
              response: "",
            }));

            // Library knowledge rides on top of the system prompt for this call only.
            const knowledge = knowledgeFileRef.current;
            const promptWithKnowledge = knowledge
              ? `${systemPrompt ?? ""}\n\nKnowledge from "${knowledge.name}":\n${knowledge.text}`
              : systemPrompt || undefined;

            // Use the fetchAIResponse function with image and signal
            for await (const chunk of fetchAIResponse({
              provider,
              selectedProvider: selectedAIProvider,
              systemPrompt: promptWithKnowledge,
              history: messageHistory,
              userMessage: prompt,
              imagesBase64: [base64],
              signal,
            })) {
              // Only update if this is still the current request
              if (currentRequestIdRef.current !== requestId || signal.aborted) {
                return; // Request was superseded or cancelled
              }

              fullResponse += chunk;
              setState((prev) => ({
                ...prev,
                response: prev.response + chunk,
              }));
            }

            // Only proceed if this is still the current request
            if (currentRequestIdRef.current !== requestId || signal.aborted) {
              return;
            }

            setState((prev) => ({ ...prev, isLoading: false }));

            // Focus input after screenshot AI response is complete
            setTimeout(() => {
              inputRef.current?.focus();
            }, 100);

            // Save the conversation after successful completion
            if (fullResponse) {
              await saveCurrentConversation(prompt, fullResponse, [
                attachedFile,
              ]);
              // Clear input after saving
              setState((prev) => ({
                ...prev,
                input: "",
              }));
            }
          } catch (e: any) {
            // Only show error if this is still the current request and not aborted
            if (currentRequestIdRef.current === requestId && !signal.aborted) {
              setState((prev) => ({
                ...prev,
                error: e.message || "An error occurred",
              }));
            }
          } finally {
            // Only update loading state if this is still the current request
            if (currentRequestIdRef.current === requestId && !signal.aborted) {
              setState((prev) => ({ ...prev, isLoading: false }));
            }
          }
        } else {
          // Manual mode: Add to attached files
          const attachedFile: AttachedFile = {
            id: Date.now().toString(),
            name: `screenshot_${Date.now()}.png`,
            type: "image/png",
            base64: base64,
            size: base64.length,
          };

          setState((prev) => ({
            ...prev,
            attachedFiles: [...prev.attachedFiles, attachedFile],
          }));
        }
      } catch (error) {
        console.error("Failed to process screenshot:", error);
        setState((prev) => ({
          ...prev,
          error:
            error instanceof Error
              ? error.message
              : "An error occurred processing screenshot",
          isLoading: false,
        }));
      }
    },
    [
      state.attachedFiles.length,
      state.conversationHistory,
      selectedAIProvider,
      allAiProviders,
      systemPrompt,
      saveCurrentConversation,
      inputRef,
    ]
  );

  const onRemoveAllFiles = () => {
    clearFiles();
    setIsFilesPopoverOpen(false);
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!state.isLoading && state.input.trim()) {
        submit();
      }
    }
  };

  const handlePaste = useCallback(
    async (e: React.ClipboardEvent) => {
      // Check if clipboard contains images
      const items = e.clipboardData?.items;
      if (!items) return;

      const hasImages = Array.from(items).some((item) =>
        item.type.startsWith("image/")
      );

      // If we have images, prevent default text pasting and process images
      if (hasImages) {
        e.preventDefault();

        const processedFiles: File[] = [];

        Array.from(items).forEach((item) => {
          if (
            item.type.startsWith("image/") &&
            state.attachedFiles.length + processedFiles.length < MAX_FILES
          ) {
            const file = item.getAsFile();
            if (file) {
              processedFiles.push(file);
            }
          }
        });

        // Process all files
        await Promise.all(processedFiles.map((file) => addFile(file)));
      }
    },
    [state.attachedFiles.length, addFile]
  );

  const isPopoverOpen =
    state.isLoading ||
    state.response !== "" ||
    state.error !== null ||
    keepEngaged;

  // Askâ†”Listen coordination: starting a system-audio capture pauses the Ask
  // mic, so the two never run parallel STT pipelines and the hidden mic
  // popover never holds the window open mid-capture. One-directional on
  // purpose â€” when the capture stops the mic stays off; turning it back on
  // is the user's call. AutoSpeechVAD's enableVAD effect handles the actual
  // VAD pause and clears the live transcript.
  useEffect(() => {
    if (capturing && !prevCapturingRef.current) {
      setEnableVAD(false);
      setMicOpen(false);
    }
    prevCapturingRef.current = capturing;
  }, [capturing]);

  // The global Voice Input shortcut toggles this mic from anywhere â€” whichever
  // room is on screen, and whatever the overlay is doing.
  //
  // Rust routes the "audio_recording" binding to `handle_audio_shortcut`, which
  // emits "start-audio-recording"; `useGlobalShortcuts` delivers that to the one
  // callback registered near the bottom of this hook (`registerAudioCallback`).
  // This hook used to also `listen` for the event directly, so a single press ran
  // two handlers with different semantics (Phase 2A Â§C2) â€” that duplicate path is
  // gone. Space and the action-row button flip the same intent flag.
  //
  // Phase 4 R5: ownership â€” not intent â€” decides whether the mic may run. The
  // reconcile effect below requests the capture token whenever this room wants
  // the mic, and a refusal turns the intent straight back off, so a press during
  // a Listen capture cannot start a second pipeline and cannot resurface later
  // when Listen stops. `MicDriver` is driven by the gated flag (see the return
  // below), so the VAD never runs without the token.
  const micTokenRef = useRef<CaptureToken | null>(null);

  // D4: the propagation half of the fix. The token layer grants the mic
  // INSIDE this effect â€” after the render that already computed the derived
  // flag from `mayMicrophoneRun` â€” and until now that grant wrote a plain
  // field, so React never redrew: every press reached the token layer
  // (console: GRANTED) while the visible flag kept its stale pre-grant
  // `false`, and the mic only started when something unrelated re-rendered.
  // `useSyncExternalStore` closes that gap: the registry's `subscribe` (a
  // dependency-free listener array) re-renders this hook on the holder
  // change, the return below recomputes `mayMicrophoneRun` against the
  // fresh state, and `AutoSpeechVAD` starts on the same press. The snapshot
  // is the holder token itself â€” its identity is stable between changes,
  // which is exactly what `useSyncExternalStore` requires. The token is
  // also in the reconcile deps below on purpose: a grant or release from
  // outside (Listen preempting, or releasing) re-runs the reconciliation so
  // intent and token can never diverge. Each run either no-ops or performs
  // one idempotent request, so the notify chain terminates.
  const captureToken = useSyncExternalStore(
    captureOwnership.subscribe,
    () => captureOwnership.token
  );

  useEffect(() => {
    if (!enableVAD) {
      // The mic is off, so it holds nothing. Identity-checked: a token the system
      // capture already preempted is a harmless no-op here.
      captureOwnership.release(micTokenRef.current);
      micTokenRef.current = null;
      return;
    }

    // [D4] INSTRUMENTATION (temporary, kept deliberately â€” see PR): point (b)
    // every Ask activation attempt with the owner/token snapshot. WITH the fix,
    // a GRANTED here is followed by [D4][ask-start] on the same press.
    const preOwner = captureOwnership.owner;
    const preToken = captureOwnership.token?.id ?? null;
    const token = captureOwnership.request("microphone");
    console.log(
      `[D4][ask-attempt] pre-owner=${preOwner ?? "null"} pre-token=${preToken} -> ${
        token
          ? `GRANTED token id=${token.id}`
          : `REFUSED (owner=${captureOwnership.owner ?? "null"})`
      }`
    );
    if (!token) {
      console.warn(
        "[mic] refused: the system-audio capture owns the microphone right now"
      );
      setEnableVAD(false);
      setMicOpen(false);
      return;
    }
    micTokenRef.current = token;
  }, [enableVAD, captureToken]);

  // An Ask room that goes away while its mic is on must not keep the token.
  useEffect(
    () => () => {
      captureOwnership.release(micTokenRef.current);
      micTokenRef.current = null;
    },
    []
  );

  // Auto scroll to bottom when response updates
  useEffect(() => {
    const responseSettings = getResponseSettings();
    if (
      !keepEngaged &&
      state.response &&
      scrollAreaRef.current &&
      responseSettings.autoScroll
    ) {
      // scrollAreaRef is the Ask room's content lane (.hyperly-ask-scroll) â€”
      // the single scroller below the fixed composer/action row â€” not a
      // wrapper around a nested Radix viewport, so scroll it directly.
      const scrollElement = scrollAreaRef.current;
      scrollElement.scrollTo({
        top: scrollElement.scrollHeight,
        behavior: "smooth",
      });
    }
  }, [state.response, keepEngaged]);

  // Keyboard arrow key support for scrolling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isPopoverOpen) return;

      const scrollElement = scrollAreaRef.current;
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
  }, [isPopoverOpen, scrollAreaRef]);

  // Keyboard shortcut for toggling keep engaged mode (Cmd+K / Ctrl+K)
  useEffect(() => {
    const handleToggleShortcut = (e: KeyboardEvent) => {
      // Only trigger when popover is open
      if (!isPopoverOpen) return;

      // Check for Cmd+K (Mac) or Ctrl+K (Windows/Linux)
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setKeepEngaged((prev) => !prev);
        // Focus the input after toggle (with delay to ensure DOM is ready)
        setTimeout(() => {
          inputRef.current?.focus();
        }, 100);
      }
    };

    window.addEventListener("keydown", handleToggleShortcut);
    return () => window.removeEventListener("keydown", handleToggleShortcut);
  }, [isPopoverOpen]);

  // Full-screen capture, explicit. Respects the configured processing mode:
  // "auto" submits straight to the AI with the configured prompt, "manual"
  // attaches the shot to the pending message.
  const captureFullScreen = useCallback(async () => {
    const config = screenshotConfigRef.current;
    screenshotInitiatedByThisContext.current = true;
    setIsScreenshotLoading(true);

    try {
      const base64 = await invoke("capture_to_base64");

      if (config.mode === "auto") {
        await handleScreenshotSubmit(base64 as string, config.autoPrompt);
      } else {
        await handleScreenshotSubmit(base64 as string);
      }
      screenshotInitiatedByThisContext.current = false;
    } catch (error) {
      setState((prev) => ({
        ...prev,
        error: "Failed to capture screenshot. Please try again.",
      }));
      isProcessingScreenshotRef.current = false;
      screenshotInitiatedByThisContext.current = false;
    } finally {
      setIsScreenshotLoading(false);
    }
  }, [handleScreenshotSubmit]);

  // Region capture, explicit. Opens the selection overlay; the
  // "captured-selection" listener below picks the result up (gated on
  // screenshotInitiatedByThisContext) and routes it per the configured mode.
  const captureRegion = useCallback(async () => {
    isProcessingScreenshotRef.current = false;
    screenshotInitiatedByThisContext.current = true;
    setIsScreenshotLoading(true);

    try {
      await invoke("start_screen_capture");
    } catch (error) {
      setState((prev) => ({
        ...prev,
        error: "Failed to capture screenshot. Please try again.",
      }));
      isProcessingScreenshotRef.current = false;
      screenshotInitiatedByThisContext.current = false;
      setIsScreenshotLoading(false);
    }
  }, []);

  // Global-shortcut entry point: full screen when enabled in settings,
  // region selection otherwise.
  const captureScreenshot = useCallback(async () => {
    const config = screenshotConfigRef.current;
    if (config.enabled) {
      await captureFullScreen();
    } else {
      await captureRegion();
    }
  }, [captureFullScreen, captureRegion]);

  useEffect(() => {
    // Disposed-flag pattern (see useChatCompletion): without it, a listener
    // whose await resolves after cleanup strands on the event bus and every
    // captured-selection event is processed once per leaked copy.
    let disposed = false;
    const unlistens: Array<() => void> = [];

    const setupListener = async () => {
      const capturedUnlisten = await listen("captured-selection", async (event: any) => {
        if (disposed) return;
        if (!screenshotInitiatedByThisContext.current) {
          return;
        }

        if (isProcessingScreenshotRef.current) {
          return;
        }

        isProcessingScreenshotRef.current = true;
        const base64 = event.payload;
        const config = screenshotConfigRef.current;

        try {
          if (config.mode === "auto") {
            // Auto mode: Submit directly to AI with the configured prompt
            await handleScreenshotSubmit(base64 as string, config.autoPrompt);
          } else if (config.mode === "manual") {
            // Manual mode: Add to attached files without prompt
            await handleScreenshotSubmit(base64 as string);
          }
        } catch (error) {
          console.error("Error processing selection:", error);
        } finally {
          setIsScreenshotLoading(false);
          screenshotInitiatedByThisContext.current = false;
          setTimeout(() => {
            isProcessingScreenshotRef.current = false;
          }, 100);
        }
      });
      if (disposed) {
        capturedUnlisten();
        return;
      }
      unlistens.push(capturedUnlisten);
    };

    void setupListener();

    return () => {
      disposed = true;
      unlistens.forEach((unlisten) => unlisten());
    };
  }, [handleScreenshotSubmit]);

  useEffect(() => {
    const unlisten = listen("capture-closed", () => {
      setIsScreenshotLoading(false);
      isProcessingScreenshotRef.current = false;
      screenshotInitiatedByThisContext.current = false;
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // The mic popover's open state is `enableVAD || micOpen`; keep the two in
  // lockstep so the global shortcut and the mic button never strand the
  // popover open after the mic turns off.
  const toggleRecording = useCallback(() => {
    const next = !enableVAD;
    // [D4] INSTRUMENTATION (temporary, kept deliberately â€” see PR): point (b)
    // the global Voice Input shortcut reached the toggle. `raw` is the
    // UN-gated intent at the moment of the press.
    console.log(
      `[D4][ask-press shortcut] raw=${enableVAD} -> ${next}; owner=${
        captureOwnership.owner ?? "null"
      }; token=${captureOwnership.token?.id ?? "null"}`
    );
    // D3+D8: Ctrl+Shift+A from Listen. When the running Listen capture also
    // holds the browser mic, starting Ask would need a second getUserMedia
    // pipeline â€” and the old code silently no-op'd (intent flipped straight
    // back off with only a console.warn), which read as "the shortcut does
    // nothing". Refuse VISIBLY instead, and never touch the running capture:
    // switching rooms must not stop it.
    if (next && decideAskMic() === "refuse") {
      setState((prev) => ({
        ...prev,
        error: "Microphone already in use by the Listen capture.",
      }));
      return;
    }
    setEnableVAD(next);
    setMicOpen(next);
  }, [enableVAD]);

  // Cleanup abort controller on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      currentRequestIdRef.current = null;
    };
  }, []);

  // D5: land on the Ask composer when the focus-text-input shortcut fires.
  // The overlay-level mapping (app/index.tsx) switches to the Ask room and
  // then fires "hyperly:focus-ask-input" a few times; this focuses the real
  // composer element directly, so there is no dependence on the global input
  // ref (a single 100 ms shot against whatever it happened to hold â€” the
  // second half of the defect) and no race with the panel switch.
  // Mid-capture the overlay never fires the DOM event at all, so a running
  // capture keeps its transcript.
  useEffect(() => {
    const focusComposer = () => {
      const el = document.querySelector<HTMLInputElement>(
        ".hyperly-composer-input"
      );
      el?.focus();
    };
    window.addEventListener("hyperly:focus-ask-input", focusComposer);
    return () =>
      window.removeEventListener("hyperly:focus-ask-input", focusComposer);
  }, []);

  // Ask-mode OCR01: the shared overlay handler dispatches captured text to the
  // active room. Ask sends the fixed instruction as the user turn and appends
  // the OCR text (with that exact instruction) to the system prompt, reusing
  // the normal submit/screenshot lifecycle (no OCR-only store).
  useEffect(() => {
    const onScreenOcr = (event: Event) => {
      const detail = (event as CustomEvent<ScreenOcrEventDetail>).detail;
      if (!detail || detail.mode !== "ask") return;
      if (detail.error) {
        setState((prev) => ({
          ...prev,
          error: screenOcrErrorMessage(detail.error),
          isLoading: false,
        }));
        return;
      }
      if (!detail.text) return;
      const systemPromptAppend = screenOcrInstructionBlock(detail.text);
      void submit(SCREEN_OCR_INSTRUCTION, [], systemPromptAppend);
    };
    window.addEventListener(SCREEN_OCR_EVENT, onScreenOcr);
    return () => window.removeEventListener(SCREEN_OCR_EVENT, onScreenOcr);
  }, [submit]);

  // Overlay OCR button (next to Capture / Selection / Attach): run the OCR
  // scan using the configured capture mode, then either auto-send it to AI
  // (processing mode "auto") or attach the text as screen_ocr.txt to the
  // composer attachment strip (processing mode "manual").
  const runOverlayOcr = useCallback(async () => {
    if (isScreenOcrBusy) return;
    const ocrConfig = screenshotConfigRef.current.ocr ?? {
      captureMode: "full" as const,
      mode: "manual" as const,
      autoPrompt: SCREEN_OCR_INSTRUCTION,
    };
    setIsScreenOcrBusy(true);
    try {
      const text = await runScreenOcrScan(ocrConfig.captureMode);
      if (ocrConfig.mode === "auto") {
        const instruction =
          ocrConfig.autoPrompt?.trim() || SCREEN_OCR_INSTRUCTION;
        void submit(instruction, [], screenOcrInstructionBlock(text));
        return;
      }
      // Manual: attach OCR text as screen_ocr.txt in the same attachment strip
      // as screenshots/PDFs; the user sends it when ready.
      setState((prev) => {
        if (prev.attachedFiles.length >= MAX_FILES) {
          return { ...prev, error: `You can only upload ${MAX_FILES} files` };
        }
        const attachedFile: AttachedFile = {
          id: `ocr-${Date.now()}`,
          name: SCREEN_OCR_ATTACHMENT_NAME,
          type: SCREEN_OCR_ATTACHMENT_TYPE,
          base64: textToBase64(text),
          size: text.length,
        };
        return {
          ...prev,
          error: null,
          attachedFiles: [...prev.attachedFiles, attachedFile],
        };
      });
    } catch (error) {
      setState((prev) => ({
        ...prev,
        error: screenOcrErrorMessage(error),
      }));
    } finally {
      setIsScreenOcrBusy(false);
    }
  }, [isScreenOcrBusy, submit]);

  // register callbacks for global shortcuts
  useEffect(() => {
    globalShortcuts.registerAudioCallback(toggleRecording);
    globalShortcuts.registerScreenshotCallback(captureScreenshot);
  }, [
    globalShortcuts.registerAudioCallback,
    globalShortcuts.registerScreenshotCallback,
    toggleRecording,
    captureScreenshot,
  ]);

  return {
    input: state.input,
    setInput,
    response: state.response,
    setResponse,
    isLoading: state.isLoading,
    error: state.error,
    attachedFiles: state.attachedFiles,
    addFile,
    removeFile,
    clearFiles,
    submit,
    cancel,
    reset,
    setState,
    // The gated flag: the room's intent AND the capture token. While a Listen
    // capture owns the microphone this is false, so `MicDriver`/`AutoSpeechVAD`
    // never drive the Ask VAD â€” the second pipeline cannot exist at all (R5).
    enableVAD: mayMicrophoneRun(enableVAD),
    setEnableVAD,
    micTranscript,
    setMicTranscript,
    micOpen,
    setMicOpen,
    currentConversationId: state.currentConversationId,
    conversationHistory: state.conversationHistory,
    loadConversation,
    startNewConversation,
    messageHistoryOpen,
    setMessageHistoryOpen,
    screenshotConfiguration,
    setScreenshotConfiguration,
    handleScreenshotSubmit,
    handleFileSelect,
    handleKeyPress,
    handlePaste,
    isPopoverOpen,
    scrollAreaRef,
    isFilesPopoverOpen,
    setIsFilesPopoverOpen,
    onRemoveAllFiles,
    inputRef,
    captureScreenshot,
    captureFullScreen,
    captureRegion,
    isScreenshotLoading,
    runOverlayOcr,
    isScreenOcrBusy,
    keepEngaged,
    setKeepEngaged,
    knowledgeFolderName,
    knowledgeFolderFiles,
    knowledgeFile,
    isKnowledgeReading,
    knowledgeReadError,
    pickKnowledgeFolder,
    selectKnowledgeFile,
    clearKnowledgeFile,
  };
};
