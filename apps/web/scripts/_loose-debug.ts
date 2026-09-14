import { marketDataService } from "../lib/market-data/market-data-service";
import { loadHistoricalReplay } from "../lib/trading-engine/historical-replay";
import { expandSessionRange } from "../lib/trading-engine/historical-replay";
import { resolveTradingProfileSnapshot } from "../lib/trading-engine/trading-profile";
import * as fs from "node:fs";

const profileJson = JSON.parse(fs.readFileSync("/tmp/loose-profile.json", "utf8").replace(/^.*DEFAULT/, "DEFAULT"));
const profile = resolveTradingProfileSnapshot(profileJson);
const sessions = expandSessionRange({ from: "2026-09-08", to: "2026-09-12", symbols: ["SHOP.TO"] });
console.log("sessions:", sessions.length, sessions.map(s => s.sessionDate));

const snapshot = await loadHistoricalReplay({
  profile,
  sessions,
  randomSeed: "seed-debug",
  now: new Date("2026-09-14T14:00:00.000Z"),
}, {
  marketDataService,
  logger: { warn: (...a) => console.error("warn:", ...a), error: (...a) => console.error("err:", ...a) } as unknown as Console,
});

console.log("barsCount:", snapshot.barsBySymbol["SHOP.TO"]?.length ?? 0);
console.log("signalsBySession:", Object.fromEntries(Object.entries(snapshot.signalsBySession).map(([k, v]) => [k, v.length])));
