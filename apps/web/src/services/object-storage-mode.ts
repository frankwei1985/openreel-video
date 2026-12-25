/**
 * Object-storage media mode (privacy-mode-plan §10).
 *
 * When on, imported original media is uploaded to the media vault and the returned
 * `MediaSourceRef` is attached to the `MediaItem` (`remoteSource`). Privacy mode always turns this on;
 * outside privacy mode the user opts in from Settings > Privacy.
 */
import { useSettingsStore } from "../stores/settings-store";
import { isPrivacyMode } from "./privacy-mode";

/** True when imported media must go to object storage (privacy mode forces it). */
export function isObjectStorageMediaEnabled(): boolean {
  return isPrivacyMode() || useSettingsStore.getState().objectStorageMedia === true;
}
