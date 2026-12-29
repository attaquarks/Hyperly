import { invoke } from "@tauri-apps/api/core";
import curl2Json from "@bany/curl-to-json";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { Header } from "@/components";
import { useApp } from "@/contexts";
import type { TYPE_PROVIDER } from "@/types";
import { removeVisionOverridesForProvider } from "@/lib/storage/ai-providers";
import { providerDelete } from "@/lib/rust/providers";
import {
  getCustomSttProviders,
  removeCustomSttProvider,
} from "@/lib/storage/stt-providers";
import { removeProviderVariables } from "@/lib/storage/provider-variables";
import { sttFallbackProviderId } from "@/lib/provider-state";
import { SPEECH_TO_TEXT_PROVIDERS } from "@/config";

/**
 * The user's saved custom (BYOK) providers, each with a red trash icon —
 * deleting removes the provider from the selection list. The display name is
 * the user's own (BYOK records carry `name`); the URL-derived label is the
 * fallback for older curl-template customs. Deleting the CURRENTLY selected
 * provider resets the selection so no request targets a dead id.
 */
export const CustomProviderList = ({
  kind,
  onEdit,
}: {
  kind: "ai" | "stt";
  onEdit?: (provider: TYPE_PROVIDER) => void;
}) => {
  const {
    loadData,
    customAiProviders,
    selectedAIProvider,
    selectedSttProvider,
    onSetSelectedAIProvider,
    onSetSelectedSttProvider,
  } = useApp();
  const providers =
    kind === "stt" ? getCustomSttProviders() : customAiProviders;

  if (providers.length === 0) return null;

  const selectedId =
    kind === "stt"
      ? selectedSttProvider?.provider
      : selectedAIProvider?.provider;

  const remove = async (id: string) => {
    // Only STT providers own a streaming session. Stop BOTH independent
    // channels (Rust keys sessions by channel: "system" | "microphone") before
    // the provider disappears from under them. AI deletes must never touch the
    // STT sessions.
    if (kind === "stt") {
      for (const channel of ["system", "microphone"] as const) {
        try {
          await invoke("configure_stt_streaming", { config: null, channel });
        } catch {
          // Session teardown is best-effort.
        }
      }
    }

    if (kind === "stt") {
      const ok = removeCustomSttProvider(id);
      if (!ok) return;
    } else {
      try {
        await providerDelete(id);
      } catch {
        return;
      }
    }

    if (selectedId === id) {
      // Reset the selection so nothing references a deleted provider. STT
      // falls back to the first built-in (the queue needs a live provider);
      // AI clears to an explicit empty selection.
      if (kind === "stt") {
        onSetSelectedSttProvider({
          provider: sttFallbackProviderId(SPEECH_TO_TEXT_PROVIDERS),
          variables: {},
        });
      } else {
        onSetSelectedAIProvider({ provider: "", variables: {} });
      }
    }

    // Clean every orphaned bit of state keyed by the deleted provider. This
    // runs AFTER the selection setter: the setter may snapshot the previous
    // selection's variables into the variable map, which would otherwise
    // re-create the entry we are about to remove.
    if (kind === "stt") removeProviderVariables(kind, id);
    removeVisionOverridesForProvider(id);

    loadData();
  };

  return (
    <div className="space-y-1">
      <Header title="Your custom providers" description="Saved on this machine." />
      {providers.map((provider) => {
        const derived = (() => {
          if (!provider.curl) return provider.id || "Custom provider";
          try {
            return curl2Json(provider.curl)?.url || provider.id;
          } catch {
            return provider.id;
          }
        })();
        const badges: string[] = [];
        if (provider.customStt) {
          if (provider.customStt.streaming?.enabled) badges.push("streaming");
          if (provider.customStt.batch?.enabled) badges.push("batch");
        } else if (provider.streaming) {
          badges.push("streaming");
        }
        return (
          <div
            key={provider.id}
            className="flex items-center justify-between rounded border border-input/50 px-2 py-1.5"
          >
            <span className="text-xs">
              {provider.name || derived}
              <span className="text-muted-foreground">
                {" "}
                • {kind === "stt" ? "STT" : "AI"}
                {badges.length ? ` • ${badges.join(" / ")}` : ""}
              </span>
            </span>
            <div className="flex items-center gap-2">
              {onEdit && (
                <button
                  type="button"
                  aria-label={`Edit ${provider.name || derived}`}
                  onClick={() => onEdit(provider)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <PencilIcon className="size-4" />
                </button>
              )}
              <button
                type="button"
                aria-label={`Delete ${provider.name || derived}`}
                onClick={() => void remove(provider.id as string)}
                className="text-red-500 hover:text-red-400"
              >
                <Trash2Icon className="size-4" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
