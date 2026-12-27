import { invoke } from "@tauri-apps/api/core";
import curl2Json from "@bany/curl-to-json";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { Header } from "@/components";
import { useApp } from "@/contexts";
import type { TYPE_PROVIDER } from "@/types";
import {
  getCustomAiProviders,
  removeCustomAiProvider,
} from "@/lib/storage/ai-providers";
import {
  getCustomSttProviders,
  removeCustomSttProvider,
} from "@/lib/storage/stt-providers";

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
    selectedAIProvider,
    selectedSttProvider,
    onSetSelectedAIProvider,
    onSetSelectedSttProvider,
  } = useApp();
  const providers =
    kind === "stt" ? getCustomSttProviders() : getCustomAiProviders();

  if (providers.length === 0) return null;

  const selectedId =
    kind === "stt"
      ? selectedSttProvider?.provider
      : selectedAIProvider?.provider;

  const remove = async (id: string) => {
    try {
      // If a live streaming session runs on this provider, stop it before the
      // provider disappears from under it.
      await invoke("configure_stt_streaming", { config: null });
    } catch {
      // Session teardown is best-effort.
    }
    const ok =
      kind === "stt"
        ? removeCustomSttProvider(id)
        : removeCustomAiProvider(id);
    if (!ok) return;
    if (selectedId === id) {
      // Reset the selection so nothing references a deleted provider.
      if (kind === "stt") {
        onSetSelectedSttProvider({ provider: "", variables: {} });
      } else {
        onSetSelectedAIProvider({ provider: "", variables: {} });
      }
    }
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
