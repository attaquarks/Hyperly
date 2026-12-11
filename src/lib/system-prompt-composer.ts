/**
 * Pure system-prompt composition for every AI request.
 *
 * WHY THIS EXISTS
 * ---------------
 * Three inputs join one prompt on EACH turn, in priority order:
 *   1. the user's PERSONAL CONTEXT (highest priority — it is the role/
 *      interview brief the model must obey);
 *   2. the base system prompt (the dashboard's selected prompt + Listen
 *      legend/preset, or the Ask prompt);
 *   3. the response-style instructions (length + language) and the markdown
 *      formatting rules.
 *
 * The composition lives here, import-free, so the context-freshness guard
 * drives the REAL function with fixtures instead of matching source text.
 * `system-prompt-builder.ts` supplies the live values (read from storage at
 * REQUEST time — never captured at import or mount).
 */
export interface ResponseStyleSettings {
  responseLength: string;
  language: string;
}

export interface StylePrompt {
  id: string;
  prompt: string;
}

export interface EnhancedPromptInput {
  baseSystemPrompt?: string;
  personalContext?: string;
  /** Whether the personal context is enabled at all. */
  contextEnabled: boolean;
  settings: ResponseStyleSettings;
  lengthPrompts: StylePrompt[];
  languagePrompts: StylePrompt[];
  markdownInstructions: string;
}

/**
 * Compose the final system prompt. Order is part of the contract:
 * personal context → base prompt → length → language → markdown.
 */
export const composeEnhancedSystemPrompt = (
  input: EnhancedPromptInput
): string => {
  const sections: string[] = [];

  const base = input.baseSystemPrompt?.trim() ? input.baseSystemPrompt : "";
  const context =
    input.contextEnabled && input.personalContext?.trim()
      ? input.personalContext
      : "";

  if (context) {
    // Personal context FIRST: the model treats it as the highest-priority
    // instruction, which is the whole point of the field.
    sections.push(base ? `${context}\n\n${base}` : context);
  } else if (base) {
    sections.push(base);
  }

  const lengthOption = input.lengthPrompts.find(
    (option) => option.id === input.settings.responseLength
  );
  if (lengthOption?.prompt?.trim()) {
    sections.push(lengthOption.prompt);
  }

  const languageOption = input.languagePrompts.find(
    (option) => option.id === input.settings.language
  );
  if (languageOption?.prompt?.trim()) {
    sections.push(languageOption.prompt);
  }

  // Formatting rules last: they qualify how to render the answer.
  sections.push(input.markdownInstructions);

  return sections.join("\n\n");
};
