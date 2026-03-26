import dotenv from "dotenv";

dotenv.config();

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

function bool(name: string, fallback: boolean): boolean {
  const value = env(name);
  if (!value) {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function number(name: string, fallback: number): number {
  const value = env(name);
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  port: number("PORT", 8787),
  playwrightHeadless: bool("PLAYWRIGHT_HEADLESS", true),
  openAiApiKey: env("OPENAI_API_KEY"),
  openAiRealtimeModel: env("OPENAI_REALTIME_MODEL") ?? "gpt-realtime",
  openAiVoice: env("OPENAI_VOICE") ?? "marin",
  twilioAccountSid: env("TWILIO_ACCOUNT_SID"),
  twilioAuthToken: env("TWILIO_AUTH_TOKEN"),
  twilioApiKeySid: env("TWILIO_API_KEY_SID"),
  twilioApiKeySecret: env("TWILIO_API_KEY_SECRET"),
  twilioFromNumber: env("TWILIO_FROM_NUMBER"),
  publicBaseUrl: env("PUBLIC_BASE_URL"),
  enableLiveCalls: bool("ENABLE_LIVE_CALLS", false)
};

export function assertSearchInput(query: unknown, near: unknown): { query: string; near: string } {
  if (typeof query !== "string" || query.trim().length === 0) {
    throw new Error("`query` is required.");
  }

  if (typeof near !== "string" || near.trim().length === 0) {
    throw new Error("`near` is required.");
  }

  return {
    query: query.trim(),
    near: near.trim()
  };
}
