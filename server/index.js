import express from "express";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  ingestProviderRatios,
  PROVENANCE_VERSION,
} from "../shared/fundamentals.js";
import { FIELDS, normalizeQuote } from "../shared/screen.js";
import { fetchSupplementalFundamentals } from "./market-cap.js";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

// Locate .env relative to this file, not the shell's current working directory.
const envPath = fileURLToPath(new URL("../.env", import.meta.url));
dotenv.config({ path: envPath });

const app = express();
const onRender = process.env.RENDER === "true";
const HOST = onRender ? "0.0.0.0" : "127.0.0.1";
const PORT = Number(process.env.PORT || 3001);
const TOKEN = (process.env.UPSTOX_ACCESS_TOKEN || "")
  .trim()
  .replace(/^(["'])(.*)\1$/s, "$2");
const PLACEHOLDERS = new Set([
  "YOUR_ACTUAL_UPSTOX_TOKEN",
  "replace_with_your_token",
  "your_token_here",
]);
const TOKEN_CONFIGURED = Boolean(TOKEN) && !PLACEHOLDERS.has(TOKEN);
const API_ORIGIN = "https://api.upstox.com";

app.disable("x-powered-by");
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const distIndex = fileURLToPath(new URL("../dist/index.html", import.meta.url));
const hasClient = existsSync(distIndex);

if (onRender) {
  const hostname = process.env.RENDER_EXTERNAL_HOSTNAME?.toLowerCase();
  if (!hostname)
    throw Error("Render did not provide RENDER_EXTERNAL_HOSTNAME.");
  if (!hasClient && process.env.NODE_ENV !== "test")
    throw Error("Missing dist/index.html. Run npm run build before starting.");

  app.get("/healthz", (_req, res) => {
    if (process.env.STOCKSCOPE_RELEASE)
      res.set("X-StockScope-Release", process.env.STOCKSCOPE_RELEASE);
    res.sendStatus(200);
  });
  app.set("trust proxy", 1);
  app.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.set("X-Frame-Options", "DENY");
    if (req.headers.host?.toLowerCase() !== hostname)
      return res.sendStatus(403);
    next();
  });
}

function localHost(value) {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(
      new URL(value).hostname,
    );
  } catch {
    return false;
  }
}

const requestWindows = new Map();
app.use("/api", (req, res, next) => {
  const { host, origin } = req.headers;
  const allowed = onRender
    ? !origin || origin === `https://${host}`
    : localHost(`http://${host}`) && (!origin || localHost(origin));
  if (!allowed || req.headers["sec-fetch-site"] === "cross-site")
    return res.status(403).json({ error: "Request origin is not allowed." });
  const now = Date.now(),
    key = req.ip;
  let entry = requestWindows.get(key);
  if (!entry || now - entry.started >= 60000) {
    if (requestWindows.size >= 1000)
      requestWindows.delete(requestWindows.keys().next().value);
    entry = { started: now, count: 0 };
    requestWindows.set(key, entry);
  }
  if (++entry.count > 600)
    return res
      .set("Retry-After", "60")
      .status(429)
      .json({ error: "Request limit reached. Retry in one minute." });
  next();
});
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "100kb" }));

