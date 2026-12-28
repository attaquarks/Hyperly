import { invoke } from "@tauri-apps/api/core";
import { Loader2, TrashIcon } from "lucide-react";
import { useState } from "react";
import { Button, Header } from "@/components";

type ClearState =
  | { status: "idle" }
  | { status: "clearing" }
  | { status: "cleared"; count: number }
  | { status: "error"; message: string };

const errorMessage = (error: unknown): string => {
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message?: unknown }).message ?? "");
  }
  return error instanceof Error ? error.message : String(error);
};

/**
 * SEC02: explicit user control for dead-lettered speech audio. The Rust
 * startup retention task prunes expired orphan rows and caps unsaved orphan
 * rows at MAX_DEAD_LETTERS; this button permanently clears all stored
 * dead-letter audio (conversation-owned rows included) through the Rust
 * command.
 */
export const DeadLetterAudio = () => {
  const [state, setState] = useState<ClearState>({ status: "idle" });

  const handleClear = async () => {
    setState({ status: "clearing" });
    try {
      const count = await invoke<number>("settings_clear_dead_letter_audio");
      setState({ status: "cleared", count });
    } catch (error) {
      setState({ status: "error", message: errorMessage(error) });
    }
  };

  const isClearing = state.status === "clearing";

  return (
    <div id="dead-letter-audio" className="space-y-3">
      <Header
        title="Stored Speech Audio"
        description="Audio from speech blocks that could not be transcribed is kept locally so a provider outage does not lose the utterance. Unsaved orphan audio expires after 90 days, and the newest 20 orphan items are kept; audio attached to a conversation stays until that conversation is deleted."
        isMainTitle
      />

      <div className="space-y-3 rounded-md border border-input/50 p-4">
        <p className="text-xs text-muted-foreground">
          Clearing permanently removes all stored dead-letter audio from this
          device. Chat history, transcripts, and settings are not affected.
        </p>

        {state.status === "cleared" && (
          <p
            id="dead-letter-audio-status"
            role="status"
            className="rounded-md border border-green-200 bg-green-50 p-2 text-xs font-medium text-green-700"
          >
            Cleared {state.count} stored audio{" "}
            {state.count === 1 ? "item" : "items"}.
          </p>
        )}
        {state.status === "error" && (
          <p
            id="dead-letter-audio-error"
            role="alert"
            className="rounded-md border border-destructive/20 bg-destructive/10 p-2 text-xs text-destructive"
          >
            Could not clear stored audio: {state.message || "unknown error"}
          </p>
        )}

        <Button
          id="clear-dead-letter-audio"
          type="button"
          variant="destructive"
          size="sm"
          className="h-10"
          onClick={() => void handleClear()}
          disabled={isClearing}
          title="Permanently clear stored dead-letter audio"
        >
          {isClearing ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Clearing...
            </>
          ) : (
            <>
              <TrashIcon className="mr-2 h-4 w-4" />
              Clear stored audio
            </>
          )}
        </Button>
      </div>
    </div>
  );
};
