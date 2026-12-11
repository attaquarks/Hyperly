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
import { DEFAULT_SYSTEM_PROMPT, STORAGE_KEYS } from "@/config";
import { safeLocalStorage } from "@/lib";
import { useApp } from "@/contexts";

export const useSystemPrompts = () => {
  const { setSystemPrompt } = useApp();
  const [prompts, setPrompts] = useState<SystemPrompt[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedPromptId, setSelectedPromptId] = useState<number | null>(
    () => {
      const stored = safeLocalStorage.getItem(
        STORAGE_KEYS.SELECTED_SYSTEM_PROMPT_ID
      );
      return stored ? Number(stored) : null;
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

  // Fetch prompts on mount
  useEffect(() => {
    fetchPrompts();
  }, [fetchPrompts]);

  /**
   * Make a prompt the EFFECTIVE one everywhere: dashboard state, the stored
   * copy the overlay reads, and the selection marker.
   *
   * THE STALENESS BUG THIS FIXES: this used to only call the React setter.
   * The overlay window reads localStorage[SYSTEM_PROMPT] (and a restart
   * reloads exactly that), so an EDIT to the selected prompt — which updates
   * the database row and this list, not the stored copy — never reached the
   * model: the overlay kept the previous interview details even across a full
   * restart. Persisting here makes the dashboard edit live (the overlay's
   * storage listener reloads) and durable (restart reads the new text).
   */
  const applyEffectivePrompt = useCallback(
    (prompt: SystemPrompt) => {
      setSystemPrompt(prompt.prompt);
      setSelectedPromptId(prompt.id);
      safeLocalStorage.setItem(STORAGE_KEYS.SYSTEM_PROMPT, prompt.prompt);
      safeLocalStorage.setItem(
        STORAGE_KEYS.SELECTED_SYSTEM_PROMPT_ID,
        String(prompt.id)
      );
      // Clear any selected Hyperly preset when an explicit prompt wins.
      safeLocalStorage.removeItem("selected_hyperly_prompt");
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
    safeLocalStorage.removeItem(STORAGE_KEYS.SELECTED_SYSTEM_PROMPT_ID);
    const currentPrompt = safeLocalStorage.getItem(STORAGE_KEYS.SYSTEM_PROMPT);
    if (!currentPrompt) {
      setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
      safeLocalStorage.setItem(STORAGE_KEYS.SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT);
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
