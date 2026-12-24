import { useEffect, useState } from "react";
import { Shield } from "@/icons/lucide-compat";
import { Tooltip, TooltipContent, TooltipTrigger } from "@openreel/ui";
import { isPrivacyMode, onPrivacyModeChange } from "../../services/privacy-mode";
import { useT } from "@openreel/i18n/react";

/** Editor top bar: a permanent marker while privacy mode is on. Renders nothing otherwise. */
export function PrivacyBadge() {
  const t = useT();
  const [on, setOn] = useState(isPrivacyMode);
  const [open, setOpen] = useState(false);
  useEffect(() => onPrivacyModeChange(setOn), []);
  if (!on) return null;
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="privacy-badge"
          onClick={() => setOpen((value) => !value)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-bg-2 text-fg-2 outline-none transition-colors hover:bg-bg-3 hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Shield size={14} aria-hidden />
          <span>{t("Privacy mode")}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs">
        {t("Nothing is written to this device. Reloading or closing this tab loses the project.")}
      </TooltipContent>
    </Tooltip>
  );
}
