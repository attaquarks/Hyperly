/**
 * The storage-reading wrapper around `composeEnhancedSystemPrompt`.
 *
 * EVERY value is read at CALL time (inside the AI request), so a change made
 * in the dashboard applies to the very next turn without a restart:
 *   - the personal context and its enabled flag,
 *   - the response style (length/language),
 * and the base prompt is whatever the caller resolved from the live app state.
 */
import { getResponseSettings } from "./storage/response-settings.storage.ts";
import {
  getPersonalContext,
  isInterviewContextEnabled,
} from "./storage/personal-context.storage.ts";
import { RESPONSE_LENGTHS, LANGUAGES } from "./response-settings.constants.ts";
import { MARKDOWN_FORMATTING_INSTRUCTIONS } from "../config/constants.ts";
import { composeEnhancedSystemPrompt } from "./system-prompt-composer.ts";

/** The full system prompt for one request, including personal context. */
export function buildEnhancedSystemPrompt(baseSystemPrompt?: string): string {
  const responseSettings = getResponseSettings();
  return composeEnhancedSystemPrompt({
    baseSystemPrompt,
    personalContext: getPersonalContext(),
    contextEnabled: isInterviewContextEnabled(),
    settings: {
      responseLength: responseSettings.responseLength,
      language: responseSettings.language,
    },
    lengthPrompts: RESPONSE_LENGTHS,
    languagePrompts: LANGUAGES,
    markdownInstructions: MARKDOWN_FORMATTING_INSTRUCTIONS,
  });
}
