import { readFileSync } from "node:fs";
const fallback = JSON.parse(
  readFileSync(
    new URL("../data/crude-contracts.json", import.meta.url),
    "utf8",
  ),
);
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
    .map((item) => ({
      ...item,
      asset_symbol:
        item.asset_symbol ??
        item.underlying_symbol ??
        item.trading_symbol?.split(" ")[0],
      expiry:
        typeof item.expiry === "string"
          ? Date.parse(item.expiry + "T23:59:59+05:30")
          : item.expiry,
    }))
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

let contracts = fallback,
  checkAt = 0;
export async function frontMonthCrude(get) {
  if (Date.now() >= checkAt) {
    try {
      const rows = await get(
        "/v2/instruments/search?query=CRUDEOIL&exchanges=MCX&segments=FUT&instrument_types=FUT&records=30",
      );
      const found = crudeContracts(rows).filter((r) => r.expiry > Date.now());
      if (!found.length) throw Error("No current contract");
      contracts = found;
      checkAt = Date.now() + 6 * 3600000;
    } catch {
      checkAt = Date.now() + 60000;
    }
  }
  return contracts.find((c) => c.expiry > Date.now());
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

export async function getOverview(fetchQuotes, findCrude) {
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
