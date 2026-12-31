import { metricProvenance } from "../shared/fundamentals.js";

export function displayMetric(row, field) {
  const info = metricProvenance(row, field);
  const source = info.source
    .replace(
      "Upstox Fundamentals (provider-reported)",
      "Reported company ratios",
    )
    .replace("Upstox Quotes", "Market quotes")
    .replace("Calculated from Upstox statements", "Financial statements")
    .replace("Upstox shareholdings", "Shareholding pattern")
    .replace("Calculated from Upstox dividends", "Dividend history");
  const { dataset, ...inputs } = info.inputs || {};
  return {
    ...info,
    source,
    url: /^https:\/\/([^/]+\.)?upstox\.com\//i.test(info.url) ? null : info.url,
    inputs,
  };
}

export function metricDetails(row, field) {
  const info = displayMetric(row, field);
  const period = /^\d{4}-\d\d-\d\dT/.test(info.period)
    ? formatAsOfTime(info.period)
    : info.period;
  return [
    info.source,
    period,
    info.basis,
    info.retrievedAt && "Updated " + formatAsOfTime(info.retrievedAt),
  ]
    .filter((v) => v && v !== "Unknown")
    .join(" · ");
}

export const fmt = (v) =>
  typeof v === "number" && Number.isFinite(v)
    ? v.toLocaleString("en-IN", { maximumFractionDigits: 2 })
    : "—";

export function fmtCompact(v, field = "") {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (field === "volume") {
    if (v >= 10000000) return `${(v / 10000000).toFixed(2)} Cr`;
    if (v >= 100000) return `${(v / 100000).toFixed(2)} L`;
    if (v >= 1000) return `${(v / 1000).toFixed(1)} K`;
    return v.toLocaleString("en-IN");
  }
  if (field === "marketCap") {
    return `₹${v.toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`;
  }
  if (["price", "high52", "low52", "eps"].includes(field)) {
    return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (
    [
      "change",
      "roe",
      "roce",
      "dividendYield",
      "salesGrowth",
      "profitGrowth",
      "opm",
      "promoterHolding",
    ].includes(field)
  ) {
    return `${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  }
  if (["pe", "pb", "debtEquity"].includes(field)) {
    return `${v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return fmt(v);
}

export function fmtDelta(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : "";
  const arrow = v > 0 ? "↑" : v < 0 ? "↓" : "•";
  return `${arrow} ${sign}${v.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

export function formatAsOfTime(isoOrTimestamp) {
  if (!isoOrTimestamp) return null;
  try {
    const d = new Date(isoOrTimestamp);
    if (!Number.isFinite(d.getTime()))
      return String(isoOrTimestamp).slice(0, 16);
    return d.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "short",
      day: "2-digit",
      timeZoneName: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return null;
  }
}

export function buildSparklinePoints(stock) {
  const { low52, high52, previousClose, open, low, high, price } = stock || {};
  const pts = [low52, previousClose, open, low, high, high52, price].filter(
    (x) => typeof x === "number" && Number.isFinite(x) && x > 0,
  );
  if (pts.length < 2 || price == null) return null;
  const series = [
    low52 ?? previousClose ?? price,
    previousClose ?? open ?? price,
    open ?? previousClose ?? price,
    low ?? price,
    high ?? price,
    price,
  ];
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const width = 76;
  const height = 22;
  const coords = series.map((val, idx) => {
    const x = (idx / (series.length - 1)) * width;
    const y = height - 3 - ((val - min) / span) * (height - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const rangePct =
    low52 != null && high52 != null && high52 > low52
      ? Math.max(0, Math.min(100, ((price - low52) / (high52 - low52)) * 100))
      : null;
  return {
    points: coords.join(" "),
    positive: (stock.change ?? 0) >= 0,
    rangePct,
  };
}

export async function api(path, signal) {
  let res;
  try {
    res = await fetch(path, { signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw Error(
      "Cannot reach the StockScope server. Check your connection and retry.",
    );
  }
  let body;
  try {
    body = await res.json();
  } catch {
    throw Error(
      "The server returned an unexpected response. Reload the app and try again.",
    );
  }
  if (!res.ok) {
    const e = Error(
      res.status === 429
        ? "Too many requests. Please try again shortly."
        : [401, 403, 503].includes(res.status)
          ? "Market data is temporarily unavailable. Please try again later."
          : "Could not load the requested data. Please try again.",
    );
    e.status = res.status;
    throw e;
  }
  if (body.partialError)
    body.partialError =
      "Some companies could not be updated. Please try again later.";
  return body;
}

export function download(name, text, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readStored(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
