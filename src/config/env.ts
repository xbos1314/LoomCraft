import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { logger } from "../util/logger.js";

let envLoaded = false;

/**
 * Load .env and .env.local from the plugin root directory once.
 * Existing process.env values always take precedence over file values.
 */
export function loadLoomCraftEnv(): void {
  if (envLoaded) return;
  envLoaded = true;

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const pluginRoot = path.resolve(__dirname, "../..");

  for (const fileName of [".env.local", ".env"]) {
    const filePath = path.join(pluginRoot, fileName);
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, override: false, quiet: true } as any);
    }
  }
}

/**
 * Resolve the LoomCraft runtime state/data directory.
 * Priority:
 * 1. LOOMCRAFT_DATA_DIR / LOOMCRAFT_STATE_DIR (explicit override)
 * 2. ~/.loomcraft (standalone default; all runtime state lives here)
 */
export function resolveLoomCraftDataDir(): string {
  const explicit =
    process.env.LOOMCRAFT_DATA_DIR?.trim() ||
    process.env.LOOMCRAFT_STATE_DIR?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  return path.join(os.homedir(), ".loomcraft");
}

export function getServerPort(configPort?: number): number {
  const envPort = Number(process.env.LOOMCRAFT_PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort < 65536) {
    return Math.floor(envPort);
  }
  return configPort ?? 9888;
}

export function getPublicOrigin(): string {
  return (process.env.LOOMCRAFT_PUBLIC_ORIGIN || "").trim().replace(/\/+$/, "");
}

export function getCorsOrigins(): string {
  return process.env.LOOMCRAFT_CORS_ORIGINS?.trim() || "*";
}

export function getWebDistOverride(): string {
  return (
    process.env.LOOMCRAFT_WEB_DIST?.trim() ||
    process.env.CHATCLAW_WEB_DIST?.trim() ||
    ""
  );
}

export function getDefaultAgentId(): string {
  return process.env.LOOMCRAFT_DEFAULT_AGENT_ID?.trim() || "nova";
}

export function isDemoSeedEnabled(): boolean {
  const val = (process.env.LOOMCRAFT_ENABLE_DEMO_SEED || "").trim().toLowerCase();
  return val === "1" || val === "true" || val === "yes";
}

export function getDemoPassword(): string {
  return (process.env.LOOMCRAFT_DEMO_PASSWORD || "").trim();
}

// ============ Standalone agent runtime feature flags ============

