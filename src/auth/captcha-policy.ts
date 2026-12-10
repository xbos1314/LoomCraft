import {
  getLoginCaptchaIssuePerMinute,
  getLoginCaptchaMode,
  getLoginLockMs,
  getLoginMaxFails,
  type LoginCaptchaMode,
} from "../config/env.js";

/**
 * Whether a login request has to pass the human-verification challenge, plus a
 * one-line policy summary for the startup log.
 *
 * Applies to every client: when the challenge is enabled it is required on
 * every login, so what the login page shows and what the server checks cannot
 * drift apart.
 */

/** True when a login request must carry a solved challenge. */
export function isLoginCaptchaRequired(): boolean {
  return getLoginCaptchaMode() !== "off";
}

function formatDuration(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

export interface LoginCaptchaPolicySummary {
  mode: LoginCaptchaMode;
  /** Primary line for the startup log. */
  summary: string;
  /** Extra operational notes worth surfacing at boot. */
  hints: string[];
}

export function describeLoginCaptchaPolicy(): LoginCaptchaPolicySummary {
  const mode = getLoginCaptchaMode();
  const throttle = `${getLoginMaxFails()} failures -> ${formatDuration(getLoginLockMs())} lock`;

  if (mode === "off") {
    return {
      mode,
      summary: `login captcha: OFF - POST /auth is protected by the failure throttle only (${throttle})`,
      hints: [
        "captcha is disabled by LOOMCRAFT_CAPTCHA_MODE; brute-force protection relies on the throttle alone",
      ],
    };
  }

  const perMinute = getLoginCaptchaIssuePerMinute();
  const issue = perMinute > 0 ? `${perMinute}/min` : "unlimited";

  return {
    mode,
    summary: `login captcha: ${mode} (every login needs a challenge) | issue: ${issue} | throttle: ${throttle}`,
    hints: [],
  };
}
