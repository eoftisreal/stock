import { gunzipSync } from "node:zlib";
import { mkdir, writeFile, rename } from "node:fs/promises";
const url =
  "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz";
try {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`Download returned HTTP ${response.status}`);
  let bytes = Buffer.from(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  const raw = JSON.parse(bytes.toString("utf8"));
  const rows = raw
    .filter(
      (r) =>
        r.segment === "NSE_EQ" &&
        r.instrument_type === "EQ" &&
        r.trading_symbol &&
        r.instrument_key,
    )
    .map((r) => ({
      symbol: r.trading_symbol,
      key: r.instrument_key,
      name: r.name || r.trading_symbol,
      instrumentType: /\bETF\b|EXCHANGE TRADED/i.test(r.name || "")
        ? "ETF"
        : r.instrument_type,
    }));
  if (rows.length < 100)
    throw Error("Unexpected catalogue format; existing file was not changed.");
  const unique = [...new Map(rows.map((r) => [r.symbol, r])).values()].sort(
    (a, b) => a.symbol.localeCompare(b.symbol),
  );
  const directory = new URL("../data/", import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(
    new URL("instruments.json.tmp", directory),
    JSON.stringify(unique, null, 2),
  );
  await rename(
    new URL("instruments.json.tmp", directory),
    new URL("instruments.json", directory),
  );
  console.log(
    `Saved ${unique.length} NSE EQ instruments. Restart the backend to load them. Catalogue may include ETFs; use a curated universe for company-only research.`,
  );
} catch (e) {
  console.error(`Instrument sync failed: ${e.message}`);
  process.exitCode = 1;
}