const stocks = Object.assign(Object.create(null), {
  RELIANCE: ["NSE_EQ|INE002A01018", "Reliance Industries"],
  TCS: ["NSE_EQ|INE467B01029", "Tata Consultancy Services"],
  INFY: ["NSE_EQ|INE009A01021", "Infosys"],
  HDFCBANK: ["NSE_EQ|INE040A01034", "HDFC Bank"],
  ICICIBANK: ["NSE_EQ|INE090A01021", "ICICI Bank"],
  SBIN: ["NSE_EQ|INE062A01020", "State Bank of India"],
  ITC: ["NSE_EQ|INE154A01025", "ITC"],
  BHARTIARTL: ["NSE_EQ|INE397D01024", "Bharti Airtel"],
  LT: ["NSE_EQ|INE018A01030", "Larsen & Toubro"],
  WIPRO: ["NSE_EQ|INE075A01022", "Wipro"],
});
const instrumentMetadata = new Map();
try {
  const imported = JSON.parse(
    readFileSync(new URL("../data/instruments.json", import.meta.url), "utf8"),
  );
  for (const s of imported)
    if (s.symbol && /^NSE_EQ\|[A-Z0-9]+$/.test(s.key)) {
      stocks[s.symbol] = [s.key, String(s.name || s.symbol)];
      const fundIsin = s.key.startsWith("NSE_EQ|INF");
      instrumentMetadata.set(s.symbol, {
        instrumentType:
          /\bETF\b|EXCHANGE TRADED/i.test(s.name || "") ||
          s.instrumentType === "ETF"
            ? "ETF"
            : fundIsin
              ? "FUND"
              : s.instrumentType || "EQ",
        sector: s.sector || null,
        classificationSource: fundIsin
          ? "Fund issuer ISIN (INF)"
          : s.instrumentType
            ? "Instrument catalogue"
            : "Catalogue EQ; explicit ETF names flagged; other fund types may be unidentified",
      });
    }
} catch (e) {
  if (e.code !== "ENOENT")
    console.warn(
      "Instrument catalogue could not be read; using starter universe.",
    );
}

// Persistent disk cache for fundamental key ratios (24-hour TTL in production)
// so P/E, P/B, ROE, and ROCE load instantaneously across restarts and refreshes.
const ratiosDiskCachePath = fileURLToPath(
  new URL("../data/ratios-cache.json", import.meta.url),
);
const RATIO_DISK_TTL_MS = 24 * 60 * 60 * 1000;
const ratioDiskCache = new Map();
const marketCapAttempts = new Map();

async function withSupplementalFundamentals(
  stock,
  ratios,
  basis = "consolidated",
  refresh = false,
) {
  if (
    !refresh &&
    ratios.supplementalVersion === 3 &&
    ratios.supplementalBasis === basis
  )
    return ratios;
  try {
    const cached = ratioDiskCache.get(stock.symbol);
    let supplemental =
      !refresh &&
      cached?.expires > Date.now() &&
      cached.ratios?.supplementalVersion === 3 &&
      cached.ratios?.supplementalBasis === basis
        ? cached.ratios
        : null;
    if (!supplemental) {
      const attemptKey = `${stock.symbol}:${basis}`;
      const lastAttempt = marketCapAttempts.get(attemptKey);
      if (!refresh && lastAttempt && Date.now() - lastAttempt < 10 * 60 * 1000)
        return ratios;
      supplemental = await fetchSupplementalFundamentals(
        stock.symbol,
        basis,
        refresh,
      );
      marketCapAttempts.delete(attemptKey);
    }
    const merged = {
      ...ratios,
      provenanceVersion: PROVENANCE_VERSION,
      supplementalVersion: supplemental.supplementalVersion,
      supplementalBasis: basis,
    };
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
      if (merged[key] != null || supplemental[key] == null) continue;
      merged[key] = supplemental[key];
      for (const suffix of [
        "Source",
        "Url",
        "RetrievedAt",
        "AsOf",
        "Basis",
        "Unit",
        "Inputs",
        "State",
      ]) {
        if (supplemental[key + suffix] != null)
          merged[key + suffix] = supplemental[key + suffix];
      }
    }
    return merged;
  } catch {
    marketCapAttempts.set(`${stock.symbol}:${basis}`, Date.now());
    // Keep usable Upstox ratios when the supplemental source is unavailable.
    return ratios;
  }
}

async function loadCompanyRatios(
  stock,
  basis = "consolidated",
  refresh = false,
) {
  let data = [],
    normalized = {},
    upstreamError = null;
  try {
    if (refresh)
      cache.delete(
        `/v2/fundamentals/${encodeURIComponent(stock.key.split("|")[1])}/key-ratios`,
      );
    data = await upstoxGet(
      `/v2/fundamentals/${encodeURIComponent(stock.key.split("|")[1])}/key-ratios`,
    );
    normalized = ingestProviderRatios(data, {
      symbol: stock.symbol,
      isin: stock.key.split("|")[1],
      retrievedAt: new Date().toISOString(),
    });
  } catch (e) {
    if ([401, 403, 429, 503].includes(e.status)) throw e;
    upstreamError = e;
    data = [];
  }
  const ratios = await withSupplementalFundamentals(
    stock,
    normalized,
    basis,
    refresh,
  );
  if (
    upstreamError &&
    !Object.entries(ratios).some(
      ([key, value]) =>
        Object.hasOwn(FIELDS, key) &&
        typeof value === "number" &&
        Number.isFinite(value),
    )
  )
    throw upstreamError;
  return {
    data,
    ratios,
    source: upstreamError ? "Screener.in" : "Upstox Fundamentals",
    warning: upstreamError
      ? "Upstox ratios are unavailable for this company; showing available supplemental company data."
      : null,
  };
}

