import { blobToBase64 } from "./common.function.ts";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { TYPE_PROVIDER } from "@/types";
import { getSttProviderDefinition } from "../../config/stt.models";
import {
  resolveSttSelection,
  STREAMING_ONLY_STT_PROVIDER_IDS,
  stripLegacySttVariables,
  getSttVariable,
} from "../stt-request";
import { filterSecretVariables } from "../secret-variables.ts";
import {
  sttTranscribeBatch,
  sttCancelBatch,
  type SttBatchRequest,
  type SttInvoke,
  type SttResult as RustSttResult,
} from "@/lib/rust/stt";

/**
 * The outcome of a transcription attempt (Phase 4 R4, issue #17).
 *
 * Failure is never text: `ok` is the only member that carries speech. The
 * request itself executes in Rust (`stt_transcribe_batch`); this adapter only
 * validates built-in registry selections and marshals audio. Saved provider
 * profiles and their keychain secrets are resolved in Rust from providerId —
 * no secret is built into a request here.
 */
export type SttResult =
  | { status: "ok"; text: string }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "cancelled" };

export interface STTParams {
  provider: TYPE_PROVIDER | undefined;
  selectedProvider: {
    provider: string;
    variables: Record<string, string>;
  };
  audio: File | Blob;
  signal?: AbortSignal;
  /** Test seam for the Rust backend commands. */
  invokeImpl?: SttInvoke;
}

const ok = (text: string): SttResult => ({ status: "ok", text });
const empty = (): SttResult => ({ status: "empty" });
const cancelled = (): SttResult => ({ status: "cancelled" });
const failed = (message: string): SttResult => ({ status: "error", message });
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export async function fetchSTT(params: STTParams): Promise<SttResult> {
  const { provider, selectedProvider, audio, signal, invokeImpl = tauriInvoke } =
    params;
  try {
    if (!provider) return failed("Provider not provided");
    if (!selectedProvider) return failed("Selected provider not provided");
    if (!audio) return failed("Audio file is required");
    if (signal?.aborted) return cancelled();

    const file = audio as File;
    if (typeof file.size === "number" && file.size === 0) {
      return failed("Audio file is empty");
    }
    if (!provider.id) return failed("Provider id is required");

    const transliterate = async (text: string): Promise<string> => {
      try {
        const out = await invokeImpl("transliterate_hinglish", { text });
        return typeof out === "string" ? out : text;
      } catch {
        return text;
      }
    };

    const requestId = `stt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const audioBase64 = await blobToAudioBase64(audio);
    const isBuiltIn = Boolean(getSttProviderDefinition(provider.id));
    let request: SttBatchRequest;
    let transliterateOutput = false;

    if (isBuiltIn) {
      // Registry validation happens here (model/language/advanced params,
      // including refusing batch on streaming-only providers). Only
      // non-secret variables are forwarded; Rust injects the keychain secret
      // bound to the built-in origin and owns the request.
      const resolved = resolveSttSelection(provider, selectedProvider.variables);
      if (!resolved.ok) return failed(resolved.error);
      if (
        (STREAMING_ONLY_STT_PROVIDER_IDS as readonly string[]).includes(
          provider.id
        )
      ) {
        const definition = getSttProviderDefinition(provider.id);
        return failed(
          `${definition?.displayName ?? provider.id} uses streaming transcription only; batch requests are disabled.`
        );
      }
      transliterateOutput = true;
      const variables = stripLegacySttVariables(
        filterSecretVariables(selectedProvider.variables)
      );
      const prompt = getSttVariable(selectedProvider.variables, "stt_prompt");
      if (prompt) variables.prompt = prompt;
      request = {
        requestId,
        providerId: provider.id,
        variables,
        audioBase64,
        fileName: "audio.wav",
      };
    } else {
      // Saved custom/BYOK provider: Rust loads its non-secret profile and
      // origin-bound keychain secret by provider id.
      request = {
        requestId,
        providerId: provider.id,
        audioBase64,
        fileName: "audio.wav",
      };
    }

    let aborted = false;
    const onAbort = () => {
      aborted = true;
      void sttCancelBatch(request.requestId || "", invokeImpl).catch(() => {});
    };
    if (signal) {
      if (signal.aborted) return cancelled();
      signal.addEventListener("abort", onAbort, { once: true });
    }

    let result: RustSttResult;
    try {
      result = await sttTranscribeBatch(request, invokeImpl);
    } catch (error) {
      if (aborted || signal?.aborted) return cancelled();
      return failed(messageOf(error));
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }

    if (aborted || signal?.aborted) return cancelled();
    if (result.status === "ok") {
      const text = result.text.trim();
      if (!text) return empty();
      return ok(transliterateOutput ? await transliterate(text) : text);
    }
    if (result.status === "empty") return empty();
    const message = result.message || "Transcription failed";
    if (/cancel/i.test(message)) return cancelled();
    return failed(message);
  } catch (error) {
    return failed(messageOf(error));
  }
}

const blobToAudioBase64 = async (audio: File | Blob): Promise<string> => {
  try {
    return await blobToBase64(audio);
  } catch (error) {
    throw new Error(`Could not read audio: ${messageOf(error)}`);
  }
};
