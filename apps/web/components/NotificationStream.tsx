"use client";

import * as React from "react";
import { useSession } from "next-auth/react";
import { toast } from "sonner";

type AlertCondition =
  | "ABOVE"
  | "BELOW"
  | "PERCENT_CHANGE_UP"
  | "PERCENT_CHANGE_DOWN";

type NotificationEvent = {
  type: "alert" | "order_fill";
  data: {
    id: string;
    symbol?: string;
    condition?: AlertCondition;
    threshold?: string | number | null;
    note?: string | null;
    side?: string;
    filledQty?: string | number | null;
    filledAvgPrice?: string | number | null;
  };
};

const conditionLabels: Record<AlertCondition, string> = {
  ABOVE: "Price above",
  BELOW: "Price below",
  PERCENT_CHANGE_UP: "% change up",
  PERCENT_CHANGE_DOWN: "% change down",
};

function formatAlertThreshold(
  condition?: AlertCondition,
  threshold?: string | number | null,
) {
  if (!condition || threshold == null) return null;

  const value = Number(threshold);
  if (!Number.isFinite(value)) return null;

  if (
    condition === "PERCENT_CHANGE_UP" ||
    condition === "PERCENT_CHANGE_DOWN"
  ) {
    return `${value.toFixed(2)}%`;
  }

  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

function getAlertMessage(data: NotificationEvent["data"]) {
  const symbol = data.symbol ?? "Symbol";
  const label = data.condition ? conditionLabels[data.condition] : "Alert";
  const threshold = formatAlertThreshold(data.condition, data.threshold);
  const description = [threshold ? `${label} ${threshold}` : null, data.note]
    .filter(Boolean)
    .join(" • ");

  return {
    title: `Alert triggered: ${symbol}`,
    description: description || "Price alert condition was met.",
  };
}

function showBrowserNotification(
  id: string,
  title: string,
  description: string,
) {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission !== "granted") return;

  try {
    const notification = new Notification(title, {
      body: description,
      tag: `price-alert:${id}`,
    });
    notification.onclick = () => window.focus();
  } catch {
    // Ignore browsers or environments that reject Notification construction.
  }
}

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
          const { title, description } = getAlertMessage(payload.data);
          toast.info(title, { description });
          showBrowserNotification(payload.data.id, title, description);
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
