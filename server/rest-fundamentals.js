import {
  deriveRatiosFromStatements,
  ingestProviderRatios,
  ratioNumber,
} from "../shared/fundamentals.js";

export function ownership(rows, retrievedAt) {
  if (!Array.isArray(rows)) return {};
  const dated = rows
    .flatMap((r) => (Array.isArray(r?.history) ? r.history : []))
    .map((h) => Date.parse(h.period))
    .filter(Number.isFinite);
  if (!dated.length) return {};
  const promoters = rows.find((r) => /^promoters?$/i.test(r?.category?.trim()));
  const latest = Math.max(...dated);
  const record = promoters?.history?.find(
    (h) => Date.parse(h.period) === latest,
  );
  const pct = ratioNumber(record?.value);
  if (pct == null || pct < 0 || pct > 100) return {};
  return {
    promoterHolding: pct,
    promoterHoldingAsOf: record.period,
    promoterHoldingSource: "Upstox shareholdings",
    promoterHoldingUnit: "%",
    promoterHoldingBasis: "Quarterly",
    promoterHoldingRetrievedAt: retrievedAt,
  };
}

export function dividends(events, retrievedAt) {
  if (!Array.isArray(events) || !events.length) return {};
  const end = new Date(Date.parse(retrievedAt) + 330 * 60000)
    .toISOString()
    .slice(0, 10);
  const start = new Date(end);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  let total = 0;
  const seen = new Set();
  for (const event of events) {
    if (!/dividend|bonus|split/i.test(event?.name)) continue;
    const date = Date.parse(
      event.expiry_date ||
        event.event_details?.find((r) => /^ex dividend date$/i.test(r.name))
          ?.value,
    );
    if (!Number.isFinite(date)) return {};
    if (date <= start.getTime() || date > Date.parse(end)) continue;
    // Unadjusted payouts before a split/bonus are not directly comparable.
    if (!/^dividend$/i.test(event.name)) return {};
    const amount = ratioNumber(event.amount);
    if (amount == null || amount < 0) return {};
    const id = JSON.stringify(event);
    if (!seen.has(id)) total += amount;
    seen.add(id);
  }
  return {
    trailingDividend: Number(total.toFixed(6)),
    dividendThrough: end,
    dividendChecked: retrievedAt,
  };
}

export async function companyRatios(stock, basis, get) {
  const isin = stock.key.split("|")[1];
  const base = "/v2/fundamentals/" + encodeURIComponent(isin) + "/";
  const sections = [
    "key-ratios",
    "income-statement?type=" + basis + "&time_period=yearly&fs=true",
    "balance-sheet?type=" + basis + "&fs=true",
    "share-holdings",
    "corporate-actions",
  ];
  const results = await Promise.allSettled(
    sections.map((section) => get(base + section)),
  );
  const error = results.find(
    (r) =>
      r.status === "rejected" &&
      [401, 403, 429, 503].includes(r.reason?.status),
  );
  if (error) throw error.reason;
  const [primary, income, balance, holders, actions] = results.map(
    (r) => r.value,
  );
  const data = Array.isArray(primary) ? primary : [];
  const retrievedAt = new Date().toISOString();
  const ratios = ingestProviderRatios(data, {
    symbol: stock.symbol,
    isin,
    retrievedAt,
  });
  const partial = results.some((r) => r.status === "rejected");
  const calculated = deriveRatiosFromStatements({
    stock: ratios,
    incomePayload: income?.type === basis ? income : null,
    balancePayload: balance?.type === basis ? balance : null,
  });
  Object.assign(ratios, calculated);
  if (ratios.promoterHolding == null)
    Object.assign(ratios, ownership(holders, retrievedAt));
  if (ratios.dividendYield == null)
    Object.assign(ratios, dividends(actions, retrievedAt));
  if (!data.length && !results.slice(1).some((r) => r.status === "fulfilled"))
    throw results[0].reason || results[1].reason;
  return {
    data,
    ratios,
    partial,
    warning: partial ? "Some financial records could not be refreshed." : null,
  };
}
