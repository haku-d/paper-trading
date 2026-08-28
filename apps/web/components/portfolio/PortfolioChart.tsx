"use client";

import * as React from "react";
import useSWR from "swr";
import { cn } from "@/lib/utils";

interface Snapshot {
  equity: number;
  cash: number;
  marketValue: number;
  snapshotAt: string;
}

interface PortfolioHistoryResponse {
  snapshots: Snapshot[];
}

const PERIODS = [
  { label: "1D", value: "1d" },
  { label: "1W", value: "1w" },
  { label: "1M", value: "1m" },
  { label: "3M", value: "3m" },
  { label: "1Y", value: "1y" },
  { label: "ALL", value: "all" },
];

const fetcher = (url: string) => fetch(url).then((r) => r.json());

const VWIDTH = 600;
const VHEIGHT = 160;
const PAD = { top: 10, right: 10, bottom: 24, left: 50 };

function formatCurrency(val: number): string {
  return val.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

function formatDate(iso: string, period: string): string {
  const d = new Date(iso);
  if (period === "1d")
    return d.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });
  if (period === "1w" || period === "1m")
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return d.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
}

export function PortfolioChart({
  period: initialPeriod = "1m",
}: {
  period?: string;
}) {
  const [period, setPeriod] = React.useState(initialPeriod);
  const [tooltip, setTooltip] = React.useState<{
    x: number;
    y: number;
    snapshot: Snapshot;
  } | null>(null);

  const { data, isLoading } = useSWR<PortfolioHistoryResponse>(
    `/api/v1/portfolio/history?period=${period}`,
    fetcher,
    { refreshInterval: 30000 },
  );

  const snapshots = data?.snapshots ?? [];
  const points = snapshots.map((s) => s.equity);

  // ─── Compute scales ──────────────────────────────────────────────────────

  const innerW = VWIDTH - PAD.left - PAD.right;
  const innerH = VHEIGHT - PAD.top - PAD.bottom;

  const minVal = points.length ? Math.min(...points) : 0;
  const maxVal = points.length ? Math.max(...points) : 100000;
  // Add 5% padding
  const range = maxVal - minVal || 1;
  const yMin = minVal - range * 0.05;
  const yMax = maxVal + range * 0.05;

  function xScale(i: number) {
    return i < points.length
      ? PAD.left + (i / Math.max(points.length - 1, 1)) * innerW
      : PAD.left;
  }
  function yScale(v: number) {
    return PAD.top + ((yMax - v) / (yMax - yMin)) * innerH;
  }

  const polylinePoints = points
    .map((v, i) => `${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`)
    .join(" ");

  // ─── Y axis ticks ────────────────────────────────────────────────────────

  const yTicks: number[] = [];
  if (points.length) {
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      yTicks.push(yMin + ((yMax - yMin) / steps) * i);
    }
  }

  // ─── Tooltip ─────────────────────────────────────────────────────────────

  function handleMouseMove(e: React.MouseEvent<SVGSVGElement>) {
    if (!snapshots.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const svgX = (mx / rect.width) * VWIDTH;
    const idx = Math.round(
      ((svgX - PAD.left) / innerW) * (snapshots.length - 1),
    );
    const clamped = Math.max(0, Math.min(snapshots.length - 1, idx));
    const px = xScale(clamped);
    const py = yScale(snapshots[clamped].equity);
    setTooltip({ x: px, y: py, snapshot: snapshots[clamped] });
  }

  // ─── Loading / empty ──────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          {PERIODS.map((p) => (
            <div
              key={p.value}
              className="h-6 w-10 rounded bg-muted animate-pulse"
            />
          ))}
        </div>
        <div className="aspect-15/4 min-h-40 rounded bg-muted animate-pulse" />
      </div>
    );
  }

  if (!snapshots.length) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          {PERIODS.map((p) => (
            <button
              key={p.value}
              onClick={() => setPeriod(p.value)}
              className={cn(
                "h-6 px-2 rounded text-xs font-medium transition-colors",
                p.value === period
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex aspect-15/4 min-h-40 items-center justify-center rounded border border-dashed text-sm text-muted-foreground">
          No equity history yet. Make some trades to see your performance.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Period selector */}
      <div className="flex items-center gap-1">
        {PERIODS.map((p) => (
          <button
            key={p.value}
            onClick={() => setPeriod(p.value)}
            className={cn(
              "h-7 px-3 rounded text-xs font-medium transition-colors",
              p.value === period
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* SVG chart */}
      <div className="relative">
        <svg
          viewBox={`0 0 ${VWIDTH} ${VHEIGHT}`}
          className="w-full h-auto"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setTooltip(null)}
          style={{ cursor: "crosshair" }}
        >
          {/* Grid lines */}
          {yTicks.map((tick, i) => {
            const y = yScale(tick);
            return (
              <g key={i}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={VWIDTH - PAD.right}
                  y2={y}
                  stroke="currentColor"
                  strokeOpacity="0.1"
                  strokeWidth="1"
                />
                <text
                  x={PAD.left - 4}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="9"
                  fill="currentColor"
                  fontFamily="inherit"
                  className="text-[9px] fill-muted-foreground"
                >
                  {formatCurrency(tick)}
                </text>
              </g>
            );
          })}

          {/* Area fill */}
          <polygon
            points={`${PAD.left},${yScale(points[0])} ${polylinePoints} ${VWIDTH - PAD.right},${yScale(points[points.length - 1])} ${VWIDTH - PAD.right},${VHEIGHT - PAD.bottom} ${PAD.left},${VHEIGHT - PAD.bottom}`}
            fill="url(#greenGradient)"
            opacity="0.15"
          />

          {/* Line */}
          <polyline
            points={polylinePoints}
            fill="none"
            stroke="#22c55e"
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Gradient definition */}
          <defs>
            <linearGradient id="greenGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22c55e" stopOpacity="0.4" />
              <stop offset="100%" stopColor="#22c55e" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Hover dot */}
          {tooltip && (
            <>
              <line
                x1={tooltip.x}
                y1={PAD.top}
                x2={tooltip.x}
                y2={VHEIGHT - PAD.bottom}
                stroke="currentColor"
                strokeOpacity="0.2"
                strokeWidth="1"
              />
              <circle
                cx={tooltip.x}
                cy={tooltip.y}
                r="4"
                fill="#22c55e"
                stroke="white"
                strokeWidth="1.5"
              />
            </>
          )}
        </svg>

        {/* Tooltip card */}
        {tooltip && (
          <div
            className="absolute pointer-events-none bg-background/95 border rounded px-2 py-1 text-xs shadow-sm"
            style={{
              left: `${(tooltip.x / VWIDTH) * 100}%`,
              top: `${(tooltip.y / VHEIGHT) * 100}%`,
              transform: "translate(-50%, -120%)",
            }}
          >
            <div className="font-semibold text-foreground">
              {formatCurrency(tooltip.snapshot.equity)}
            </div>
            <div className="text-muted-foreground text-[10px]">
              {formatDate(tooltip.snapshot.snapshotAt, period)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
