// Supplemental fields from public company pages; market cap is in INR crore,
// dividend yield and promoter holding are percentage points (not fractions).
function matchingCompany(html, symbol) {
  html = html.replaceAll("&amp;", "&").replaceAll("&#38;", "&");
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`NSE:\\s*${escaped}\\s*<`, "i").test(html);
}

function topRatio(html, label, unit) {
  const items = html.match(/<li\b[^>]*>[\s\S]*?<\/li>/gi) || [];
  const item = items.find((s) =>
    new RegExp(`<span\\b[^>]*>\\s*${label}\\s*</span>`, "i").test(s),
  );
  if (!item || !unit.test(item)) return null;
  const match = item.match(
    /<span\b[^>]*class="number"[^>]*>\s*(-?[\d,]+(?:\.\d+)?)\s*<\/span>/i,
  );
  const value = match ? Number(match[1].replaceAll(",", "")) : NaN;
  return Number.isFinite(value) ? value : null;
}

export function parseMarketCap(html, symbol) {
  if (!matchingCompany(html, symbol)) return null;
  const value = topRatio(html, "Market Cap", /\bCr\./i);
  return value > 0 ? value : null;
}

export function parseSupplementalFundamentals(html, symbol) {
  if (!matchingCompany(html, symbol)) return {};
  const out = {};
  const about = html.match(
    /<div\b[^>]*class="[^"]*\babout\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
  )?.[1];
  if (about) {
    const description = about
      .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, "")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/<[^>]*>/g, " ")
      .replaceAll("&amp;", "&")
      .replaceAll("&nbsp;", " ")
      .replaceAll("&#39;", "'")
      .replaceAll("&quot;", '"')
      .replace(/\s+/g, " ")
      .trim();
    if (description) out.companyProfile = description;
  }
  const marketCap = parseMarketCap(html, symbol);
  if (marketCap != null) out.marketCap = marketCap;
  const dividendYield = topRatio(html, "Dividend Yield", /%/);
  if (dividendYield != null && dividendYield >= 0)
    out.dividendYield = dividendYield;
  for (const [label, key, unit] of [
    ["Stock P/E", "pe", /<\/span>/],
    ["ROE", "roe", /%/],
    ["ROCE", "roce", /%/],
  ]) {
    const value = topRatio(html, label, unit);
    if (value != null) out[key] = value;
  }
  Object.assign(out, statementFundamentals(html, marketCap));

  const quarterly = html.match(
    /<div\b[^>]*id="quarterly-shp"[^>]*>[\s\S]*?<\/table>/i,
  )?.[0];
  if (quarterly) {
    const text = (s) =>
      s
        .replace(/<[^>]*>/g, " ")
        .replaceAll("&nbsp;", " ")
        .trim();
    const headers = [
      ...quarterly.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi),
    ].map((m) => text(m[1]));
    const periods = headers
      .map((label, index) => ({
        label,
        index,
        date: /^[A-Z][a-z]{2} \d{4}$/.test(label)
          ? Date.parse(`1 ${label}`)
          : NaN,
      }))
      .filter((p) => Number.isFinite(p.date));
    const latest = periods.sort((a, b) => b.date - a.date)[0];
    const rows = quarterly.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows) {
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(
        (m) => text(m[1]),
      );
      if (!/^Promoters(?:\s|\+|$)/i.test(cells[0] || "") || !latest) continue;
      const value = cells[latest.index]?.match(/^(\d+(?:\.\d+)?)\s*%$/);
      // Missing latest-quarter data must not silently use an older quarter or zero.
      if (value && Number(value[1]) <= 100) {
        out.promoterHolding = Number(value[1]);
        out.promoterHoldingAsOf = latest.label;
      }
      break;
    }
  }
  return out;
}

