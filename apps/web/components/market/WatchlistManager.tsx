"use client";

import * as React from "react";
import useSWR from "swr";
import { Plus, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { WatchlistPanel } from "./WatchlistPanel";
import { type WatchlistSummary } from "@/lib/market-data/types";
import { cn } from "@/lib/utils";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

type DialogMode = "create" | "rename" | null;

interface WatchlistManagerProps {
  selectedSymbol?: string | null;
  onSymbolSelect?: (symbol: string | null) => void;
}

export function WatchlistManager({
  selectedSymbol = null,
  onSymbolSelect,
}: WatchlistManagerProps) {
  const { data, isLoading, mutate } = useSWR<{
    watchlists: WatchlistSummary[];
  }>("/api/v1/watchlists", fetcher, { refreshInterval: 60_000 });

  const watchlists = data?.watchlists ?? [];

  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [dialogMode, setDialogMode] = React.useState<DialogMode>(null);
  const [dialogTarget, setDialogTarget] =
    React.useState<WatchlistSummary | null>(null);
  const [nameInput, setNameInput] = React.useState("");
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  // Auto-select first watchlist
  React.useEffect(() => {
    if (!activeId && watchlists.length > 0) {
      setActiveId(watchlists[0].id);
    }
  }, [watchlists, activeId]);

  function openCreateDialog() {
    setDialogTarget(null);
    setNameInput("");
    setDialogMode("create");
  }

  function openRenameDialog(watchlist: WatchlistSummary) {
    setDialogTarget(watchlist);
    setNameInput(watchlist.name);
    setDialogMode("rename");
  }

  function closeDialog() {
    setDialogMode(null);
    setDialogTarget(null);
    setNameInput("");
  }

  async function handleCreateWatchlist() {
    if (!nameInput.trim()) return;
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/v1/watchlists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nameInput.trim() }),
      });
      if (!res.ok) throw new Error("Failed to create watchlist");
      const newData = await res.json();
      await mutate();
      setActiveId(newData.watchlist.id);
      toast.success(`Watchlist "${nameInput.trim()}" created`);
      closeDialog();
    } catch {
      toast.error("Failed to create watchlist");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRenameWatchlist() {
    if (!nameInput.trim() || !dialogTarget) return;
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/v1/watchlists/${dialogTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nameInput.trim() }),
      });
      if (!res.ok) throw new Error("Failed to rename watchlist");
      await mutate();
      toast.success(`Watchlist renamed to "${nameInput.trim()}"`);
      closeDialog();
    } catch {
      toast.error("Failed to rename watchlist");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDeleteWatchlist(watchlist: WatchlistSummary) {
    try {
      const res = await fetch(`/api/v1/watchlists/${watchlist.id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to delete watchlist");

      await mutate();

      // Switch to another watchlist if we deleted the active one
      if (activeId === watchlist.id) {
        const remaining = watchlists.filter((w) => w.id !== watchlist.id);
        setActiveId(remaining.length > 0 ? remaining[0].id : null);
      }

      toast.success(`Watchlist "${watchlist.name}" deleted`);
    } catch {
      toast.error("Failed to delete watchlist");
    }
  }

  function handleDialogSubmit() {
    if (dialogMode === "create") handleCreateWatchlist();
    else if (dialogMode === "rename") handleRenameWatchlist();
  }

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-9 w-full" />
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-col h-full">
        {/* Watchlist tabs */}
        <div className="flex items-center gap-1 px-2 pt-2 pb-0 border-b">
          {watchlists.map((wl) => (
            <div key={wl.id} className="flex items-center group/tab shrink-0">
              <button
                type="button"
                onClick={() => setActiveId(wl.id)}
                className={cn(
                  "px-3 py-1.5 text-sm font-medium rounded-t-md transition-colors whitespace-nowrap",
                  activeId === wl.id
                    ? "bg-background text-foreground border border-b-background -mb-px"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted",
                )}
              >
                {wl.name}
                {wl.symbolCount > 0 && (
                  <span className="ml-1.5 text-xs text-muted-foreground">
                    ({wl.symbolCount})
                  </span>
                )}
              </button>

              {/* Kebab menu per watchlist */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(
                      "h-6 w-6 shrink-0 transition-opacity",
                      "opacity-0 group-hover/tab:opacity-100 focus:opacity-100",
                    )}
                    aria-label="Watchlist options"
                  >
                    <MoreHorizontal className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => openRenameDialog(wl)}>
                    <Pencil className="mr-2 size-4" />
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => handleDeleteWatchlist(wl)}
                  >
                    <Trash2 className="mr-2 size-4" />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ))}

          {/* Add new watchlist */}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 ml-auto"
            onClick={openCreateDialog}
            aria-label="Create watchlist"
          >
            <Plus className="size-4" />
          </Button>
        </div>

        {/* Active watchlist panel */}
        {activeId ? (
          <WatchlistPanel
            watchlistId={activeId}
            selectedSymbol={selectedSymbol}
            onSymbolSelect={onSymbolSelect}
            className="flex-1 min-h-0"
          />
        ) : (
          <div className="flex flex-col items-center justify-center flex-1 gap-3 p-6 text-center">
            <p className="text-sm text-muted-foreground">
              No watchlists yet. Create one to get started.
            </p>
            <Button size="sm" onClick={openCreateDialog}>
              <Plus className="size-4 mr-2" />
              Create Watchlist
            </Button>
          </div>
        )}
      </div>

      {/* Create / Rename Dialog */}
      <Dialog
        open={dialogMode !== null}
        onOpenChange={(o) => !o && closeDialog()}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {dialogMode === "create" ? "New Watchlist" : "Rename Watchlist"}
            </DialogTitle>
          </DialogHeader>

          <div className="py-2">
            <Input
              autoFocus
              placeholder="Watchlist name..."
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleDialogSubmit();
                if (e.key === "Escape") closeDialog();
              }}
            />
          </div>

          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" size="sm" onClick={closeDialog}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              size="sm"
              onClick={handleDialogSubmit}
              disabled={!nameInput.trim() || isSubmitting}
            >
              {isSubmitting
                ? "Saving..."
                : dialogMode === "create"
                  ? "Create"
                  : "Rename"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
