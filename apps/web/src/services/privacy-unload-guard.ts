/**
 * Privacy mode: warn before the tab closes while the open project still has content.
 *
 * `autoSaveManager.hasUnsavedChanges()` answers `false` forever in privacy mode (its gate never
 * opens the database), so nothing else prompts and closing the tab silently drops the edit. This
 * guard asks the browser to confirm the unload instead, reading the project straight from the
 * store so no save path is involved.
 *
 * See docs/privacy-mode-plan.md (§4.8 UI 与收尾, §15 已知语义问题).
 */
import { useProjectStore } from "../stores/project-store";
import { isPrivacyMode } from "./privacy-mode";

let installed = false;

/** True when the open project holds anything a reload would lose (a timeline clip or a media item). */
function hasProjectContent(): boolean {
  const { project } = useProjectStore.getState();
  if (project.mediaLibrary.items.length > 0) return true;
  return project.timeline.tracks.some((track) => track.clips.length > 0);
}

function handleBeforeUnload(event: BeforeUnloadEvent): void {
  // Checked at unload time: the project may have gained content since installation, and the
  // privacy flag may have been turned off in Settings.
  if (!isPrivacyMode() || !hasProjectContent()) return;
  event.preventDefault();
  event.returnValue = "";
}

/**
 * Register the `beforeunload` guard. Idempotent and safe to call again: privacy mode off registers
 * nothing, privacy mode on registers the listener exactly once.
 */
export function installPrivacyUnloadGuard(): void {
  if (installed || typeof window === "undefined") return;
  if (!isPrivacyMode()) return;
  installed = true;
  window.addEventListener("beforeunload", handleBeforeUnload);
}
