"use client";

import * as React from "react";
import { useSession } from "next-auth/react";
import { toast } from "sonner";

type NotificationEvent = {
  type: "alert" | "order_fill";
  data: {
    id: string;
    symbol?: string;
    side?: string;
    filledQty?: string | number | null;
    filledAvgPrice?: string | number | null;
  };
};

export function NotificationStream() {
  const { status } = useSession();
  const seenRef = React.useRef(new Set<string>());

  React.useEffect(() => {
    if (status !== "authenticated") return;

    const source = new EventSource("/api/v1/notifications/stream");

    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as NotificationEvent;
        const key = `${payload.type}:${payload.data.id}`;
        if (seenRef.current.has(key)) return;
        seenRef.current.add(key);

        if (payload.type === "alert") {
          toast.info(`Alert triggered: ${payload.data.symbol}`);
        }

        if (payload.type === "order_fill") {
          const qty =
            payload.data.filledQty == null
              ? ""
              : ` ${Number(payload.data.filledQty).toLocaleString()}`;
          const price =
            payload.data.filledAvgPrice == null
              ? ""
              : ` @ $${Number(payload.data.filledAvgPrice).toFixed(2)}`;
          toast.success(
            `Order filled: ${payload.data.side} ${qty} ${payload.data.symbol}${price}`,
          );
        }
      } catch {
        // Ignore malformed event payloads.
      }
    };

    return () => source.close();
  }, [status]);

  return null;
}
