import { describe, expect, it } from "vitest";
import {
  buildMarketStreamWebSocketUrls,
  decodeYahooPricingMessage,
} from "../use-market-stream";

describe("buildMarketStreamWebSocketUrls", () => {
  const baseUrl = "http://localhost:3000/dashboard";

  it("tries configured websocket URL before the local websocket fallback", () => {
    expect(
      buildMarketStreamWebSocketUrls(["HBM.TO"], {
        configuredUrl: "wss://streamer.finance.yahoo.com/?version=2",
        baseUrl,
      }),
    ).toEqual([
      "wss://streamer.finance.yahoo.com/?version=2&symbols=HBM.TO",
      "ws://localhost:3000/api/v1/market/ws?symbols=HBM.TO",
    ]);
  });

  it("uses the local websocket fallback when no configured URL is set", () => {
    expect(
      buildMarketStreamWebSocketUrls(["AAPL", "MSFT"], {
        configuredUrl: "",
        baseUrl,
      }),
    ).toEqual(["ws://localhost:3000/api/v1/market/ws?symbols=AAPL%2CMSFT"]);
  });

  it("does not duplicate the local fallback when it is explicitly configured", () => {
    expect(
      buildMarketStreamWebSocketUrls(["AAPL"], {
        configuredUrl: "/api/v1/market/ws",
        baseUrl,
      }),
    ).toEqual(["ws://localhost:3000/api/v1/market/ws?symbols=AAPL"]);
  });
});

describe("decodeYahooPricingMessage", () => {
  it("maps Yahoo streamer pricing messages to app quotes", () => {
    const quote = decodeYahooPricingMessage(
      "CgZIQk0uVE8VUrgjQhigg++RiWgqA1RPUjAIOAFFZPwrwEie8jtl4KOQv9gBBA==",
    );

    expect(quote).toMatchObject({
      symbol: "HBM.TO",
      currency: "CAD",
      exchange: "TOR",
      marketState: "REGULAR",
    });
    expect(quote?.price).toBeGreaterThan(0);
  });
});
