"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { TASK_HANDLER_META } from "@/lib/scheduler/task-meta";
import type { AccountScheduledTaskType } from "@/lib/scheduler/task-types";

const fetcher = (url: string) => fetch(url).then((r) => {
  if (!r.ok) throw new Error("Failed to load tasks");
  return r.json();
});

interface TaskRow {
  id: string | null;
  type: string;
  status: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  meta: { label: string; description: string } | null;
  phantom?: boolean;
}

interface TasksResponse {
  tasks: TaskRow[];
}

function formatTimestamp(ts: string | null): string {
  if (!ts) return "—";
  const d = new Date(ts);
  return d.toLocaleString("en-CA", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "running": return "default";
    case "completed": return "secondary";
    case "failed": return "destructive";
    case "phantom": return "outline";
    default: return "outline";
  }
}

function TaskToggle({
  taskType,
  enabled,
  accountId,
  onToggle,
}: {
  taskType: AccountScheduledTaskType;
  enabled: boolean;
  accountId: string;
  onToggle: (taskType: AccountScheduledTaskType, enabled: boolean) => void;
}) {
  const [loading, setLoading] = React.useState(false);

  async function handleToggle() {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/accounts/${accountId}/tasks`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskType, enabled: !enabled }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Failed to update task");
        return;
      }
      onToggle(taskType, !enabled);
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      role="switch"
      aria-checked={enabled}
      onClick={handleToggle}
      disabled={loading}
      className={[
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:cursor-not-allowed disabled:opacity-50",
        enabled ? "bg-primary" : "bg-muted",
      ].join(" ")}
    >
      <span
        className={[
          "pointer-events-none block h-4 w-4 rounded-full bg-white shadow-md ring-0 transition-transform",
          enabled ? "translate-x-4" : "translate-x-0",
        ].join(" ")}
      />
    </button>
  );
}

function TaskCard({
  task,
  accountId,
  onToggle,
}: {
  task: TaskRow;
  accountId: string;
  onToggle: (taskType: AccountScheduledTaskType, enabled: boolean) => void;
}) {
  const [errorExpanded, setErrorExpanded] = React.useState(false);
  const meta = task.meta ?? TASK_HANDLER_META[task.type as AccountScheduledTaskType];

  return (
    <div className="flex items-start justify-between gap-4 py-4">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">{meta?.label ?? task.type}</span>
          <Badge variant={statusVariant(task.status)} className="text-xs capitalize">
            {task.phantom ? "not created" : task.status}
          </Badge>
        </div>
        {meta?.description && (
          <p className="text-muted-foreground text-xs mt-0.5">{meta.description}</p>
        )}
        {!task.phantom && (
          <div className="flex gap-4 mt-2 text-xs text-muted-foreground">
            <span>Last run: {formatTimestamp(task.lastRunAt)}</span>
            <span>Next run: {formatTimestamp(task.nextRunAt)}</span>
          </div>
        )}
        {task.lastError && (
          <div className="mt-2">
            <button
              onClick={() => setErrorExpanded((v) => !v)}
              className="text-xs text-destructive hover:underline"
            >
              {errorExpanded ? "Hide error" : "Show error"}
            </button>
            {errorExpanded && (
              <p className="text-xs text-destructive mt-1 font-mono bg-destructive/10 rounded p-2">
                {task.lastError}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="shrink-0 pt-0.5">
        <TaskToggle
          taskType={task.type as AccountScheduledTaskType}
          enabled={task.enabled}
          accountId={accountId}
          onToggle={onToggle}
        />
      </div>
    </div>
  );
}

interface AccountTasksSettingsProps {
  accountId: string;
}

export function AccountTasksSettings({ accountId }: AccountTasksSettingsProps) {
  const { data, isLoading, mutate } = useSWR<TasksResponse>(
    `/api/v1/accounts/${accountId}/tasks`,
    fetcher,
    { revalidateOnFocus: false },
  );

  function handleToggle(taskType: AccountScheduledTaskType, enabled: boolean) {
    // Optimistic update
    mutate(
      (current) => {
        if (!current) return current;
        return {
          tasks: current.tasks.map((t) =>
            t.type === taskType
              ? {
                  ...t,
                  enabled,
                  // If enabling a phantom task, it will become real after API call
                  phantom: enabled ? t.phantom : undefined,
                  // If enabling, mark as scheduled (will be updated on revalidate)
                  status: enabled ? "scheduled" : t.status,
                }
              : t,
          ),
        };
      },
      { revalidate: true },
    );
    toast.success(enabled ? "Task enabled" : "Task disabled");
  }

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-2 flex-1">
              <div className="h-4 w-32 rounded bg-muted animate-pulse" />
              <div className="h-3 w-48 rounded bg-muted animate-pulse" />
            </div>
            <div className="h-5 w-9 rounded-full bg-muted animate-pulse" />
          </div>
        ))}
      </div>
    );
  }

  if (!data?.tasks?.length) {
    return (
      <p className="text-sm text-muted-foreground py-4">
        No tasks available.
      </p>
    );
  }

  return (
    <div>
      <div className="divide-y">
        {data.tasks.map((task) => (
          <TaskCard
            key={task.id ?? task.type}
            task={task}
            accountId={accountId}
            onToggle={handleToggle}
          />
        ))}
      </div>
    </div>
  );
}