function readFlag(name: string, fallback = false): boolean {
  const raw = (process.env[name] || "").trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function getMaxAgentSteps(): number {
  const raw = Number(process.env.LOOMCRAFT_MAX_AGENT_STEPS);
  if (Number.isFinite(raw) && raw > 0 && raw <= 200) return Math.floor(raw);
  return 40;
}

export function getTurnTimeoutMs(): number {
  const raw = Number(process.env.LOOMCRAFT_TURN_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 15 * 60 * 1000;
}

export function getMaxToolOutputBytes(): number {
  const raw = Number(process.env.LOOMCRAFT_MAX_TOOL_OUTPUT_BYTES);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 32 * 1024;
}

export function getToolConcurrency(): number {
  const raw = Number(process.env.LOOMCRAFT_TOOL_CONCURRENCY);
  if (Number.isFinite(raw) && raw > 0 && raw <= 16) return Math.floor(raw);
  return 4;
}

/** D5: web search is disabled by default; requires an explicit search API key. */
export function getWebSearchConfig(): {
  enabled: boolean;
  provider: string;
  apiKey: string;
  baseUrl: string;
} {
  const apiKey = (process.env.LOOMCRAFT_SEARCH_API_KEY || "").trim();
  const provider = (process.env.LOOMCRAFT_SEARCH_PROVIDER || "tavily").trim();
  const baseUrl = (
    process.env.LOOMCRAFT_SEARCH_BASE_URL ||
    (provider === "tavily" ? "https://api.tavily.com" : "https://api.search.brave.com")
  ).trim().replace(/\/+$/, "");
  return { enabled: Boolean(apiKey), provider, apiKey, baseUrl };
}

/** D6: OpenAI Whisper compatible ASR endpoint (optional). */
export function getAsrConfig(): { enabled: boolean; baseUrl: string; apiKey: string; model: string } {
  const baseUrl = (process.env.LOOMCRAFT_ASR_BASE_URL || "").trim().replace(/\/+$/, "");
  const apiKey = (process.env.LOOMCRAFT_ASR_API_KEY || "").trim();
  const model = (process.env.LOOMCRAFT_ASR_MODEL || "whisper-1").trim();
  return { enabled: Boolean(baseUrl && apiKey), baseUrl, apiKey, model };
}

/**
 * D6-b: on-box Whisper CLI (optional, powers `transcribe_audio` when no remote
 * endpoint is configured).
 *
 * The binary is looked up in `LOOMCRAFT_ASR_LOCAL_BIN` first, then in the places
 * a `pip install --user whisper` actually lands (launchd's PATH does not include
 * `~/Library/Python/x.y/bin`, so PATH alone is not enough).
 */
const WHISPER_BIN_CANDIDATES = [
  path.join(os.homedir(), "Library", "Python", "3.13", "bin", "whisper"),
  path.join(os.homedir(), "Library", "Python", "3.12", "bin", "whisper"),
  path.join(os.homedir(), "Library", "Python", "3.11", "bin", "whisper"),
  path.join(os.homedir(), "Library", "Python", "3.10", "bin", "whisper"),
  path.join(os.homedir(), "Library", "Python", "3.9", "bin", "whisper"),
  path.join(os.homedir(), ".local", "bin", "whisper"),
  "/opt/homebrew/bin/whisper",
  "/usr/local/bin/whisper",
];

function isExecutableFile(target: string): boolean {
  try {
    const stat = fs.statSync(target);
    if (!stat.isFile()) return false;
    fs.accessSync(target, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveWhisperBin(): string {
  const explicit = (process.env.LOOMCRAFT_ASR_LOCAL_BIN || "").trim();
  if (explicit !== "") {
    // `LOOMCRAFT_ASR_LOCAL_BIN=none` pins the backend off (remote endpoint only).
    if (/^(none|off|0|false|disable[d]?)$/i.test(explicit)) return "";
    return isExecutableFile(explicit) ? explicit : "";
  }
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "whisper");
    if (isExecutableFile(candidate)) return candidate;
  }
  for (const candidate of WHISPER_BIN_CANDIDATES) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return "";
}

/** Where openai-whisper caches `<model>.pt`; used to fail fast instead of hanging on a download. */
export function resolveWhisperModelCacheDir(): string {
  const xdg = (process.env.XDG_CACHE_HOME || "").trim();
  const base = xdg !== "" ? xdg : path.join(os.homedir(), ".cache");
  return path.join(base, "whisper");
}

export function getAsrLocalConfig(): {
  enabled: boolean;
  bin: string;
  model: string;
  modelPath: string;
  modelReady: boolean;
  cacheDir: string;
} {
  const bin = resolveWhisperBin();
  const model = (process.env.LOOMCRAFT_ASR_LOCAL_MODEL || "base").trim() || "base";
  const cacheDir = resolveWhisperModelCacheDir();
  const modelPath = path.join(cacheDir, `${model}.pt`);
  return {
    // A binary is enough to advertise the backend; a missing model is reported
    // at call time with a "how to fetch it" hint instead of hiding the tool.
    enabled: bin !== "",
    bin,
    model,
    modelPath,
    modelReady: fs.existsSync(modelPath),
    cacheDir,
  };
}

/** D6-b: MiniMax text-to-speech endpoint (optional, powers `tts_synthesize`). */
export function getTtsConfig(): {
  enabled: boolean;
  apiKey: string;
  paygApiKey: string;
  baseUrl: string;
  model: string;
  defaultVoice: string;
} {
  // `LOOMCRAFT_TTS_*` wins; the legacy `MINIMAX_*` names are honoured so an
  // existing `~/.zshrc` export keeps working without duplicating the secret.
  const apiKey = (process.env.LOOMCRAFT_TTS_API_KEY || process.env.MINIMAX_API_KEY || "").trim();
  const paygApiKey = (
    process.env.LOOMCRAFT_TTS_PAYG_API_KEY ||
    process.env.MINIMAX_PAYG_API_KEY ||
    ""
  ).trim();
  const baseUrl = (process.env.LOOMCRAFT_TTS_BASE_URL || "https://api.minimaxi.com")
    .trim()
    .replace(/\/+$/, "");
  const model = (process.env.LOOMCRAFT_TTS_MODEL || "speech-2.8-hd").trim();
  const defaultVoice = (process.env.LOOMCRAFT_TTS_VOICE || "Chinese (Mandarin)_Warm_Girl").trim();
  return { enabled: Boolean(apiKey), apiKey, paygApiKey, baseUrl, model, defaultVoice };
}

/** D7: admin_exec stays disabled unless the env flag is explicitly enabled. */
export function isAdminExecAllowed(): boolean {
  return readFlag("LOOMCRAFT_ALLOW_ADMIN_EXEC", false);
}

// ============ Login anti-bot: captcha + failure throttle ============

export type LoginCaptchaMode = "off" | "slider";

/** Accepted spellings. */
const CAPTCHA_MODE_ALIASES: Record<string, LoginCaptchaMode> = {
  slider: "slider",
  slide: "slider",
  puzzle: "slider",
  on: "slider",
  true: "slider",
  "1": "slider",
  yes: "slider",
  enabled: "slider",
  off: "off",
  none: "off",
  false: "off",
  "0": "off",
  no: "off",
  disabled: "off",
};

/** Warn at most once per distinct bad value, so a hot path cannot spam logs. */
const warnedValues = new Set<string>();
function warnOnce(key: string, message: string): void {
  if (warnedValues.has(key)) return;
  warnedValues.add(key);
  logger.warn(message);
}

/**
 * Human-verification mode for `POST /auth`.
 *
 * - `slider` (default): self-hosted slider puzzle, rasterised to PNG.
 * - `off`: password + failure throttle only.
 */
export function getLoginCaptchaMode(): LoginCaptchaMode {
  const raw = (process.env.LOOMCRAFT_CAPTCHA_MODE ?? "").trim().toLowerCase();
  if (!raw) return "slider";
  const mapped = CAPTCHA_MODE_ALIASES[raw];
  if (mapped) return mapped;
  // Unrecognised values must never silently disable the protection.
  warnOnce(
    `captcha-mode:${raw}`,
    `LOOMCRAFT_CAPTCHA_MODE="${raw}" is not a recognised value (use "slider" or "off"); defaulting to "slider"`,
  );
  return "slider";
}

/**
 * Accepted horizontal error for the slider puzzle, in percent of the track.
 *
 * 1.6% of a 320px track is ~5px — enough that a careful drag always lands, tight
 * enough that guessing within a 100px track is a 1-in-30 shot.
 */
export function getLoginSliderTolerance(): number {
  const raw = Number(process.env.LOOMCRAFT_CAPTCHA_SLIDER_TOLERANCE);
  if (Number.isFinite(raw) && raw >= 0.2 && raw <= 10) return raw;
  return 1.6;
}

/** How long a single issued challenge stays usable, in seconds. */
export function getLoginCaptchaTtlSeconds(): number {
  const raw = Number(process.env.LOOMCRAFT_CAPTCHA_TTL_SECONDS);
  if (Number.isFinite(raw) && raw >= 30 && raw <= 3600) return Math.floor(raw);
  return 300;
}

/**
 * Challenges one client may fetch per minute; `0` disables the limiter.
 *
 * The bucket size and the refill rate are the same number, so 30 means "30 at
 * once, then one every two seconds". A normal login needs one or two.
 */
export function getLoginCaptchaIssuePerMinute(): number {
  const raw = Number(process.env.LOOMCRAFT_CAPTCHA_ISSUE_PER_MINUTE);
  if (Number.isFinite(raw) && raw >= 0 && raw <= 600) return Math.floor(raw);
  return 30;
}

/** Consecutive failures on one `(IP, username)` pair before the first lock. */
export function getLoginMaxFails(): number {
  const raw = Number(process.env.LOOMCRAFT_LOGIN_MAX_FAILS);
  if (Number.isFinite(raw) && raw >= 1 && raw <= 100) return Math.floor(raw);
  return 5;
}

/**
 * Consecutive failures from one IP, across *all* usernames, before the first
 * lock.
 *
 * Deliberately looser than the per-pair budget: this counter exists to stop a
 * single host from spraying many usernames, not to punish a mistyped password.
 * With the two budgets equal, five fat-fingered attempts by one person locked
 * out everyone behind the same office NAT — a cheaper denial of service than the
 * credential stuffing it was meant to stop, so the shared key gets more room.
 */
export function getLoginMaxFailsPerIp(): number {
  const raw = Number(process.env.LOOMCRAFT_LOGIN_MAX_FAILS_IP);
  if (Number.isFinite(raw) && raw >= 1 && raw <= 1000) return Math.floor(raw);
  return 20;
}

/**
 * Wrong-position submissions one challenge tolerates before it is burnt.
 *
 * A failed comparison used to leave the challenge untouched, which made the
 * token a free oracle: the whole track could be swept on one challenge at no
 * cost. The budget is what makes a guess cost something.
 */
export function getLoginCaptchaAttempts(): number {
  const raw = Number(process.env.LOOMCRAFT_CAPTCHA_ATTEMPTS);
  if (Number.isFinite(raw) && raw >= 1 && raw <= 20) return Math.floor(raw);
  return 3;
}

/** Base lock duration in ms; doubles on each further failure, capped at 24h. */
export function getLoginLockMs(): number {
  const raw = Number(process.env.LOOMCRAFT_LOGIN_LOCK_MS);
  if (Number.isFinite(raw) && raw >= 1000) return Math.floor(raw);
  return 15 * 60 * 1000;
}

/**
 * Trust `X-Forwarded-For` for client-IP attribution. Enable only when a reverse
 * proxy you control sets the header; otherwise it is client-spoofable and would
 * let an attacker dodge the per-IP throttle.
 */
export function isTrustProxyEnabled(): boolean {
  return readFlag("LOOMCRAFT_TRUST_PROXY", false);
}

export function isStandaloneMode(): boolean {
  return true;
}

// ============ Login credential envelope ============

/**
 * PEM of the RSA private key used to open `POST /auth` envelopes.
 *
 * When empty, a keypair is generated on first boot and cached in the data
 * directory. Every instance behind the same load balancer must share one key,
 * otherwise a request routed to another replica cannot be decrypted.
 */
export function getCredentialKeyPem(): string {
  const raw = process.env.LOOMCRAFT_CREDENTIAL_KEY || "";
  // Env values often arrive with escaped newlines (docker-compose, k8s secrets).
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n").trim() : raw.trim();
}

/** PEM of the previous private key, kept alive while old clients still use its `kid`. */
export function getLegacyCredentialKeyPem(): string {
  const raw = process.env.LOOMCRAFT_CREDENTIAL_KEY_LEGACY || "";
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n").trim() : raw.trim();
}

/**
 * Accept plaintext `username` / `password` on `POST /auth`.
 *
 * Defaults to true so an upgrade never locks anyone out: browsers without a
 * secure context cannot encrypt, and refusing them outright is a breaking
 * change that belongs in a major release, not a minor one.
 */
export function isPlaintextLoginAllowed(): boolean {
  return readFlag("LOOMCRAFT_ALLOW_PLAINTEXT_LOGIN", true);
}

/**
 * Reject `POST /auth` over plaintext HTTP. Loopback is always exempt so local
 * development keeps working.
 *
 * Off by default for the same upgrade-safety reason as above; turn it on once
 * every client is served over TLS.
 */
export function isHttpsRequired(): boolean {
  return readFlag("LOOMCRAFT_REQUIRE_HTTPS", false);
}
