import { useCallback, useEffect, useState } from "react";
import { Button, Checkbox, Switch } from "@openreel/ui";
import { Loader2, RefreshCw, RotateCcw, Trash2 } from "@/icons/lucide-compat";
import {
  getBlockedWrites,
  isPrivacyForced,
  isPrivacyMode,
  onPrivacyModeChange,
  resetBlockedWrites,
  setPrivacyMode,
} from "../../../services/privacy-mode";
import { clearAllLocalData, type ClearLocalDataReport } from "../../../services/clear-local-data";
import { useSettingsStore } from "../../../stores/settings-store";
import { useT } from "@openreel/i18n/react";

/** Settings > Privacy: the tab-scoped privacy flag, where it came from, and the writes the gates refused. */
export function PrivacyPanel() {
  const t = useT();
  const [on, setOn] = useState(isPrivacyMode);
  const [blocked, setBlocked] = useState(getBlockedWrites);
  const forced = isPrivacyForced();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [report, setReport] = useState<ClearLocalDataReport | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);
  const objectStorage = useSettingsStore((state) => state.objectStorageMedia);
  const setObjectStorageMedia = useSettingsStore((state) => state.setObjectStorageMedia);
  const objectStorageActive = on || objectStorage;

  useEffect(() => onPrivacyModeChange(setOn), []);
  useEffect(() => {
    const refresh = () => setBlocked(getBlockedWrites());
    refresh();
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, []);

  const clear = useCallback(() => {
    resetBlockedWrites();
    setBlocked(getBlockedWrites());
  }, []);

  // Privacy mode is no reason to refuse this: the business cleanup APIs are no-ops there (their
  // gates never open the databases), so this goes straight to the underlying storage.
  const clearLocalData = useCallback(async () => {
    if (clearing) return;
    setClearing(true);
    setClearError(null);
    try {
      setReport(await clearAllLocalData());
      setConfirmOpen(false);
      setAcknowledged(false);
    } catch (error) {
      setClearError(error instanceof Error ? error.message : t("Please try again."));
    } finally {
      setClearing(false);
    }
  }, [clearing, t]);

  return (
    <div className="space-y-5 text-xs" data-testid="privacy-panel">
      <div>
        <h3 className="text-sm font-medium">{t("Privacy mode")}</h3>
        <p className="mt-1 leading-5 text-fg-2">
          {t("Nothing you import or edit is written to this device while privacy mode is on.")}
        </p>
      </div>

      <section className="space-y-2" aria-labelledby="privacy-state-heading">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h4 id="privacy-state-heading" className="text-xs font-medium">{t("Privacy mode")}</h4>
            <p className="mt-1 leading-5 text-fg-2" data-testid="privacy-state">
              {t("Status")}: {on ? t("On") : t("Off")}
              {on && <> · {t("Source")}: {forced ? t("Forced by a launch flag") : t("Turned on in this tab")}</>}
            </p>
          </div>
          <Switch
            aria-labelledby="privacy-state-heading"
            checked={on}
            disabled={forced}
            onCheckedChange={() => setPrivacyMode(!isPrivacyMode())}
          />
        </div>
        {forced && (
          <p className="leading-5 text-fg-2" data-testid="privacy-forced">
            {t("Privacy mode is forced on by a launch flag. Remove ?privacy=1 / --privacy to turn it off.")}
          </p>
        )}
        <p className="leading-5 text-fg-2">{t("Changes take full effect after the page reloads.")}</p>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 text-xs" onClick={() => window.location.reload()}>
          <RefreshCw size={14} aria-hidden /> {t("Reload now")}
        </Button>
      </section>

      <section className="space-y-2 border-t border-border pt-4" aria-labelledby="media-storage-heading">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h4 id="media-storage-heading" className="text-xs font-medium">{t("Object storage media")}</h4>
            <p className="mt-1 leading-5 text-fg-2">
              {t("Imported videos, audio and images are uploaded to object storage and streamed back on demand.")}
            </p>
          </div>
          <Switch
            aria-labelledby="media-storage-heading"
            checked={objectStorageActive}
            disabled={on}
            onCheckedChange={(value) => setObjectStorageMedia(value === true)}
          />
        </div>
        {on && (
          <p className="leading-5 text-fg-2" data-testid="media-storage-forced">
            {t("Privacy mode always stores imported media in object storage.")}
          </p>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="blocked-heading">
        <div className="flex items-center justify-between gap-3">
          <h4 id="blocked-heading" className="text-xs font-medium">{t("Blocked writes in this session")}</h4>
          <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs" disabled={blocked.length === 0} onClick={clear}>
            <RotateCcw size={14} aria-hidden /> {t("Clear counters")}
          </Button>
        </div>
        <p className="leading-5 text-fg-2">
          {t("Every write a privacy gate refused since this tab opened. Kept in memory only.")}
        </p>
        {blocked.length === 0 ? (
          <p className="leading-5 text-fg-2" data-testid="privacy-blocked-empty">{t("No blocked writes recorded in this session.")}</p>
        ) : (
          <ul className="space-y-1" data-testid="privacy-blocked-list">
            {blocked.map((entry) => (
              <li key={entry.site} className="flex items-center justify-between gap-3 rounded-md border border-border bg-bg-2 px-2 py-1.5">
                <code className="min-w-0 truncate text-[11px]">{entry.site}</code>
                <span className="shrink-0 text-fg-2">{t("{count} blocked", { count: entry.count })}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="limits-heading">
        <h4 id="limits-heading" className="text-xs font-medium">{t("What you should know")}</h4>
        <ul className="list-disc space-y-1 pl-4 leading-5 text-fg-2">
          <li>{t("No auto-save, no crash recovery, no recent projects and no version history.")}</li>
          <li>{t("Reloading or closing this tab loses the whole project and every imported asset.")}</li>
          <li>{t("Exports must go to a file location you choose; the in-memory download is limited to 128 MB.")}</li>
          <li>{t("Decoding, compositing and encoding still run on this machine.")}</li>
          <li>{t("Derived caches such as waveforms, thumbnails and render files stay in memory only.")}</li>
        </ul>
      </section>

      <section className="space-y-2 border-t border-border pt-4" aria-labelledby="clear-local-heading" data-testid="clear-local-section">
        <h4 id="clear-local-heading" className="text-xs font-medium">{t("Clear local data")}</h4>
        <p className="leading-5 text-fg-2">
          {t("Removes every trace this app left in this browser, whether or not privacy mode is on. Nothing is sent anywhere.")}
        </p>

        {!confirmOpen ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            data-testid="clear-local-open"
            disabled={clearing}
            onClick={() => {
              setReport(null);
              setClearError(null);
              setAcknowledged(false);
              setConfirmOpen(true);
            }}
          >
            <Trash2 size={14} aria-hidden /> {t("Clear local data")}
          </Button>
        ) : (
          <div className="space-y-2 rounded-md border border-border bg-bg-2 p-2.5" data-testid="clear-local-confirm">
            <p className="font-medium">{t("This deletes from this browser:")}</p>
            <ul className="list-disc space-y-1 pl-4 leading-5 text-fg-2">
              <li>{t("Every IndexedDB database (media, projects, auto-saves, versions, recent projects, transcripts and keys)")}</li>
              <li>{t("OPFS render cache and export temporary files")}</li>
              <li>{t("Cache Storage and the Service Worker")}</li>
              <li>{t("localStorage and sessionStorage, except your language and the privacy flag")}</li>
            </ul>
            <p className="font-medium">{t("This does not delete:")}</p>
            <ul className="list-disc space-y-1 pl-4 leading-5 text-fg-2">
              <li>{t("Media stored in object storage")}</li>
              <li>{t("Project files you saved to your disk yourself")}</li>
            </ul>
            <label className="flex cursor-pointer items-start gap-2 leading-5">
              <Checkbox
                checked={acknowledged}
                disabled={clearing}
                aria-label={t("I understand this cannot be undone")}
                onCheckedChange={(value) => setAcknowledged(value === true)}
                className="mt-px"
                data-testid="clear-local-ack"
              />
              <span>{t("I understand this cannot be undone.")}</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="h-7 gap-1.5 text-xs"
                data-testid="clear-local-run"
                disabled={!acknowledged || clearing}
                onClick={() => void clearLocalData()}
              >
                {clearing ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Trash2 size={14} aria-hidden />}
                {clearing ? t("Clearing…") : t("Confirm clear")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1.5 text-xs"
                disabled={clearing}
                onClick={() => {
                  setConfirmOpen(false);
                  setAcknowledged(false);
                }}
              >
                {t("Cancel")}
              </Button>
            </div>
          </div>
        )}

        {clearError && (
          <p role="alert" className="text-status-error" data-testid="clear-local-error">
            {t("Could not clear local data")}: {clearError}
          </p>
        )}

        {report && (
          <div className="space-y-2" data-testid="clear-local-report">
            <p className="font-medium">{t("Local data cleared.")}</p>
            <ul className="list-disc space-y-1 pl-4 leading-5 text-fg-2">
              <li>{t("{count} IndexedDB databases", { count: report.indexedDb.length })}</li>
              <li>{t("{count} OPFS entries", { count: report.opfs.length })}</li>
              <li>{t("{count} caches", { count: report.caches.length })}</li>
              <li>{t("{count} Service Workers unregistered", { count: report.serviceWorkers })}</li>
              <li>{t("{count} localStorage keys", { count: report.localStorageKeys })}</li>
              <li>{t("{count} sessionStorage keys", { count: report.sessionStorageKeys })}</li>
            </ul>
            {report.indexedDb.length > 0 && (
              <p className="leading-5 text-fg-2" data-testid="clear-local-databases">
                {t("Deleted databases")}: <code className="text-[11px]">{report.indexedDb.join(", ")}</code>
              </p>
            )}
            {report.opfs.length > 0 && (
              <p className="leading-5 text-fg-2" data-testid="clear-local-opfs">
                {t("Deleted OPFS entries")}: <code className="text-[11px]">{report.opfs.join(", ")}</code>
              </p>
            )}
            {report.errors.length > 0 && (
              <div className="space-y-1">
                <p className="text-status-error">{t("Some items could not be removed:")}</p>
                <ul className="list-disc space-y-1 pl-4 leading-5 text-fg-2" data-testid="clear-local-report-errors">
                  {report.errors.map((error) => (
                    <li key={error}><code className="text-[11px]">{error}</code></li>
                  ))}
                </ul>
              </div>
            )}
            <p className="leading-5 text-fg-2">{t("Reload the page now so the app starts from a clean state.")}</p>
            <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 text-xs" data-testid="clear-local-reload" onClick={() => window.location.reload()}>
              <RefreshCw size={14} aria-hidden /> {t("Reload now")}
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
