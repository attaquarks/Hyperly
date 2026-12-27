import { DEFAULT_PERSONAL_CONTEXT } from "@/config";
import {
  getSetting,
  setSetting,
  SETTINGS_KEYS,
} from "@/lib/rust/settings";

/**
 * Get the personal context from the Rust settings store.
 * Returns the default template if no context is set yet.
 */
export const getPersonalContext = (): string =>
  getSetting<string>(SETTINGS_KEYS.PERSONAL_CONTEXT, DEFAULT_PERSONAL_CONTEXT);

/**
 * Persist the personal context to the Rust settings store.
 */
export const setPersonalContext = (text: string): void => {
  void setSetting(SETTINGS_KEYS.PERSONAL_CONTEXT, text);
};

/**
 * Whether the personal context should be prepended to every AI request.
 */
export const isInterviewContextEnabled = (): boolean =>
  getSetting<boolean>(SETTINGS_KEYS.INTERVIEW_CONTEXT_ENABLED, true);

export const setInterviewContextEnabled = (enabled: boolean): void => {
  void setSetting(SETTINGS_KEYS.INTERVIEW_CONTEXT_ENABLED, enabled);
};

/**
 * Build the effective system prompt for an AI request by prepending the
 * personal context if it is enabled. Returns the original prompt
 * unchanged if no context is set or the feature is disabled.
 */
export const composeSystemPromptWithContext = (
  basePrompt: string | undefined
): string | undefined => {
  if (!isInterviewContextEnabled()) return basePrompt;
  const context = getPersonalContext();
  if (!context || !context.trim()) return basePrompt;
  if (!basePrompt || !basePrompt.trim()) return context;
  return `${context}

${basePrompt}`;
};
