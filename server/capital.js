import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

const archive = "https://nsearchives.nseindia.com/";
function reportUrls(day) {
  const stamp = day.split("-").reverse().join("");
  return [
    archive + "content/cm/NSE_CM_security_" + stamp + ".csv.gz",
    archive + "products/content/sec_bhavdata_full_" + stamp + ".csv",
  ];
}

// Both exchange reports use unquoted, fixed-column CSV. Refuse a schema
// change instead of silently reading a different field as issued shares.
export function capitalSnapshot(day, securities, prices) {
  const [header, ...list] = securities.trim().split(/\r?\n/);
  const [priceHeader, ...trades] = prices.trim().split(/\r?\n/);
  const fields = header.split(",");
  const columns = priceHeader.split(",").map((x) => x.trim());
  if (
    fields[1] !== "TckrSymb" ||
    fields[2] !== "SctySrs" ||
    fields[4] !== "ISIN" ||
    fields[15] !== "IssdCptl" ||
    columns[0] !== "SYMBOL" ||
    columns[1] !== "SERIES" ||
    columns[2] !== "DATE1" ||
    columns[8] !== "CLOSE_PRICE"
  )
    throw Error("Unexpected NSE report columns");
  const shares = new Map();
  for (const line of list) {
    const cells = line.split(",", 16);
    const [, symbol, series, , isin] = cells;
    const issued = Number(cells[15]);
    if (
      ["EQ", "BE"].includes(series) &&
      /^INE[A-Z0-9]{9}$/.test(isin) &&
      Number.isSafeInteger(issued) &&
      issued > 0
    )
      shares.set(symbol + "|" + series, { issued, isin });
  }
  const caps = Object.create(null);
  for (const line of trades) {
    const cells = line.split(",").map((s) => s.trim());
    const [symbol, series, date] = cells;
    const stock = shares.get(symbol + "|" + series);
    const close = Number(cells[8]);
    if (!stock || !Number.isFinite(close) || close <= 0) continue;
    if (Date.parse(date + " 00:00:00 UTC") !== Date.parse(day))
      throw Error("Mismatched trading date");
    const cap = (stock.issued * close) / 1e7;
    caps[stock.isin] = Number(cap.toFixed(4));
  }
  return { day, caps };
}

let current;
try {
  current = JSON.parse(
    readFileSync(new URL("../data/market-caps.json", import.meta.url), "utf8"),
  );
} catch {
  /* A new install can also bootstrap from the exchange. */
}
let pending,
  checkAt = 0;
async function refresh() {
  // Allow time for the end-of-day reports to be published in India.
  const session = new Date(Date.now() + 330 * 60000);
  if (session.getUTCHours() < 19) session.setUTCDate(session.getUTCDate() - 1);
  const signal = AbortSignal.timeout(6500);
  for (let i = 0; i < 7; i++, session.setUTCDate(session.getUTCDate() - 1)) {
    const day = session.toISOString().slice(0, 10);
    if (day <= current?.day) return;
    if ([0, 6].includes(session.getUTCDay())) continue;
    const [issues, prices] = reportUrls(day);
    const close = await fetch(prices, { signal });
    if (close.status === 404) continue;
    if (!close.ok) return;
    const file = await fetch(issues, { signal });
    if (!file.ok) return;
    const bytes = Buffer.from(await file.arrayBuffer());
    const csv = (bytes[0] === 31 ? gunzipSync(bytes) : bytes).toString("utf8");
    const snapshot = capitalSnapshot(day, csv, await close.text());
    if (Object.keys(snapshot.caps).length > 1800) current = snapshot;
    return;
  }
}

export async function marketCapitalisations() {
  if (process.env.NODE_ENV !== "test" && Date.now() >= checkAt) {
    pending ??= refresh()
      .catch(() =>
        console.warn("NSE reports unavailable. Keeping dated market caps."),
      )
      .finally(() => {
        checkAt = Date.now() + 3600000;
        pending = null;
      });
    await pending;
  }
  if (!current) return null;
  return { ...current, urls: reportUrls(current.day) };
}
