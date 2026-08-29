"use client";

import * as React from "react";
import { type MarketState, type Quote } from "@/lib/market-data/types";

type MarketStreamPayload =
  | { type: "quote" | "quote:tick"; data?: Quote }
  | { type: "alert" | "alert:triggered"; data?: unknown }
  | { type: "pong"; data?: unknown }
  | { type: "pricing"; message?: string };

type YahooPricingData = {
  id?: string;
  price?: number;
  time?: number;
  currency?: string;
  exchange?: string;
  marketHours?: number;
  changePercent?: number;
  dayVolume?: number;
  dayHigh?: number;
  dayLow?: number;
  change?: number;
  shortName?: string;
  openPrice?: number;
  previousClose?: number;
  marketCap?: number;
};

export type MarketStreamTransport = "none" | "websocket" | "sse";
export type MarketStreamStatus = "idle" | "connecting" | "open" | "error";

interface MarketStreamState {
  transport: MarketStreamTransport;
  status: MarketStreamStatus;
}

interface UseMarketStreamOptions {
  symbols: readonly string[];
  enabled?: boolean;
  onQuote?: (quote: Quote) => void;
  onAlert?: (alert: unknown) => void;
}

const DEFAULT_MARKET_STREAM_WS_PATH = "/api/v1/market/ws";
const DEFAULT_MARKET_STREAM_SSE_PATH = "/api/v1/market/stream";
const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const INITIAL_WEBSOCKET_FALLBACK_MS = 5_000;
const MARKET_STREAM_WS_URL_ENV = process.env.NEXT_PUBLIC_MARKET_STREAM_WS_URL;

