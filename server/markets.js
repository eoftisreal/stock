import { gunzipSync } from "node:zlib";

const mcxFile =
  "https://assets.upstox.com/market-quote/instruments/exchange/MCX.json.gz";
const indices = [
  { id: "nifty-50", label: "NIFTY 50", key: "NSE_INDEX|Nifty 50", unit: "pts" },
  { id: "sensex", label: "SENSEX", key: "BSE_INDEX|SENSEX", unit: "pts" },
  {
    id: "nifty-bank",
    label: "NIFTY BANK",
    key: "NSE_INDEX|Nifty Bank",
    unit: "pts",
  },
];
const crude = { id: "crude-oil", label: "CRUDE OIL", unit: "₹/bbl" };

export function crudeContracts(items) {
  return items
    .filter(
      (item) =>
        item.segment === "MCX_FO" &&
        item.instrument_type === "FUT" &&
        item.asset_symbol === "CRUDEOIL" &&
        /^MCX_FO\|\d+$/.test(item.instrument_key) &&
        Number.isSafeInteger(item.expiry),
    )
    .map((item) => ({ key: item.instrument_key, expiry: item.expiry }))
    .sort((a, b) => a.expiry - b.expiry);
}

let contracts = [],
  nextCheck = 0,
  pending;
async function refreshContracts() {
  try {
    const res = await fetch(mcxFile, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw Error("MCX catalogue unavailable");
    const bytes = Buffer.from(await res.arrayBuffer());
    const items = JSON.parse(
      (bytes[0] === 31 ? gunzipSync(bytes) : bytes).toString("utf8"),
    );
    const list = crudeContracts(items);
    if (!list.some((c) => c.expiry > Date.now()))
      throw Error("No current contracts");
    contracts = list;
    nextCheck = Date.now() + 6 * 60 * 60 * 1000;
  } catch {
    // Keep the last valid list during a brief outage, without using expired keys.
    nextCheck = Date.now() + 60000;
  }
}
export async function frontMonthCrude() {
  if (Date.now() >= nextCheck) {
    pending ??= refreshContracts().finally(() => {
      pending = null;
    });
    await pending;
  }
  return contracts.find((item) => item.expiry > Date.now());
}

function marketRow(instrument, quote) {
  const { id, label, unit, expiry } = instrument;
  const price = Number(quote?.last_price);
  const prev =
    Number(quote?.prev_close_price) > 0
      ? Number(quote.prev_close_price)
      : Number(quote?.cp) > 0
        ? Number(quote.cp)
        : Number.isFinite(quote?.net_change)
          ? price - quote.net_change
          : null;
  if (!Number.isFinite(price) || price <= 0)
    return { id, label, unit, expiry, error: "Quote unavailable" };
  const difference = Number.isFinite(prev) && prev > 0 ? price - prev : null;
  return {
    id,
    label,
    unit,
    expiry,
    price,
    difference,
    change: difference == null ? null : (difference / prev) * 100,
    quoteTime: quote.timestamp ?? quote.last_trade_time ?? null,
  };
}

export async function getOverview(fetchQuotes, findCrude = frontMonthCrude) {
  // An unavailable commodity contract must never hide the equity indices.
  const [equity, oil] = await Promise.allSettled([
    fetchQuotes(indices),
    (async () => {
      const contract = await findCrude();
      if (!contract) return { ...crude, error: "MCX contract unavailable" };
      const item = { ...crude, ...contract };
      const [quote] = await fetchQuotes([item]);
      return marketRow(item, quote);
    })(),
  ]);
  if (equity.status === "rejected" && oil.status === "rejected")
    throw equity.reason;
  const rows = indices.map((item, i) => marketRow(item, equity.value?.[i]));
  rows.push(oil.value ?? { ...crude, error: "MCX quote unavailable" });
  return { rows, fetchedAt: new Date().toISOString() };
}
