import {
  DEFAULT_RESPONSE_LENGTH,
  DEFAULT_LANGUAGE,
  DEFAULT_AUTO_SCROLL,
} from "../response-settings.constants";
import { getSetting, setSetting, SETTINGS_KEYS } from "@/lib/rust/settings";

export interface ResponseSettings {
  responseLength: string;
  language: string;
  autoScroll: boolean;
}

export const DEFAULT_RESPONSE_SETTINGS: ResponseSettings = {
  responseLength: DEFAULT_RESPONSE_LENGTH,
  language: DEFAULT_LANGUAGE,
  autoScroll: DEFAULT_AUTO_SCROLL,
};

/**
 * Get response settings from the Rust settings store.
 */
export const getResponseSettings = (): ResponseSettings => {
  const stored = getSetting<Partial<ResponseSettings>>(
    SETTINGS_KEYS.RESPONSE_SETTINGS,
    DEFAULT_RESPONSE_SETTINGS
  );
  return {
    responseLength: stored.responseLength || DEFAULT_RESPONSE_SETTINGS.responseLength,
    language: stored.language || DEFAULT_RESPONSE_SETTINGS.language,
    autoScroll:
      stored.autoScroll !== undefined
        ? stored.autoScroll
        : DEFAULT_RESPONSE_SETTINGS.autoScroll,
  };
};

/**
 * Save response settings to the Rust settings store.
 */
export const setResponseSettings = (settings: ResponseSettings): void => {
  void setSetting(SETTINGS_KEYS.RESPONSE_SETTINGS, settings);
};

/**
 * Update response length
 */
export const updateResponseLength = (
  responseLength: string
): ResponseSettings => {
  const currentSettings = getResponseSettings();
  const newSettings = { ...currentSettings, responseLength };
  setResponseSettings(newSettings);
  return newSettings;
};

/**
 * Update language
 */
export const updateLanguage = (language: string): ResponseSettings => {
  const currentSettings = getResponseSettings();
  const newSettings = { ...currentSettings, language };
  setResponseSettings(newSettings);
  return newSettings;
};

/**
 * Update auto-scroll
 */
export const updateAutoScroll = (autoScroll: boolean): ResponseSettings => {
  const currentSettings = getResponseSettings();
  const newSettings = { ...currentSettings, autoScroll };
  setResponseSettings(newSettings);
  return newSettings;
};