if (process.env.NODE_ENV !== "test") {
  try {
    if (existsSync(ratiosDiskCachePath)) {
      const raw = JSON.parse(readFileSync(ratiosDiskCachePath, "utf8"));
      const now = Date.now();
      for (const [sym, entry] of Object.entries(raw || {})) {
        if (
          entry &&
          entry.expires > now &&
          entry.ratios?.provenanceVersion === PROVENANCE_VERSION
        ) {
          ratioDiskCache.set(sym, entry);
        }
      }
    }
  } catch {
    // Ignore corrupt cache file
  }
}

let flushTimer = null;
function scheduleRatioCacheFlush() {
  if (process.env.NODE_ENV === "test" || flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try {
      const obj = Object.fromEntries(ratioDiskCache.entries());
      writeFileSync(ratiosDiskCachePath, JSON.stringify(obj));
    } catch {
      // Ignore write failures
    }
  }, 1500);
}

class ApiError extends Error {
  constructor(message, status = 502, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function rawUpstoxGet(path) {
  if (!TOKEN_CONFIGURED) {
    throw new ApiError(
      "Set UPSTOX_ACCESS_TOKEN in the server environment and restart the service.",
      503,
      "TOKEN_NOT_CONFIGURED",
    );
  }

  let response;
  try {
    response = await fetch(new URL(path, API_ORIGIN), {
      headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (cause) {
    if (cause?.name === "TimeoutError" || cause?.name === "AbortError") {
      throw new ApiError(
        "Upstox request timed out after 15 seconds.",
        504,
        "UPSTOX_TIMEOUT",
      );
    }
    throw new ApiError(
      "Cannot reach Upstox. Check your internet connection and try again.",
      502,
      "UPSTOX_NETWORK_ERROR",
    );
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new ApiError(
      `Upstox returned an invalid response (HTTP ${response.status}).`,
      502,
      "INVALID_UPSTOX_RESPONSE",
    );
  }

  if (!response.ok || body?.status === "error") {
    const reported = body?.errors?.[0];
    const code = reported?.errorCode || reported?.error_code || null;
    const detail =
      reported?.message || body?.message || `HTTP ${response.status}`;
    if (response.status === 401) {
      throw new ApiError(
        "Upstox rejected the access token (401). Copy a valid full token and restart the server.",
        401,
        code || "UPSTOX_UNAUTHORIZED",
      );
    }
    if (response.status === 403) {
      throw new ApiError(
        "Upstox denied access (403). Verify the token's API permissions.",
        403,
        code || "UPSTOX_FORBIDDEN",
      );
    }
    if (response.status === 429) {
      throw new ApiError(
        "Upstox API rate limit reached (429). Try again shortly.",
        429,
        code || "UPSTOX_RATE_LIMIT",
      );
    }
    const safeDetail = String(detail)
      .replaceAll(TOKEN, "[REDACTED]")
      .slice(0, 250);
    throw new ApiError(
      `Upstox HTTP ${response.status}: ${safeDetail}`,
      response.status >= 500 ? 502 : 400,
      code,
    );
  }

  if (body?.status !== "success" || !body.data) {
    throw new ApiError(
      "Upstox returned an unexpected response format.",
      502,
      "UPSTOX_BAD_FORMAT",
    );
  }
  return body.data;
}

// Bounded TTL cache and request coalescing avoid duplicate StrictMode/client requests.
const cache = new Map(),
  pending = new Map();
async function upstoxGet(path) {
  const cached = cache.get(path);
  if (cached && cached.expires > Date.now()) return cached.value;
  if (pending.has(path)) return pending.get(path);
  const request = rawUpstoxGet(path)
    .then((value) => {
      cache.delete(path);
      if (cache.size >= 2500) cache.delete(cache.keys().next().value);
      cache.set(path, {
        value,
        expires:
          Date.now() +
          (path.includes("fundamentals")
            ? 3600000
            : path.includes("historical")
              ? 300000
              : 20000),
      });
      return value;
    })
    .finally(() => pending.delete(path));
  pending.set(path, request);
  return request;
}

function getStock(symbol) {
  const s = String(symbol || "").toUpperCase();
  const entry = stocks[s];
  if (!entry) throw new ApiError("Unsupported symbol.", 400, "UNKNOWN_SYMBOL");
  return { symbol: s, key: entry[0], name: entry[1] };
}

function dateIST(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function quotePath(key) {
  const url = new URL("/v3/market-quote/quotes", API_ORIGIN);
  url.searchParams.set("instrument_key", key);
  return url.pathname + url.search;
}

function quoteForInstrument(data, instrumentKey) {
  const responseKey = instrumentKey.replace("|", ":");
  return (
    data?.[responseKey] ??
    Object.values(data || {}).find(
      (quote) => quote?.instrument_token === instrumentKey,
    )
  );
}

async function findNearMonthCrudeOil() {
  const url = new URL("/v2/instruments/search", API_ORIGIN);
  url.searchParams.set("query", "CRUDEOIL");
  url.searchParams.set("exchanges", "MCX");
  url.searchParams.set("segments", "FO");
  url.searchParams.set("instrument_types", "FUT");
  url.searchParams.set("expiry", "near_month");
  url.searchParams.set("page_number", "1");
  url.searchParams.set("records", "30");
  const result = await upstoxGet(url.pathname + url.search);
  const today = dateIST(new Date());
  const expiryDate = (expiry) => {
    if (typeof expiry === "string" && /^\d{4}-\d{2}-\d{2}$/.test(expiry))
      return expiry;
    const timestamp = Number(expiry);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
    const date = new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
    return Number.isFinite(date.getTime()) ? dateIST(date) : null;
  };
  const contracts = Array.isArray(result)
    ? result
        .filter(
          (item) =>
            item?.segment === "MCX_FO" &&
            /^CRUDEOIL(?:\s|$)/i.test(item.trading_symbol || "") &&
            /^MCX_FO\|\d+$/.test(item.instrument_key || "") &&
            expiryDate(item.expiry) >= today,
        )
        .sort(
          (a, b) =>
            expiryDate(a.expiry).localeCompare(expiryDate(b.expiry)),
        )
    : [];
  if (!contracts.length)
    throw new ApiError(
      "Upstox did not return an active near-month MCX Crude Oil future.",
      502,
      "CRUDE_OIL_NOT_FOUND",
    );
  return contracts[0];
}

function historyPath(key, unit = "days", days = 180, now = new Date()) {
  if (!["days", "weeks", "months"].includes(unit))
    throw new ApiError(
      "unit must be days, weeks or months.",
      400,
      "INVALID_UNIT",
    );
  const safeUnit = unit;
  const lookback = Number(days);
  if (!Number.isInteger(lookback) || lookback < 1 || lookback > 7305) {
    throw new ApiError(
      "days must be an integer between 1 and 7305 (20 years).",
      400,
      "INVALID_DAYS",
    );
  }
  const from = new Date(now.getTime() - lookback * 86400000);
  return `/v3/historical-candle/${encodeURIComponent(key)}/${safeUnit}/1/${dateIST(now)}/${dateIST(from)}`;
}

async function fetchQuote(stock) {
  const data = await upstoxGet(quotePath(stock.key));
  const quote =
    quoteForInstrument(data, stock.key) ||
    Object.values(data).find((q) => q?.symbol === stock.symbol);
  if (!quote)
    throw new ApiError(
      "Upstox did not return a matching quote for this instrument.",
      502,
      "QUOTE_NOT_FOUND",
    );
  return { ...stock, quote };
}

async function fetchHistory(stock, unit = "days", days = 180) {
  historyPath(stock.key, unit, days);
  const now = new Date(),
    all = [];
  for (
    let offset = 0;
    offset < Number(days);
    offset += unit === "days" ? 3650 : Number(days)
  ) {
    const span = Math.min(
      unit === "days" ? 3650 : Number(days),
      Number(days) - offset,
    );
    const until = new Date(now.getTime() - offset * 86400000);
    const data = await upstoxGet(historyPath(stock.key, unit, span, until));
    if (!Array.isArray(data.candles))
      throw new ApiError("Invalid candle data.", 502, "INVALID_CANDLES");
    for (const c of data.candles) {
      if (
        !Array.isArray(c) ||
        c.length < 6 ||
        !Number.isFinite(Date.parse(c[0])) ||
        c.slice(1, 6).some((v) => v == null || !Number.isFinite(Number(v)))
      )
        throw new ApiError("Invalid candle values.", 502, "INVALID_CANDLES");
      all.push({
        timestamp: c[0],
        open: Number(c[1]),
        high: Number(c[2]),
        low: Number(c[3]),
        close: Number(c[4]),
        volume: Number(c[5]),
      });
    }
  }
  const candles = [...new Map(all.map((c) => [c.timestamp, c])).values()].sort(
    (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
  );
  return { symbol: stock.symbol, name: stock.name, candles };
}

app.get("/api/quotes", async (req, res, next) => {
  try {
    const symbols = String(req.query.symbols || "")
      .split(",")
      .filter(Boolean);
    if (!symbols.length || symbols.length > 100)
      throw new ApiError(
        "Request between 1 and 100 symbols.",
        400,
        "INVALID_SYMBOLS",
      );
    const requested = [...new Set(symbols)].map(getStock);
    const data = await upstoxGet(
      quotePath(requested.map((s) => s.key).join(",")),
    );
    const rows = [],
      missing = [];
    for (const stock of requested) {
      const q = quoteForInstrument(data, stock.key);
      if (q) rows.push(normalizeQuote(stock, q));
      else missing.push(stock.symbol);
    }
    res.json({ rows, missing, fetchedAt: new Date().toISOString() });
  } catch (e) {
    next(e);
  }
});

app.get("/api/market-overview", async (_req, res, next) => {
  try {
    const crudeOil = await findNearMonthCrudeOil();
    const instruments = [
      {
        id: "nifty-50",
        label: "NIFTY 50",
        key: "NSE_INDEX|Nifty 50",
        unit: "pts",
      },
      {
        id: "sensex",
        label: "SENSEX",
        key: "BSE_INDEX|SENSEX",
        unit: "pts",
      },
      {
        id: "nifty-bank",
        label: "NIFTY BANK",
        key: "NSE_INDEX|Nifty Bank",
        unit: "pts",
      },
      {
        id: "crude-oil",
        label: "CRUDE OIL",
        key: crudeOil.instrument_key,
        unit: "₹/bbl",
      },
    ];
    const data = await upstoxGet(
      quotePath(instruments.map((instrument) => instrument.key).join(",")),
    );
    const rows = instruments.map((instrument) => {
      const quote =
        quoteForInstrument(data, instrument.key) ||
        Object.values(data).find((item) => item?.symbol === instrument.label);
      if (!quote)
        return {
          id: instrument.id,
          label: instrument.label,
          unit: instrument.unit,
          error: "Upstox did not return a quote for this instrument.",
        };
      const price = Number(quote.last_price);
      const previousClose = Number(quote.prev_close_price);
      return {
        id: instrument.id,
        label: instrument.label,
        unit: instrument.unit,
        price: Number.isFinite(price) ? price : null,
        change:
          Number.isFinite(price) &&
          Number.isFinite(previousClose) &&
          previousClose > 0
            ? ((price - previousClose) / previousClose) * 100
            : null,
        quoteTime: quote.timestamp ?? quote.last_trade_time ?? null,
      };
    });
    res.json({ rows, fetchedAt: new Date().toISOString() });
  } catch (e) {
    next(e);
  }
});

// Fast batched ratio endpoint with bounded server concurrency (8 workers) and persistent disk cache.
app.get("/api/ratios", async (req, res, next) => {
  try {
    const symbols = String(req.query.symbols || "")
      .split(",")
      .filter(Boolean);
    if (!symbols.length || symbols.length > 100)
      throw new ApiError(
        "Request between 1 and 100 symbols.",
        400,
        "INVALID_SYMBOLS",
      );
    const requested = [...new Set(symbols)].map(getStock);
    const rows = [];
    const missing = [];
    const queue = [...requested];
    let fatalError = null;

    const CONCURRENCY = 8;
    async function worker() {
      while (queue.length > 0 && !fatalError) {
        const stock = queue.shift();
        if (!stock) break;

        // 1. Check persistent disk/memory ratio cache first
        const diskEntry = ratioDiskCache.get(stock.symbol);
        if (
          req.query.refresh !== "1" &&
          process.env.NODE_ENV !== "test" &&
          diskEntry &&
          diskEntry.expires > Date.now()
        ) {
          diskEntry.ratios = await withSupplementalFundamentals(
            stock,
            diskEntry.ratios,
          );
          scheduleRatioCacheFlush();
          rows.push({
            symbol: stock.symbol,
            ratios: diskEntry.ratios,
            retrievedAt: diskEntry.retrievedAt,
            cached: true,
          });
          continue;
        }

        try {
          const { ratios, warning } = await loadCompanyRatios(
            stock,
            "consolidated",
            req.query.refresh === "1",
          );
          const retrievedAt = new Date().toISOString();
          rows.push({ symbol: stock.symbol, ratios, retrievedAt, warning });
          if (process.env.NODE_ENV !== "test") {
            ratioDiskCache.set(stock.symbol, {
              ratios,
              retrievedAt,
              expires: Date.now() + RATIO_DISK_TTL_MS,
            });
            scheduleRatioCacheFlush();
          }
        } catch (e) {
          if ([401, 403, 429, 503].includes(e.status)) {
            fatalError = e;
            break;
          }
          missing.push(stock.symbol);
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, requested.length) }, () =>
        worker(),
      ),
    );

    if (fatalError && rows.length === 0) throw fatalError;
    res.json({
      rows,
      missing,
      fetchedAt: new Date().toISOString(),
      partialError: fatalError ? fatalError.message : null,
    });
  } catch (e) {
    next(e);
  }
});

// Read-only upstream access; ISIN is resolved from the trusted catalogue.
app.get("/api/fundamentals/:symbol/:section", async (req, res, next) => {
  try {
    const stock = getStock(req.params.symbol),
      section = req.params.section;
    if (
      ![
        "profile",
        "key-ratios",
        "income-statement",
        "balance-sheet",
        "cash-flow",
      ].includes(section)
    )
      throw new ApiError("Unsupported section.", 400, "INVALID_SECTION");
    const basis = req.query.basis || "consolidated",
      period = req.query.period || "yearly";
    if (
      !["consolidated", "standalone"].includes(basis) ||
      !["yearly", "quarterly"].includes(period)
    )
      throw new ApiError("Invalid statement options.", 400, "INVALID_OPTIONS");
    const path = `/v2/fundamentals/${encodeURIComponent(stock.key.split("|")[1])}/${section}`;
    const ratioResult =
      section === "key-ratios"
        ? await loadCompanyRatios(stock, basis, req.query.refresh === "1")
        : null;
    if (req.query.refresh === "1")
      cache.delete(
        path +
          (section === "profile"
            ? ""
            : `?type=${basis}${section === "income-statement" ? `&time_period=${period}` : ""}&fs=true`),
      );
    let profileError = null;
    let data;
    try {
      data = ratioResult
        ? ratioResult.data
        : await upstoxGet(
            path +
              (section === "profile" || section === "key-ratios"
                ? ""
                : `?type=${basis}${section === "income-statement" ? `&time_period=${period}` : ""}&fs=true`),
          );
    } catch (e) {
      if (section !== "profile" || [401, 403, 429, 503].includes(e.status))
        throw e;
      profileError = e;
      data = {};
    }
    let profileSource = null;
    if (section === "profile" && !data?.company_profile) {
      try {
        const supplemental = await fetchSupplementalFundamentals(
          stock.symbol,
          basis,
          req.query.refresh === "1",
        );
        if (supplemental.companyProfile) {
          data = {
            ...data,
            company_profile: supplemental.companyProfile,
            company_profile_source: supplemental.companyProfileSource,
            company_profile_url: supplemental.companyProfileUrl,
          };
          profileSource = supplemental.companyProfileSource;
        }
      } catch {
        /* Keep the remaining profile fields if the fallback is unavailable. */
      }
    }
    if (profileError && !data?.company_profile) throw profileError;
    const retrievedAt = new Date().toISOString();
    let parsedRatios;
    if (section === "key-ratios") {
      parsedRatios = ratioResult.ratios;
      if (process.env.NODE_ENV !== "test") {
        ratioDiskCache.set(stock.symbol, {
          ratios: parsedRatios,
          retrievedAt,
          expires: Date.now() + RATIO_DISK_TTL_MS,
        });
        scheduleRatioCacheFlush();
      }
    }
    res.json({
      symbol: stock.symbol,
      source: profileSource || ratioResult?.source || "Upstox Fundamentals",
      ...(ratioResult?.warning ? { warning: ratioResult.warning } : {}),
      retrievedAt,
      data,
      ...(section === "key-ratios" ? { ratios: parsedRatios } : {}),
    });
  } catch (e) {
    next(e);
  }
});

app.get("/api/instruments", (_req, res) => {
  res.json(
    Object.entries(stocks).map(([symbol, [key, name]]) => ({
      symbol,
      key,
      name,
      ...instrumentMetadata.get(symbol),
    })),
  );
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    tokenConfigured: TOKEN_CONFIGURED,
    upstreamVerified: false,
    cachedRatiosCount: ratioDiskCache.size,
  });
});

app.get("/api/quote/:symbol", async (req, res, next) => {
  try {
    res.json(await fetchQuote(getStock(req.params.symbol)));
  } catch (error) {
    next(error);
  }
});

app.get("/api/history/:symbol", async (req, res, next) => {
  try {
    res.json(
      await fetchHistory(
        getStock(req.params.symbol),
        req.query.unit,
        req.query.days ?? 180,
      ),
    );
  } catch (error) {
    next(error);
  }
});

app.get("/api/diagnostics", async (_req, res) => {
  if (!TOKEN_CONFIGURED)
    return res.status(503).json({
      ok: false,
      tokenConfigured: false,
      message: "Missing UPSTOX_ACCESS_TOKEN in the server environment.",
    });
  const stock = getStock("RELIANCE");
  const check = async (promise) => {
    try {
      await promise;
      return { ok: true };
    } catch (e) {
      return {
        ok: false,
        status: e.status || 502,
        code: e.code || null,
        error: e.message,
      };
    }
  };
  const [quote, history] = await Promise.all([
    check(fetchQuote(stock)),
    check(fetchHistory(stock, "days", 30)),
  ]);
  res.status(quote.ok && history.ok ? 200 : 502).json({
    ok: quote.ok && history.ok,
    tokenConfigured: true,
    quote,
    history,
  });
});

app.use("/api", (_req, res) =>
  res.status(404).json({ error: "Unknown API endpoint." }),
);
if (hasClient) {
  app.use(express.static(dist));
  app.get("*", (_req, res) => res.sendFile(distIndex));
}

app.use((err, _req, res, _next) => {
  const status = err instanceof ApiError ? err.status : 500;
  res.status(status).json({
    error: status === 500 ? "Internal server error." : err.message,
    code: err.code
      ? String(err.code)
          .replaceAll(TOKEN || "\0", "[REDACTED]")
          .slice(0, 150)
      : null,
  });
});

if (process.env.NODE_ENV !== "test") {
  const server = app.listen(PORT, HOST, () => {
    console.log(
      `StockScope listening on http://${HOST}:${server.address().port}`,
    );
    console.log(
      `Upstox token: ${TOKEN_CONFIGURED ? "configured (not yet verified)" : "MISSING / PLACEHOLDER"}`,
    );
  });
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `Port ${PORT} is already in use. Another StockScope server may still be running. Stop that instance with Ctrl+C before starting npm run dev again.`,
      );
    } else {
      console.error(`StockScope could not start: ${error.message}`);
    }
    process.exitCode = 1;
  });
}

export { app, upstoxGet, quotePath, historyPath, dateIST, fetchHistory };
