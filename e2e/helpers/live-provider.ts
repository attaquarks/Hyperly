/**
 * Live provider E2E helpers (runs only on GitHub runners where the keys are
 * injected through repository secrets; skipped locally without them).
 *
 * No provider key ever appears in the spec source, in saved settings, or in
 * reports: keys are read from process.env at run time and passed straight to
 * the Rust keychain-backed save commands (provider_save / stt_provider_save).
 */
import fs from "node:fs";
import path from "node:path";

export interface LiveProviderKey {
  env: string;
  value: string;
}

export const liveKey = (env: string): string | undefined => {
  const value = process.env[env];
  return value && value.trim() ? value.trim() : undefined;
};

export const requireLiveKey = (env: string): string => {
  const value = liveKey(env);
  if (!value) {
    throw new Error(
      `Live E2E secret ${env} is not set. Configure it in GitHub repository secrets (Settings -> Secrets and variables -> Actions) and re-run the Live Provider E2E workflow.`
    );
  }
  return value;
};

/**
 * Path to the Urdu+English sample audio. The workflow downloads a real public
 * sample into this path before running the app; without it the live suite is
 * skipped cleanly (never a hard failure for providers that were not requested).
 */
export const audioSamplePath = (): string | undefined => {
  const fromEnv = process.env.LIVE_AUDIO_PATH;
  const candidate = fromEnv
    ? path.resolve(fromEnv)
    : path.resolve(process.cwd(), "fixtures", "urdu-english-sample.wav");
  return fs.existsSync(candidate) ? candidate : undefined;
};

export const audioSampleBase64 = (): string => {
  const file = audioSamplePath();
  if (!file) {
    throw new Error(
      "Live audio sample is missing. Set LIVE_AUDIO_PATH or place fixtures/urdu-english-sample.wav in e2e/."
    );
  }
  return fs.readFileSync(file).toString("base64");
};

export const liveEnabled = (): boolean =>
  Boolean(liveKey("TOKENHARBOR_API_KEY")) && Boolean(audioSamplePath());

/**
 * Discoverability: the live spec is part of the normal `e2e/test/**` glob, so
 * it MUST self-skip on ordinary runs where the live secrets/audio are absent
 * (local developer, Desktop E2E CI). It only executes when the Live Provider
 * E2E workflow injected the repository secrets and the sample path.
 */
export const liveSecretsPresent = (): boolean => Boolean(liveKey("TOKENHARBOR_API_KEY"));

export const writeLiveReport = (name: string, report: unknown): string => {
  const dir = process.env.E2E_ARTIFACTS_DIR
    ? path.resolve(process.env.E2E_ARTIFACTS_DIR)
    : path.resolve(process.cwd(), "artifacts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(report, null, 2), "utf8");
  return file;
};
