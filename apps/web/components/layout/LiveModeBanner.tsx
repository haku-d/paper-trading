"use client";

import * as React from "react";
import { AlertTriangle, X } from "lucide-react";
import { useTradingModeStore } from "@/store/trading-mode";
import { cn } from "@/lib/utils";

/**
 * Sticky orange banner shown at the top of every page when the active account
 * is in LIVE mode. Dismissable per session.
 */
export function LiveModeBanner() {
  const mode = useTradingModeStore((s) => s.mode);
  const [dismissed, setDismissed] = React.useState(false);

  // Re-show the banner whenever the user switches to live mode
  React.useEffect(() => {
    if (mode === "live") setDismissed(false);
  }, [mode]);

  if (mode !== "live" || dismissed) return null;

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 px-4 py-2",
        "bg-orange-500 text-white text-sm font-medium",
      )}
      role="alert"
    >
      <div className="flex items-center gap-2">
        <AlertTriangle className="size-4 shrink-0" />
        <span>
          <strong>LIVE TRADING</strong> — Orders placed here execute against real
          money in your brokerage account.
        </span>
      </div>
      <button
        onClick={() => setDismissed(true)}
        className="shrink-0 rounded p-0.5 hover:bg-orange-600 transition-colors"
        aria-label="Dismiss live mode warning"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