// Read only explicit statement rows. Growth compares matching annual periods;
// debt excludes other liabilities, and missing cells remain unavailable.
function statementFundamentals(html, marketCap) {
  const text = (s) =>
    s
      .replace(/<[^>]*>/g, " ")
      .replaceAll("&nbsp;", " ")
      .replaceAll("&amp;", "&")
      .replace(/\s+/g, " ")
      .trim();
  function table(id) {
    const section = html.match(
      new RegExp(`<section\\b[^>]*id="${id}"[^>]*>[\\s\\S]*?</section>`, "i"),
    )?.[0];
    const content =
      section?.match(/<table\b[^>]*>[\s\S]*?<\/table>/i)?.[0] || "";
    const headers = [...content.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map(
      (m) => text(m[1]),
    );
    const rows = (content.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || []).map(
      (row) =>
        [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
          text(m[1]),
        ),
    );
    const dates = headers
      .map((label, index) => ({
        label,
        index,
        date: /^[A-Z][a-z]{2} \d{4}$/.test(label)
          ? Date.parse(`1 ${label}`)
          : NaN,
      }))
      .filter((p) => Number.isFinite(p.date))
      .sort((a, b) => b.date - a.date);
    const number = (s) =>
      /^-?[\d,]+(?:\.\d+)?%?$/.test(s || "")
        ? Number(s.replaceAll(",", "").replace("%", ""))
        : null;
    return {
      dates,
      headers,
      inCrore: /Figures in Rs\.?\s*Crores/i.test(text(section || "")),
      value(label, index) {
        const row = rows.find((r) =>
          label.test((r[0] || "").replace(/\s*\+$/, "")),
        );
        return row && index >= 0 ? number(row[index]) : null;
      },
    };
  }
  const income = table("profit-loss"),
    balance = table("balance-sheet"),
    out = {};
  const annual = income.dates[0],
    latestBalance = balance.dates[0];
  const set = (key, value, period) => {
    if (value != null && Number.isFinite(value)) {
      out[key] = Number(value.toFixed(2));
      if (period) out[key + "AsOf"] = period;
    }
  };
  if (annual) {
    set("opm", income.value(/^OPM\s*%$/i, annual.index), annual.label);
    const trailing = income.headers.indexOf("TTM");
    const epsIndex = trailing >= 0 ? trailing : annual.index;
    set(
      "eps",
      income.value(/^EPS in Rs\.?$/i, epsIndex),
      income.headers[epsIndex],
    );
    if (out.eps != null) {
      out.epsUnit = "₹";
      out.epsInputs = {
        section: "profit-loss",
        row: "EPS in Rs",
        period: income.headers[epsIndex],
        reportedValue: out.eps,
        shareCount: null,
        shareCountBasis:
          "Weighted-average/basic/diluted share denominator not established from this page; do not infer from current shares",
        calculation: "Reported per-share figure; no crore conversion applied",
      };
    }
    const previous = income.dates.find(
      (p) =>
        Number(p.label.slice(-4)) === Number(annual.label.slice(-4)) - 1 &&
        p.label.slice(0, 3) === annual.label.slice(0, 3),
    );
    if (previous) {
      for (const [label, key] of [
        [/^(Sales|Revenue)$/i, "salesGrowth"],
        [/^Net Profit$/i, "profitGrowth"],
      ]) {
        const current = income.value(label, annual.index),
          prior = income.value(label, previous.index);
        if (current != null && prior != null && prior !== 0)
          set(key, ((current - prior) / Math.abs(prior)) * 100, annual.label);
      }
    }
  }
  if (latestBalance) {
    const capital = balance.value(/^Equity Capital$/i, latestBalance.index),
      reserves = balance.value(/^Reserves$/i, latestBalance.index),
      debt = balance.value(/^Borrowings?$/i, latestBalance.index);
    const equity =
      capital != null && reserves != null ? capital + reserves : null;
    if (equity > 0) {
      if (debt != null && debt >= 0)
        set("debtEquity", debt / equity, latestBalance.label);
      if (marketCap > 0 && balance.inCrore)
        set("pb", marketCap / equity, latestBalance.label);
    }
  }
  return out;
}

const pending = new Map();
const sourceCache = new Map();
let queue = Promise.resolve();
let nextRequestAt = 0;
let retrySourceAt = 0;

export function fetchSupplementalFundamentals(
  symbol,
  basis = "consolidated",
  refresh = false,
) {
  const pendingKey = `${symbol}:${basis}`;
  if (pending.has(pendingKey)) return pending.get(pendingKey);
  const cached = sourceCache.get(pendingKey);
  if (!refresh && cached?.expires > Date.now())
    return Promise.resolve(cached.value);
  // Space public-page requests to avoid bursts during universe loads.
  const start = queue.then(async () => {
    const delay = Math.max(0, nextRequestAt - Date.now());
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (Date.now() < retrySourceAt)
      throw Error("Market cap source is temporarily unavailable.");
    nextRequestAt = Date.now() + 350;
  });
  queue = start.catch(() => {});
  const request = start
    .then(async () => {
      const marketCapUrl = `https://www.screener.in/company/${encodeURIComponent(symbol)}/${basis === "consolidated" ? "consolidated/" : ""}`;
      const options = {
        headers: { Accept: "text/html" },
        signal: AbortSignal.timeout(8000),
      };
      const response = await fetch(marketCapUrl, options);
      if (response.status === 404 && basis === "consolidated") {
        const standalone = await fetchSupplementalFundamentals(
          symbol,
          "standalone",
          refresh,
        );
        return { ...standalone, supplementalBasis: basis };
      }
      if ([403, 429].includes(response.status))
        retrySourceAt = Date.now() + 5 * 60 * 1000;
      if (!response.ok)
        throw Error(`Market cap source returned HTTP ${response.status}.`);
      const html = await response.text();
      const fields = parseSupplementalFundamentals(html, symbol);
      if (!matchingCompany(html, symbol))
        throw Error("Supplemental company data is unavailable.");
      const retrievedAt = new Date().toISOString();
      for (const key of [
        "marketCap",
        "dividendYield",
        "promoterHolding",
        "pe",
        "pb",
        "roe",
        "roce",
        "opm",
        "debtEquity",
        "eps",
        "salesGrowth",
        "profitGrowth",
      ]) {
        if (fields[key] == null) continue;
        fields[`${key}Source`] = "Screener.in";
        fields[`${key}Url`] = marketCapUrl;
        fields[`${key}RetrievedAt`] = retrievedAt;
        fields[`${key}Basis`] = basis;
        fields[`${key}Inputs`] = {
          ...fields[`${key}Inputs`],
          dataset: marketCapUrl,
          symbol,
          section:
            fields[`${key}Inputs`]?.section ||
            (["eps", "opm", "salesGrowth", "profitGrowth"].includes(key)
              ? "profit-loss"
              : ["pb", "debtEquity"].includes(key)
                ? "balance-sheet"
                : key === "promoterHolding"
                  ? "quarterly-shp"
                  : "top-ratios"),
          reportedValue: fields[key],
        };
        fields[`${key}Url`] =
          `${marketCapUrl}#${fields[`${key}Inputs`].section}`;
      }
      // Some issuers have a valid consolidated page with no market quote.
      // Only copy company market cap, never mix standalone earnings or ROE.
      if (basis === "consolidated" && fields.marketCap == null) {
        try {
          const standalone = await fetchSupplementalFundamentals(
            symbol,
            "standalone",
            refresh,
          );
          if (standalone.marketCap != null) {
            for (const [key, value] of Object.entries(standalone))
              if (key.startsWith("marketCap")) fields[key] = value;
          }
        } catch {
          // Retain usable consolidated fields if the second page is unavailable.
        }
      }
      if (!Object.keys(fields).length)
        throw Error("Supplemental company data is unavailable.");
      const value = {
        ...fields,
        supplementalVersion: 3,
        supplementalBasis: basis,
        companyProfileSource: "Screener.in",
        companyProfileUrl: marketCapUrl,
        companyProfileRetrievedAt: retrievedAt,
      };
      if (sourceCache.size >= 500)
        sourceCache.delete(sourceCache.keys().next().value);
      sourceCache.set(pendingKey, {
        value,
        expires: Date.now() + 24 * 60 * 60 * 1000,
      });
      return value;
    })
    .finally(() => pending.delete(pendingKey));
  pending.set(pendingKey, request);
  return request;
}
