import { useCallback, useEffect, useState } from "react";
import {
  createSystemPrompt,
  getAllSystemPrompts,
  updateSystemPrompt,
  deleteSystemPrompt,
} from "@/lib/database";
import type {
  SystemPrompt,
  SystemPromptInput,
  UpdateSystemPromptInput,
} from "@/types";
import { DEFAULT_SYSTEM_PROMPT } from "@/config";
import { getSetting, setSetting, SETTINGS_KEYS } from "@/lib/rust/settings";
import { useApp } from "@/contexts";
import { subscribeSettingsChanged } from "@/lib/rust/settings-sync";

export const useSystemPrompts = () => {
  const { setSystemPrompt } = useApp();
  const [prompts, setPrompts] = useState<SystemPrompt[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedPromptId, setSelectedPromptId] = useState<number | null>(
    () => {
      const stored = getSetting<unknown>(
        SETTINGS_KEYS.SELECTED_SYSTEM_PROMPT_ID,
        null
      );
      if (stored === null || stored === "") return null;
      const id = typeof stored === "number" ? stored : Number(stored);
      return Number.isFinite(id) ? id : null;
    }
  );

  /**
   * Fetch all system prompts from database
   */
  const fetchPrompts = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const result = await getAllSystemPrompts();
      setPrompts(result);
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : "Failed to fetch system prompts";
      setError(errorMessage);
      console.error("Error fetching system prompts:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  /**
   * Create a new system prompt
   */
  const createPrompt = useCallback(
    async (input: SystemPromptInput): Promise<SystemPrompt> => {
      try {
        setError(null);
        const result = await createSystemPrompt(input);
        await fetchPrompts(); // Refresh list
        return result;
      } catch (err) {
        const errorMessage =
          err instanceof Error ? err.message : "Failed to create system prompt";
        setError(errorMessage);
        console.error("Error creating system prompt:", err);
        throw err;
      }
    },
    [fetchPrompts]
  );

  /**
   * Update an existing system prompt
   */
  const updatePrompt = useCallback(
    async (
      id: number,
      input: UpdateSystemPromptInput
    ): Promise<SystemPrompt> => {
      try {
        setError(null);
        const result = await updateSystemPrompt(id, input);
        await fetchPrompts(); // Refresh list
        return result;
      } catch (err) {
        const errorMessage =
          err instanceof Error ? err.message : "Failed to update system prompt";
        setError(errorMessage);
        console.error("Error updating system prompt:", err);
        throw err;
      }
    },
    [fetchPrompts]
  );

  /**
   * Delete a system prompt
   */
  const deletePrompt = useCallback(
    async (id: number): Promise<void> => {
      try {
        setError(null);
        await deleteSystemPrompt(id);
        await fetchPrompts(); // Refresh list
      } catch (err) {
        const errorMessage =
          err instanceof Error ? err.message : "Failed to delete system prompt";
        setError(errorMessage);
        console.error("Error deleting system prompt:", err);
        throw err;
      }
    },
    [fetchPrompts]
  );

  /**
   * Refresh prompts list
   */
  const refreshPrompts = useCallback(async () => {
    await fetchPrompts();
  }, [fetchPrompts]);

  /**
   * Clear error state
   */
  const clearError = useCallback(() => {
    setError(null);
  }, []);

  // Fetch prompts on mount and whenever another window changes settings.
  useEffect(() => {
    void fetchPrompts();
    return subscribeSettingsChanged((key) => {
      if (key === "*" || key === SETTINGS_KEYS.SELECTED_SYSTEM_PROMPT_ID) {
        const stored = getSetting<unknown>(
          SETTINGS_KEYS.SELECTED_SYSTEM_PROMPT_ID,
          null
        );
        const id =
          stored === null || stored === ""
            ? null
            : typeof stored === "number"
              ? stored
              : Number(stored);
        setSelectedPromptId(Number.isFinite(id) ? id : null);
      }
      void fetchPrompts();
    });
  }, [fetchPrompts]);

  /**
   * Make a prompt the EFFECTIVE one everywhere: dashboard state, the Rust
   * settings snapshot every window reads, and the selection marker.
   *
   * A dashboard edit updates the database row and this list, not the stored
   * copy — persisting here makes edits live (the overlay's settings-changed
   * listener reloads) and durable (restart reads the new text).
   */
  const applyEffectivePrompt = useCallback(
    (prompt: SystemPrompt) => {
      setSystemPrompt(prompt.prompt);
      setSelectedPromptId(prompt.id);
      void setSetting(SETTINGS_KEYS.SYSTEM_PROMPT, prompt.prompt);
      void setSetting(SETTINGS_KEYS.SELECTED_SYSTEM_PROMPT_ID, prompt.id);
      // Clear any selected Hyperly preset when an explicit prompt wins.
      window.localStorage.removeItem("selected_hyperly_prompt");
    },
    [setSystemPrompt]
  );

  /**
   * Keep the effective prompt in sync with the database on load and after
   * every edit (fetchPrompts changes the list identity).
   *
   * With exactly ONE prompt and no stored selection, that prompt is the only
   * candidate the user can edit — treating it as effective makes the edit
   * actually apply instead of silently changing a row nothing reads.
   */
  useEffect(() => {
    if (prompts.length === 0) return;

    if (!selectedPromptId) {
      if (prompts.length === 1) {
        applyEffectivePrompt(prompts[0]);
      }
      return;
    }

    const selectedPrompt = prompts.find((p) => p.id === selectedPromptId);
    if (selectedPrompt) {
      applyEffectivePrompt(selectedPrompt);
      return;
    }

    // Selected prompt was deleted: drop the marker; keep whatever stored copy
    // exists (or fall back to the default).
    setSelectedPromptId(null);
    void setSetting(SETTINGS_KEYS.SELECTED_SYSTEM_PROMPT_ID, null);
    const currentPrompt = getSetting<string>(
      SETTINGS_KEYS.SYSTEM_PROMPT,
      DEFAULT_SYSTEM_PROMPT
    );
    if (!currentPrompt) {
      setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
      void setSetting(SETTINGS_KEYS.SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT);
    }
  }, [prompts, selectedPromptId, setSystemPrompt, applyEffectivePrompt]);

  /**
   * Handle selecting a prompt
   */
  const handleSelectPrompt = useCallback(
    (promptId: number) => {
      const selectedPrompt = prompts.find((p) => p.id === promptId);
      if (selectedPrompt) {
        applyEffectivePrompt(selectedPrompt);
      }
    },
    [prompts, applyEffectivePrompt]
  );

  return {
    prompts,
    isLoading,
    error,
    selectedPromptId,
    createPrompt,
    updatePrompt,
    deletePrompt,
    refreshPrompts,
    clearError,
    handleSelectPrompt,
  };
};