function normalizeSymbols(symbols: readonly string[]): string[] {
  return Array.from(
    new Set(
      symbols
        .map((symbol) => symbol.trim().toUpperCase())
        .filter((symbol) => symbol.length > 0),
    ),
  ).sort();
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function readVarint(
  bytes: Uint8Array,
  offset: number,
): { value: number; offset: number } {
  let value = 0;
  let multiplier = 1;
  let currentOffset = offset;

  while (currentOffset < bytes.length) {
    const byte = bytes[currentOffset];
    value += (byte & 0x7f) * multiplier;
    currentOffset += 1;

    if ((byte & 0x80) === 0) {
      return { value, offset: currentOffset };
    }

    multiplier *= 128;
  }

  throw new Error("Invalid protobuf varint");
}

function decodeZigZag(value: number): number {
  return value % 2 === 0 ? value / 2 : -((value + 1) / 2);
}

function readFloat(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(
    offset,
    true,
  );
}

function readDouble(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(
    offset,
    true,
  );
}

function readString(bytes: Uint8Array, offset: number, length: number): string {
  return new TextDecoder().decode(bytes.slice(offset, offset + length));
}

function skipProtobufField(
  bytes: Uint8Array,
  offset: number,
  wireType: number,
): number {
  if (wireType === 0) return readVarint(bytes, offset).offset;
  if (wireType === 1) return offset + 8;
  if (wireType === 2) {
    const length = readVarint(bytes, offset);
    return length.offset + Number(length.value);
  }
  if (wireType === 5) return offset + 4;

  throw new Error(`Unsupported protobuf wire type: ${wireType}`);
}

function decodeYahooPricingData(message: string): YahooPricingData | null {
  try {
    const bytes = base64ToBytes(message);
    const data: YahooPricingData = {};
    let offset = 0;

    while (offset < bytes.length) {
      const key = readVarint(bytes, offset);
      offset = key.offset;

      const fieldNumber = Math.floor(key.value / 8);
      const wireType = key.value % 8;

      if (wireType === 2) {
        const length = readVarint(bytes, offset);
        offset = length.offset;
        const value = readString(bytes, offset, Number(length.value));
        offset += Number(length.value);

        if (fieldNumber === 1) data.id = value;
        else if (fieldNumber === 4) data.currency = value;
        else if (fieldNumber === 5) data.exchange = value;
        else if (fieldNumber === 13) data.shortName = value;
        continue;
      }

      if (wireType === 5) {
        const value = readFloat(bytes, offset);
        offset += 4;

        if (fieldNumber === 2) data.price = value;
        else if (fieldNumber === 8) data.changePercent = value;
        else if (fieldNumber === 10) data.dayHigh = value;
        else if (fieldNumber === 11) data.dayLow = value;
        else if (fieldNumber === 12) data.change = value;
        else if (fieldNumber === 15) data.openPrice = value;
        else if (fieldNumber === 16) data.previousClose = value;
        continue;
      }

      if (wireType === 0) {
        const value = readVarint(bytes, offset);
        offset = value.offset;

        if (fieldNumber === 3) data.time = decodeZigZag(value.value);
        else if (fieldNumber === 7) data.marketHours = Number(value.value);
        else if (fieldNumber === 9) data.dayVolume = decodeZigZag(value.value);
        continue;
      }

      if (wireType === 1) {
        const value = readDouble(bytes, offset);
        offset += 8;

        if (fieldNumber === 33) data.marketCap = value;
        continue;
      }

      offset = skipProtobufField(bytes, offset, wireType);
    }

    return data;
  } catch {
    return null;
  }
}

function yahooMarketHoursToMarketState(marketHours?: number): MarketState {
  if (marketHours === 0) return "PRE";
  if (marketHours === 1) return "REGULAR";
  if (marketHours === 2 || marketHours === 3) return "POST";

  return "CLOSED";
}

function inferYahooCurrency(data: YahooPricingData): string {
  if (data.currency) return data.currency;
  if (data.exchange === "TOR" || data.id?.endsWith(".TO")) return "CAD";

  return "USD";
}

export function decodeYahooPricingMessage(message: string): Quote | null {
  const data = decodeYahooPricingData(message);
  if (!data?.id || typeof data.price !== "number") return null;

  const previousClose = data.previousClose ?? data.price - (data.change ?? 0);
  const change = data.change ?? data.price - previousClose;
  const changePercent =
    data.changePercent ?? (previousClose ? (change / previousClose) * 100 : 0);

  return {
    symbol: data.id,
    shortName: data.shortName ?? data.id,
    longName: data.shortName ?? data.id,
    price: data.price,
    previousClose,
    change,
    changePercent,
    open: data.openPrice ?? data.price,
    high: data.dayHigh ?? data.price,
    low: data.dayLow ?? data.price,
    volume: data.dayVolume ?? 0,
    marketCap: data.marketCap,
    currency: inferYahooCurrency(data),
    exchange: data.exchange ?? "",
    exchangeName: data.exchange ?? "",
    marketState: yahooMarketHoursToMarketState(data.marketHours),
    updatedAt: data.time ? new Date(data.time).toISOString() : new Date().toISOString(),
  };
}

function buildUrl(rawUrl: string, symbols: readonly string[]): string {
  const url = new URL(rawUrl, window.location.href);
  url.searchParams.set("symbols", symbols.join(","));

  return url.toString();
}

function buildWebSocketUrl(
  rawUrl: string,
  symbols: readonly string[],
  baseUrl = window.location.href,
): string {
  const url = new URL(rawUrl, baseUrl);

  if (url.protocol === "http:") {
    url.protocol = "ws:";
  } else if (url.protocol === "https:") {
    url.protocol = "wss:";
  }

  url.searchParams.set("symbols", symbols.join(","));
  return url.toString();
}

export function buildMarketStreamWebSocketUrls(
  symbols: readonly string[],
  options: {
    configuredUrl?: string;
    baseUrl?: string;
  } = {},
): string[] {
  const baseUrl = options.baseUrl ?? window.location.href;
  const configuredUrl = options.configuredUrl ?? MARKET_STREAM_WS_URL_ENV;
  const urls: string[] = [];

  if (configuredUrl?.trim()) {
    urls.push(buildWebSocketUrl(configuredUrl, symbols, baseUrl));
  }

  const localFallbackUrl = buildWebSocketUrl(
    DEFAULT_MARKET_STREAM_WS_PATH,
    symbols,
    baseUrl,
  );
  if (!urls.includes(localFallbackUrl)) {
    urls.push(localFallbackUrl);
  }

  return urls;
}

function isQuote(value: unknown): value is Quote {
  if (typeof value !== "object" || value === null) return false;

  const candidate = value as Partial<Quote>;
  return (
    typeof candidate.symbol === "string" &&
    typeof candidate.price === "number" &&
    Number.isFinite(candidate.price)
  );
}

function parseStreamPayload(raw: string): MarketStreamPayload | null {
  try {
    const parsed = JSON.parse(raw) as MarketStreamPayload;
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

function isYahooFinanceStreamerUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname === "streamer.finance.yahoo.com";
  } catch {
    return false;
  }
}

function buildWebSocketSubscribeMessage(
  rawUrl: string,
  symbols: readonly string[],
): string {
  return JSON.stringify(
    isYahooFinanceStreamerUrl(rawUrl)
      ? { subscribe: symbols }
      : { type: "subscribe", symbols },
  );
}

type MarketStreamSubscriber = {
  symbols: Set<string>;
  onQuote: (quote: Quote) => void;
  onAlert: (alert: unknown) => void;
};

const IDLE_MARKET_STREAM_STATE: MarketStreamState = {
  transport: "none",
  status: "idle",
};

function getAlertSymbol(alert: unknown): string | null {
  if (typeof alert !== "object" || alert === null) return null;

  const candidate = alert as { symbol?: unknown };
  return typeof candidate.symbol === "string"
    ? candidate.symbol.toUpperCase()
    : null;
}

type MarketStreamClientOptions = {
  configuredWebSocketUrl?: string;
  baseUrl?: string;
};

export class MarketStreamClient {
  private subscribers = new Map<number, MarketStreamSubscriber>();
  private stateListeners = new Set<() => void>();
  private nextSubscriberId = 1;
  private state: MarketStreamState = IDLE_MARKET_STREAM_STATE;
  private activeCleanup: (() => void) | undefined;
  private reconnectTimer: number | undefined;
  private updateTimer: number | undefined;
  private reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
  private activeSymbolsKey = "";
  private connectionGeneration = 0;
  private activeSocket: WebSocket | null = null;
  private activeWebSocketUrl: string | null = null;

  constructor(private readonly options: MarketStreamClientOptions = {}) {}

  getSnapshot = (): MarketStreamState => this.state;

  subscribeState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  subscribe({
    symbols,
    onQuote,
    onAlert,
  }: {
    symbols: readonly string[];
    onQuote: (quote: Quote) => void;
    onAlert: (alert: unknown) => void;
  }): () => void {
    const subscriberId = this.nextSubscriberId;
    this.nextSubscriberId += 1;

    this.subscribers.set(subscriberId, {
      symbols: new Set(normalizeSymbols(symbols)),
      onQuote,
      onAlert,
    });
    this.scheduleSubscriptionSync();

    return () => {
      this.subscribers.delete(subscriberId);
      this.scheduleSubscriptionSync();
    };
  }

  private setState(nextState: MarketStreamState) {
    if (
      this.state.transport === nextState.transport &&
      this.state.status === nextState.status
    ) {
      return;
    }

    this.state = nextState;
    for (const listener of this.stateListeners) {
      listener();
    }
  }

  private scheduleSubscriptionSync() {
    if (this.updateTimer !== undefined) {
      window.clearTimeout(this.updateTimer);
    }

    this.updateTimer = window.setTimeout(() => {
      this.updateTimer = undefined;
      this.syncSubscriptions();
    }, 0);
  }

  private syncSubscriptions() {
    const symbols = this.getActiveSymbols();
    const symbolsKey = symbols.join(",");

    if (symbols.length === 0) {
      this.activeSymbolsKey = "";
      this.stopConnection();
      this.setState(IDLE_MARKET_STREAM_STATE);
      return;
    }

    if (this.activeCleanup) {
      if (symbolsKey === this.activeSymbolsKey) {
        return;
      }

      this.activeSymbolsKey = symbolsKey;

      if (this.state.transport === "websocket") {
        this.sendWebSocketSubscription(symbols);
        return;
      }

      this.startConnection(symbols);
      return;
    }

    this.activeSymbolsKey = symbolsKey;
    this.startConnection(symbols);
  }

  private getActiveSymbols(): string[] {
    return Array.from(
      new Set(
        Array.from(this.subscribers.values()).flatMap((subscriber) =>
          Array.from(subscriber.symbols),
        ),
      ),
    ).sort();
  }

  private stopConnection() {
    this.connectionGeneration += 1;

    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    this.activeCleanup?.();
    this.activeCleanup = undefined;
    this.activeSocket = null;
    this.activeWebSocketUrl = null;
  }

  private sendWebSocketSubscription(symbols: readonly string[]) {
    if (
      !this.activeSocket ||
      !this.activeWebSocketUrl ||
      this.state.transport !== "websocket" ||
      this.state.status !== "open"
    ) {
      return;
    }

    try {
      this.activeSocket.send(
        buildWebSocketSubscribeMessage(this.activeWebSocketUrl, symbols),
      );
    } catch {
      this.activeSocket.close();
    }
  }

  private startConnection(symbols: readonly string[]) {
    this.stopConnection();
    this.reconnectDelay = INITIAL_RECONNECT_DELAY_MS;

    const connectionGeneration = this.connectionGeneration;
    const webSocketUrls = buildMarketStreamWebSocketUrls(symbols, {
      configuredUrl: this.options.configuredWebSocketUrl,
      baseUrl: this.options.baseUrl,
    });

    const isCurrentConnection = () =>
      connectionGeneration === this.connectionGeneration;

    const handleMessage = (raw: string) => {
      if (!isCurrentConnection()) return;

      const payload = parseStreamPayload(raw);
      if (!payload) return;

      if (payload.type === "pricing") {
        if (typeof payload.message === "string") {
          const quote = decodeYahooPricingMessage(payload.message);
          if (quote) this.notifyQuote(quote);
        }
        return;
      }

      if (payload.type === "quote" || payload.type === "quote:tick") {
        if (isQuote(payload.data)) {
          this.notifyQuote(payload.data);
        }
        return;
      }

      if (payload.type === "alert" || payload.type === "alert:triggered") {
        this.notifyAlert(payload.data);
      }
    };

    const connectSse = () => {
      if (!isCurrentConnection()) return;

      const source = new EventSource(
        buildUrl(DEFAULT_MARKET_STREAM_SSE_PATH, symbols),
      );

      this.setState({ transport: "sse", status: "connecting" });

      source.onopen = () => {
        if (isCurrentConnection()) {
          this.setState({ transport: "sse", status: "open" });
        }
      };

      source.onmessage = (event) => handleMessage(event.data);

      source.onerror = () => {
        if (isCurrentConnection()) {
          this.setState({ transport: "sse", status: "error" });
        }
      };

      this.activeCleanup = () => source.close();
    };

    const scheduleWebSocketReconnect = (connectWebSocket: () => void) => {
      const delay = this.reconnectDelay;
      this.reconnectDelay = Math.min(
        this.reconnectDelay * 2,
        MAX_RECONNECT_DELAY_MS,
      );
      this.reconnectTimer = window.setTimeout(connectWebSocket, delay);
    };

    const connectWebSocket = (urlIndex = 0) => {
      if (!isCurrentConnection()) return;

      const webSocketUrl = webSocketUrls[urlIndex];
      if (!webSocketUrl) {
        connectSse();
        return;
      }

      let opened = false;
      let didFallback = false;
      const socket = new WebSocket(webSocketUrl);
      this.activeSocket = socket;
      this.activeWebSocketUrl = webSocketUrl;
      const fallbackTimer = window.setTimeout(() => {
        if (!opened) {
          fallbackToNextTransport();
        }
      }, INITIAL_WEBSOCKET_FALLBACK_MS);

      const fallbackToNextTransport = () => {
        if (!isCurrentConnection() || didFallback) return;

        didFallback = true;
        window.clearTimeout(fallbackTimer);
        socket.close();

        if (urlIndex + 1 < webSocketUrls.length) {
          connectWebSocket(urlIndex + 1);
        } else {
          connectSse();
        }
      };

      this.setState({ transport: "websocket", status: "connecting" });

      socket.onopen = () => {
        if (!isCurrentConnection()) return;

        opened = true;
        this.reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
        window.clearTimeout(fallbackTimer);

        this.setState({ transport: "websocket", status: "open" });
        this.sendWebSocketSubscription(this.getActiveSymbols());
      };

      socket.onmessage = (event) => {
        if (typeof event.data === "string") {
          handleMessage(event.data);
        }
      };

      socket.onerror = () => {
        if (isCurrentConnection()) {
          this.setState({ transport: "websocket", status: "error" });
        }

        if (!opened) {
          fallbackToNextTransport();
        }
      };

      socket.onclose = () => {
        window.clearTimeout(fallbackTimer);
        if (!isCurrentConnection() || didFallback) return;

        if (opened) {
          this.setState({ transport: "websocket", status: "connecting" });
          scheduleWebSocketReconnect(() => connectWebSocket(urlIndex));
          return;
        }

        fallbackToNextTransport();
      };

      this.activeCleanup = () => {
        window.clearTimeout(fallbackTimer);
        socket.close();
      };
    };

    connectWebSocket();
  }

  private notifyQuote(quote: Quote) {
    const symbol = quote.symbol.toUpperCase();

    for (const subscriber of this.subscribers.values()) {
      if (subscriber.symbols.has(symbol)) {
        subscriber.onQuote(quote);
      }
    }
  }

  private notifyAlert(alert: unknown) {
    const symbol = getAlertSymbol(alert);

    for (const subscriber of this.subscribers.values()) {
      if (!symbol || subscriber.symbols.has(symbol)) {
        subscriber.onAlert(alert);
      }
    }
  }
}

let sharedMarketStreamClient: MarketStreamClient | null = null;

function getSharedMarketStreamClient(): MarketStreamClient {
  sharedMarketStreamClient ??= new MarketStreamClient();
  return sharedMarketStreamClient;
}

export function useMarketStream({
  symbols,
  enabled = true,
  onQuote,
  onAlert,
}: UseMarketStreamOptions): MarketStreamState {
  const client = getSharedMarketStreamClient();
  const normalizedSymbols = React.useMemo(
    () => normalizeSymbols(symbols),
    [symbols.join(",")],
  );
  const symbolsKey = normalizedSymbols.join(",");
  const isActive = enabled && normalizedSymbols.length > 0;
  const onQuoteRef = React.useRef(onQuote);
  const onAlertRef = React.useRef(onAlert);
  const state = React.useSyncExternalStore(
    client.subscribeState,
    client.getSnapshot,
    client.getSnapshot,
  );

  React.useEffect(() => {
    onQuoteRef.current = onQuote;
  }, [onQuote]);

  React.useEffect(() => {
    onAlertRef.current = onAlert;
  }, [onAlert]);

  React.useEffect(() => {
    if (!isActive) return;

    return client.subscribe({
      symbols: normalizedSymbols,
      onQuote: (quote) => onQuoteRef.current?.(quote),
      onAlert: (alert) => onAlertRef.current?.(alert),
    });
  }, [client, isActive, symbolsKey, normalizedSymbols]);

  return isActive ? state : IDLE_MARKET_STREAM_STATE;
}
