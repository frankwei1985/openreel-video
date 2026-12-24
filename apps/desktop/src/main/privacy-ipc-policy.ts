/**
 * Privacy-mode IPC gate (main process).
 *
 * Two jobs, both no-ops outside privacy mode:
 *  - {@link assertPrivacyChannelAllowed} refuses the channels that write into the user's own folders
 *    (media copies beside the project, XMP sidecars, watch-folder output, MCP export placement, ...);
 *  - {@link redirectWritePathForPrivacy} rewrites an arbitrary write target into the privacy root, so a
 *    channel that must keep working (project save, export to a chosen path) never touches the user's disk.
 *
 * Fail-closed: when privacy mode is on and no privacy root exists, the write is refused instead of
 * falling back to the user's path.
 *
 * See docs/privacy-mode-plan.md (§5.5 IPC 闸门).
 */
import path from "node:path";
import { CHANNELS } from "../shared/channels";
import { isPrivacyMode, privacyPath } from "./privacy-mode";

/** Every refusal starts with this, so the UI can recognise a privacy block and show its own wording. */
export const PRIVACY_BLOCKED_PREFIX = "[privacy]";

/** Folder inside the privacy root that collects redirected user-file writes. */
const REDIRECT_DIR = "user-files";

/** Channels that would leave bytes in the user's own folders, with the reason shown to the user. */
const BLOCKED_CHANNELS: ReadonlyMap<string, string> = new Map<string, string>([
  [CHANNELS.ingestCopyToProject, "Copying media into the project folder is disabled in privacy mode."],
  [CHANNELS.ingestCopyEnqueue, "Queuing media copies into the project folder is disabled in privacy mode."],
  [CHANNELS.ingestProxyEnqueue, "Writing proxy files next to the project or its media is disabled in privacy mode."],
  [CHANNELS.mediaBrowserWriteSidecar, "Writing an XMP sidecar next to your media is disabled in privacy mode."],
  [CHANNELS.watchFoldersAdd, "Watch folders are disabled in privacy mode: they write rendered files into your folders."],
  [CHANNELS.watchFoldersUpdate, "Watch folders are disabled in privacy mode: they write rendered files into your folders."],
  [CHANNELS.watchFoldersPickOutput, "Watch folders are disabled in privacy mode: they write rendered files into your folders."],
  [CHANNELS.watchFoldersRemove, "Watch folders are disabled in privacy mode: they write rendered files into your folders."],
  [CHANNELS.watchFoldersRetry, "Watch folders are disabled in privacy mode: they write rendered files into your folders."],
  [CHANNELS.mcpFilesPlaceOutput, "Placing an export into your folders through MCP is disabled in privacy mode."],
  [CHANNELS.renderCachePickScratch, "Choosing a scratch disk folder for render files is disabled in privacy mode."],
  [CHANNELS.projectManagerStart, "Project Manager writes a project folder to disk and is disabled in privacy mode."],
]);

/**
 * Refuse a channel that writes into the user's own folders. Returns immediately outside privacy mode;
 * throws an {@link PRIVACY_BLOCKED_PREFIX} error for a blocked channel inside it.
 *
 * @param payload the parsed IPC payload (kept for channel-specific rules; none need it today).
 */
export function assertPrivacyChannelAllowed(channel: string, payload?: unknown): void {
  void payload;
  if (!isPrivacyMode()) return;
  const reason = BLOCKED_CHANNELS.get(channel);
  if (reason) throw new Error(`${PRIVACY_BLOCKED_PREFIX} ${reason}`);
}

/**
 * Where a write actually goes. Outside privacy mode the target is returned unchanged; inside it only the
 * file name is kept (no traversal out of the privacy root) and the file lands in the privacy root.
 */
export function redirectWritePathForPrivacy(targetPath: string): string {
  if (!isPrivacyMode()) return targetPath;
  const dir = privacyPath(REDIRECT_DIR);
  if (!dir) {
    throw new Error(`${PRIVACY_BLOCKED_PREFIX} The privacy sandbox is not initialized, so the write was refused.`);
  }
  const name = path.basename(targetPath);
  if (name === "" || name === "." || name === "..") {
    throw new Error(`${PRIVACY_BLOCKED_PREFIX} The write target has no file name, so the write was refused.`);
  }
  return path.join(dir, name);
}
