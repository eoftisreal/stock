import { FIELDS, metricState } from "./screen.js";

export const groups = [
  ["Valuation", ["pe", "pb", "marketCap", "dividendYield"]],
  ["Profitability", ["roe", "roce", "opm", "eps"]],
  ["Growth", ["salesGrowth", "profitGrowth"]],
  ["Debt & ownership", ["debtEquity", "promoterHolding"]],
  ["Market data", ["price", "change", "volume", "high52", "low52"]],
];

const quotes = new Set(["price", "change", "volume", "high52", "low52"]);
const tradingDay = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
});
function recorded(value) {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  return /unknown|not disclosed|unavailable/.test(text) ? "" : text;
}

function mismatch(base, row, key) {
  if (quotes.has(key)) {
    const day = (stock) => {
      const time = Date.parse(stock[key + "AsOf"] || stock.quoteTime);
      return Number.isFinite(time) ? tradingDay.format(time) : null;
    };
    const a = day(base),
      b = day(row);
    if (a && b && a !== b) return "Different dates";
  }
  for (const suffix of ["Unit", "Basis", "AsOf"]) {
    if (quotes.has(key) && suffix !== "Unit") continue;
    const fallback = { AsOf: "asOf", Basis: "basis" }[suffix];
    const read = (stock) =>
      recorded(stock[key + suffix] ?? (fallback ? stock[fallback] : ""));
    const a = read(base),
      b = read(row);
    if (a && b && a !== b)
      return {
        Unit: "Different units",
        Basis: "Different basis",
        AsOf: "Different periods",
      }[suffix];
  }
  return null;
}

// Signed differences use the same precision as the displayed values.
export function compareMetric(base, row, key) {
  const state = metricState(row, key);
  if (state !== "valid") return { state, delta: null };
  if (row === base || metricState(base, key) !== "valid")
    return { state, delta: null };
  const reason = mismatch(base, row, key);
  if (reason) return { state, delta: null, reason };
  const digits = ["marketCap", "volume"].includes(key) ? 0 : 2;
  const round = (n) =>
    Number(
      n.toLocaleString("en-US", {
        useGrouping: false,
        maximumFractionDigits: digits,
      }),
    );
  return {
    state,
    delta: round(round(row[key]) - round(base[key])),
    unit: FIELDS[key][1] === "%" ? "pp" : FIELDS[key][1],
  };
}
