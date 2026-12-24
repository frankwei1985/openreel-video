/**
 * Privacy-mode launch flags, shared by the main process and the preload script.
 *
 * Privacy mode keeps no user content on this machine: the main process redirects the whole Chromium
 * profile into a temporary directory and deletes it on exit (see main/privacy-mode.ts).
 *
 * See docs/privacy-mode-plan.md (§5 桌面端改造清单).
 */

/** Main injects this into `webPreferences.additionalArguments` so the renderer can read it. */
export const PRIVACY_RENDERER_ARG = "--openreel-privacy";

export const PRIVACY_ENV = "OPENREEL_PRIVACY";

export function argvHasPrivacy(argv: readonly string[]): boolean {
  return argv.includes(PRIVACY_RENDERER_ARG) || argv.includes("--privacy");
}

export function envHasPrivacy(env: Record<string, string | undefined>): boolean {
  const value = env[PRIVACY_ENV];
  return value === "1" || value === "true";
}
