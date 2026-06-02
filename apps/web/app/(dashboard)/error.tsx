"use client";

import { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[dashboard error boundary]", error);
  }, [error]);

  return (
    <Card className="max-w-xl">
      <CardContent className="flex items-start gap-4 p-6">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive">
          <AlertTriangle className="size-5" />
        </div>
        <div className="space-y-3">
          <div>
            <h1 className="font-semibold">Something went wrong</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              The current view failed to load. Your account data was not changed.
            </p>
          </div>
          <Button type="button" variant="outline" onClick={reset}>
            <RefreshCw className="size-4" />
            Try Again
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
