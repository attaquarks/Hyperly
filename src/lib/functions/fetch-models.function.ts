import type { TYPE_PROVIDER } from "@/types";
import { AiGatewayError, modelsList, type AiInvoke } from "@/lib/rust/ai";

export type FetchModelsResult =
  | { status: "ok"; models: string[] }
  | { status: "unsupported" }
  | { status: "error"; message: string };

export type FetchModelsOptions = {
  /** Caller cancellation signal (kept for API compatibility). */
  signal?: AbortSignal;
  /** Injectable Tauri invoke seam used by the guard scripts. */
  invokeImpl?: AiInvoke;
};

/**
 * Fetches the model list for a provider through the Rust gateway
 * (`models_list`). Model-list URL derivation, auth headers and response
 * parsing live in `hyperly_core::ai::models`; the WebView never performs the
 * HTTP request itself.
 */
export const fetchProviderModels = async (
  provider: TYPE_PROVIDER,
  _variables: Record<string, string>,
  options: FetchModelsOptions = {}
): Promise<FetchModelsResult> => {
  const providerId = provider?.id;
  if (!providerId) {
    return { status: "error", message: "Provider id is required." };
  }
  try {
    const result = await modelsList(providerId, options.invokeImpl);
    if (!result || !Array.isArray(result.models)) {
      return {
        status: "error",
        message: "The model list response had an unexpected shape.",
      };
    }
    if (result.models.length === 0) {
      return { status: "error", message: "The provider returned no models." };
    }
    return { status: "ok", models: result.models };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code =
      error instanceof AiGatewayError
        ? error.code
        : (error as { code?: string } | null)?.code;
    if (
      code === "unavailable" ||
      code === "invalid_input" ||
      /does not expose a model list|unsupported/i.test(message)
    ) {
      return { status: "unsupported" };
    }
    return { status: "error", message };
  }
};
