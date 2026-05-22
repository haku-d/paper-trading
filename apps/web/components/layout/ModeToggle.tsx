"use client";

import { useTradingModeStore } from "@/store/trading-mode";
import { FlaskConical, Zap } from "lucide-react";
import { cn } from "@/lib/utils";

export function ModeToggle() {
  const { mode, setMode } = useTradingModeStore();

  return (
    <div className="flex items-center rounded-full border p-0.5 gap-0.5 bg-muted">
      <button
        onClick={() => setMode("sandbox")}
        className={cn(
          "flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-all",
          mode === "sandbox"
            ? "bg-background text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <FlaskConical className="size-3" />
        Sandbox
      </button>
      <button
        onClick={() => setMode("live")}
        className={cn(
          "flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-all",
          mode === "live"
            ? "bg-orange-500 text-white shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <Zap className="size-3" />
        Live
      </button>
    </div>
  );
}
