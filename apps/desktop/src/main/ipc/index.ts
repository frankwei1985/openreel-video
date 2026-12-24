import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { assertPrivacyChannelAllowed } from "../privacy-ipc-policy";

export function handle<TSchema extends z.ZodTypeAny, TResult>(
  channel: string,
  schema: TSchema,
  fn: (args: z.output<TSchema>, event: IpcMainInvokeEvent) => Promise<TResult> | TResult,
): void {
  ipcMain.handle(channel, async (event, raw) => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`[ipc] invalid payload for ${channel}: ${parsed.error.message}`);
    }
    // Privacy mode: refuse the channels that write into the user's own folders before the handler runs.
    assertPrivacyChannelAllowed(channel, parsed.data);
    return fn(parsed.data, event);
  });
}
