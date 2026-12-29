import { FIELDS, numeric, metricState } from "./screen.js";

// Later partial responses must not erase values already loaded or imported.
// Explicit zero remains a valid update.
export function mergeStockData(...sources) {
  const out = {};
  for (const source of sources) {
    const olderQuote =
      Number.isFinite(Date.parse(source?.quoteTime)) &&
      Number.isFinite(Date.parse(out.quoteTime)) &&
      Date.parse(source.quoteTime) < Date.parse(out.quoteTime);
    // Apply values before sidecars so object property order cannot erase new attribution.
    const entries = Object.entries(source || {}).sort(
      ([a], [b]) =>
        Number(!Object.hasOwn(FIELDS, a)) - Number(!Object.hasOwn(FIELDS, b)),
    );
    for (const [key, value] of entries) {
      const metricKey = key.replace(
        /(Source|Url|AsOf|RetrievedAt|Basis|Unit|Inputs)$/,
        "",
      );
      if (
        metricKey !== key &&
        Object.hasOwn(FIELDS, metricKey) &&
        Object.hasOwn(source, metricKey) &&
        (source[metricKey] == null || !Number.isFinite(source[metricKey]))
      )
        continue;
      if (
        olderQuote &&
        [
          "price",
          "change",
          "volume",
          "high52",
          "low52",
          "open",
          "high",
          "low",
          "previousClose",
          "quoteTime",
          "quoteRetrievedAt",
        ].includes(
          key.replace(
            /(Source|Url|AsOf|RetrievedAt|Basis|Unit|State|Inputs)$/,
            "",
          ),
        )
      )
        continue;
      if (
        Object.hasOwn(FIELDS, key) &&
        value !== undefined &&
        (value === null ||
          (typeof value === "number" && !Number.isFinite(value)))
      ) {
        out[key + "State"] = value === null ? "unavailable" : "invalid";
        continue;
      }
      if (
        value == null ||
        (typeof value === "number" && !Number.isFinite(value))
      )
        continue;
      if (Object.hasOwn(FIELDS, key) && !Object.hasOwn(source, key + "State"))
        delete out[key + "State"];
      if (
        Object.hasOwn(FIELDS, key) &&
        (value !== out[key] ||
          ["Source", "Url", "AsOf", "Basis"].some(
            (suffix) =>
              source[key + suffix] != null &&
              source[key + suffix] !== out[key + suffix],
          ))
      ) {
        for (const suffix of [
          "Source",
          "Url",
          "RetrievedAt",
          "AsOf",
          "Basis",
          "State",
          "Inputs",
          "Unit",
        ])
          delete out[key + suffix];
      }
      out[key] = value;
    }
  }
  return out;
}

export const ratioNumber = (v) =>
  typeof v === "string"
    ? numeric(v.trim().replace(/%$/, "").replaceAll(",", ""))
    : numeric(v);

const EXTRA_RATIO_MAP = {
  "p/e": "pe",
  pe: "pe",
  "price to earnings": "pe",
  "p/b": "pb",
  pb: "pb",
  "price to book": "pb",
  roe: "roe",
  "return on equity": "roe",
  roce: "roce",
  "return on capital employed": "roce",
  "debt to equity": "debtEquity",
  "debt/equity": "debtEquity",
  "d/e": "debtEquity",
  "dividend yield": "dividendYield",
  "div yield": "dividendYield",
  "div. yield": "dividendYield",
  eps: "eps",
  "earnings per share": "eps",
  "market cap": "marketCap",
  "market capitalization": "marketCap",
  opm: "opm",
  "operating margin": "opm",
  "operating profit margin": "opm",
  "sales growth": "salesGrowth",
  "revenue growth": "salesGrowth",
  "profit growth": "profitGrowth",
  "net profit growth": "profitGrowth",
  "current ratio": "currentRatio",
  "promoter holding": "promoterHolding",
};

export function normalizeRatios(data) {
  if (!Array.isArray(data)) throw Error("Unexpected key-ratio response.");
  const coreMap = { "P/E": "pe", "P/B": "pb", ROE: "roe", ROCE: "roce" };
  const out = {};
  for (const r of data) {
    const rawName = String(r?.name || "").trim();
    const key =
      coreMap[rawName] || EXTRA_RATIO_MAP[rawName.toLowerCase()] || null;
    if (key) out[key] = ratioNumber(r.company_value);
  }
  return out;
}

export const PROVENANCE_VERSION = 2;
export function ingestProviderRatios(data, { symbol, isin, retrievedAt }) {
  const ratios = normalizeRatios(data);
  const dataset = `https://api.upstox.com/v2/fundamentals/${encodeURIComponent(isin)}/key-ratios`;
  for (const record of data) {
    const key =
      EXTRA_RATIO_MAP[
        String(record?.name || "")
          .trim()
          .toLowerCase()
      ];
    if (!key) continue;
    ratios[key + "Source"] = "Upstox Fundamentals (provider-reported)";
    ratios[key + "Url"] = dataset;
    ratios[key + "AsOf"] =
      record.as_of || record.period || "Provider period not disclosed";
    ratios[key + "Basis"] =
      record.accounting_basis || record.basis || "Provider basis not disclosed";
    ratios[key + "Unit"] = FIELDS[key]?.[1] || "ratio";
    ratios[key + "RetrievedAt"] = retrievedAt;
    ratios[key + "Inputs"] = {
      dataset,
      symbol,
      isin,
      providerRecord: structuredClone(record),
      calculationInputs: "Not supplied by provider",
    };
  }
  return { ...ratios, provenanceVersion: PROVENANCE_VERSION };
}

export function statementRows(data, key) {
  const rows = data?.[key];
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => Array.isArray(r.history))
    .map((r) => ({
      label: r.particular || r.category || "Metric",
      history: r.history.map((h) => ({
        period: String(h.period),
        value: ratioNumber(h.value),
      })),
    }));
}

// Automatically derives missing ratios (EPS, OPM, Sales Growth, Profit Growth, D/E, ROCE)
// from loaded quote, profile, income statement, and balance sheet payloads.
export function deriveRatiosFromStatements({
  stock = {},
  profile = null,
  incomePayload = null,
  balancePayload = null,
} = {}) {
  const derived = {};
  // Do not combine statement amounts until units and accounting basis are explicit.
  const compatible =
    incomePayload?.unit === "INR crore" &&
    balancePayload?.unit === "INR crore" &&
    ["consolidated", "standalone"].includes(incomePayload?.basis) &&
    incomePayload.basis === balancePayload.basis;
  if (!compatible) return derived;

  // EPS must come from an earnings statement, never reverse-engineered from P/E.

  // 2. Extract Market Cap from profile only if explicitly present on company profile
  if (stock.marketCap == null && profile?.marketCapUnit === "INR crore") {
    const mc = ratioNumber(
      profile.market_cap ?? profile.marketCap ?? profile.mcap,
    );
    if (mc != null && mc > 0) derived.marketCap = mc;
  }

  // 3. Derive Sales Growth, Profit Growth, and Operating Margin (OPM) from Income Statement
  const incRows = statementRows(
    incomePayload,
    Array.isArray(incomePayload?.full_statement) &&
      incomePayload.full_statement.length
      ? "full_statement"
      : "income_statement",
  );

  const findRow = (rows, patterns) =>
    rows.find((r) => {
      const lbl = r.label.toLowerCase().replaceAll("_", " ");
      return patterns.some((p) => lbl.includes(p));
    });

  const periodDate = (p) =>
    /^\d{4}$/.test(p) ? Date.UTC(Number(p), 2, 31) : Date.parse(p);
  const latestTwo = (row) => {
    if (!row || !Array.isArray(row.history)) return [null, null];
    const valid = row.history
      .filter((h) => typeof h.value === "number" && Number.isFinite(h.value))
      .filter((h) => Number.isFinite(periodDate(h.period)))
      .sort((a, b) => periodDate(a.period) - periodDate(b.period));
    if (!valid.length) return [null, null];
    return [
      valid[valid.length - 1]?.value ?? null,
      valid.length > 1 ? (valid[valid.length - 2]?.value ?? null) : null,
    ];
  };

  const salesRow = findRow(incRows, [
    "revenue",
    "total income",
    "sales",
    "operating income",
    "interest earned",
  ]);
  const opProfitRow = findRow(incRows, ["operating profit", "ebit"]);
  const netProfitRow = findRow(incRows, [
    "net profit",
    "profit after tax",
    "net income",
  ]);

  const [latestSales, prevSales] = latestTwo(salesRow);
  const [latestOp] = latestTwo(opProfitRow);
  const [latestNet, prevNet] = latestTwo(netProfitRow);
  const latestPeriod = (row) =>
    row?.history
      ?.filter((h) => h.value != null && Number.isFinite(periodDate(h.period)))
      .sort((a, b) => periodDate(b.period) - periodDate(a.period))[0]?.period;
  const annualPair = (row) => {
    const dates = (row?.history || [])
      .filter((h) => h.value != null && Number.isFinite(periodDate(h.period)))
      .sort((a, b) => periodDate(b.period) - periodDate(a.period));
    const days =
      (periodDate(dates[0]?.period) - periodDate(dates[1]?.period)) / 86400000;
    return days >= 350 && days <= 380;
  };
  const epsRow = findRow(incRows, ["earnings per share", "eps"]);
  const [statementEps] = latestTwo(epsRow);
  if (stock.eps == null && statementEps != null) derived.eps = statementEps;

  if (
    stock.salesGrowth == null &&
    latestSales != null &&
    prevSales != null &&
    prevSales !== 0 &&
    annualPair(salesRow)
  ) {
    derived.salesGrowth = Number(
      (((latestSales - prevSales) / Math.abs(prevSales)) * 100).toFixed(2),
    );
  }

  if (
    stock.profitGrowth == null &&
    latestNet != null &&
    prevNet != null &&
    prevNet !== 0 &&
    annualPair(netProfitRow)
  ) {
    derived.profitGrowth = Number(
      (((latestNet - prevNet) / Math.abs(prevNet)) * 100).toFixed(2),
    );
  }

  if (
    stock.opm == null &&
    latestOp != null &&
    latestSales != null &&
    latestSales > 0 &&
    latestPeriod(opProfitRow) === latestPeriod(salesRow)
  ) {
    derived.opm = Number(((latestOp / latestSales) * 100).toFixed(2));
  }

  // 4. Derive Debt-to-Equity and ROCE from Balance Sheet
  let balRows = statementRows(
    balancePayload,
    Array.isArray(balancePayload?.full_statement) &&
      balancePayload.full_statement.length
      ? "full_statement"
      : "full_statement",
  );
  if (!balRows.length && Array.isArray(balancePayload?.history)) {
    balRows = [
      "total_asset",
      "total_liability",
      "total_equity",
      "total_debt",
    ].map((k) => ({
      label: k,
      history: balancePayload.history.map((h) => ({
        period: h.period,
        value: numeric(h[k]),
      })),
    }));
  }

  const assetRow = findRow(balRows, ["total asset", "assets"]);
  const liabRow = findRow(balRows, ["total liabilit", "liabilities"]);
  const debtRow = findRow(balRows, ["borrowing", "total debt"]);
  const equityRow = findRow(balRows, [
    "shareholder",
    "total equity",
    "net worth",
  ]);

  const [latestAssets] = latestTwo(assetRow);
  const [latestLiab] = latestTwo(liabRow);
  const [latestDebt] = latestTwo(debtRow);
  let [latestEquity] = latestTwo(equityRow);

  if (
    latestEquity == null &&
    latestAssets != null &&
    latestLiab != null &&
    latestAssets > latestLiab &&
    latestPeriod(assetRow) === latestPeriod(liabRow)
  ) {
    latestEquity = latestAssets - latestLiab;
  }

  if (stock.debtEquity == null && latestEquity != null && latestEquity > 0) {
    if (
      latestDebt != null &&
      latestDebt >= 0 &&
      latestPeriod(debtRow) === latestPeriod(equityRow)
    ) {
      derived.debtEquity = Number((latestDebt / latestEquity).toFixed(2));
    }
  }

  if (stock.roce == null) {
    const capEmployed =
      latestEquity != null && latestDebt != null
        ? latestEquity + latestDebt
        : null;
    if (
      latestOp != null &&
      capEmployed != null &&
      capEmployed > 0 &&
      latestPeriod(opProfitRow) === latestPeriod(equityRow) &&
      latestPeriod(debtRow) === latestPeriod(equityRow)
    ) {
      derived.roce = Number(((latestOp / capEmployed) * 100).toFixed(2));
    }
  }

  for (const key of Object.keys(derived)) {
    derived[key + "Source"] = "Calculated from Upstox statements";
    derived[key + "AsOf"] =
      latestPeriod(
        key === "eps"
          ? epsRow
          : key === "debtEquity"
            ? equityRow
            : key === "profitGrowth"
              ? netProfitRow
              : salesRow,
      ) || "Unknown";
    derived[key + "Basis"] = incomePayload.basis;
    derived[key + "RetrievedAt"] = new Date().toISOString();
    derived[key + "Inputs"] = { income: incRows, balance: balRows };
  }
  return derived;
}

export function metricProvenance(stock, key) {
  return {
    source: stock[key + "Source"] || stock.source || "Source not recorded",
    url: stock[key + "Url"] || null,
    period: stock[key + "AsOf"] || stock.asOf || "Unknown",
    basis: stock[key + "Basis"] || stock.basis || "Unknown",
    unit: stock[key + "Unit"] || FIELDS[key]?.[1] || "ratio",
    retrievedAt: stock[key + "RetrievedAt"] || stock.ratioRetrievedAt || null,
    inputs: stock[key + "Inputs"] || null,
    state: metricState(stock, key),
    review: metricReview(stock, key),
  };
}

export function metricReview(stock, key) {
  if (key !== "eps" || !(Math.abs(stock.eps) > 10000)) return null;
  const visl = stock.key === "NSE_EQ|INE1CLE01013";
  return {
    status: "Review required; raw reported value retained",
    reason: visl
      ? "VISL’s provider EPS conflicts with later comparative reporting. The company’s June 2026 consolidated filing, note 7, says EPS gives retrospective effect to shares issued under the demerger scheme; note 3 describes comparative re-presentation. Do not compare the older annual per-share figure with the current share base. No replacement EPS is inferred."
      : "Verify company mapping, per-share units, basic/diluted share count, reporting period and accounting basis. The magnitude alone does not establish an error.",
    evidenceUrl: visl
      ? "https://www.vedantaironandsteel.com/wp-content/uploads/2026/07/Consolidated-financials-Q1-FY-2026-27.pdf#page=11"
      : null,
    checked: visl ? "2026-10-22" : null,
  };
}

export function peReconciliation(stock) {
  if (!(stock.price > 0) || !(stock.eps > 0) || !(stock.pe > 0))
    return "P/E is provider-reported; compatible price and EPS inputs are not established.";
  const implied = stock.price / stock.eps;
  return `Provider-reported P/E ${stock.pe.toFixed(2)}; displayed price / EPS = ${implied.toFixed(2)}. ${Math.abs(implied - stock.pe) <= 0.02 ? "Reconciles within 0.02 ratio points." : "Different observation dates or earnings bases may apply; provider calculation inputs are not disclosed. These values are not interchangeable."}`;
}

export const FUNDAMENTAL_META = {
  pe: {
    key: "pe",
    category: "Valuation",
    technicalLabel: "Price to Earnings (P/E)",
    plainLabel: "Provider-reported P/E multiple",
    unit: "",
    source: "Provider key ratios",
    formula:
      "Reference definition: price ÷ EPS. Provider calculation inputs are not supplied; this value is not calculated from the adjacent price and EPS.",
    tooltip:
      "Measures how much investors pay for each ₹1 of annual profit. Compare against sector peers and historical averages to gauge valuation.",
  },
  pb: {
    key: "pb",
    category: "Valuation",
    technicalLabel: "Price to Book (P/B)",
    plainLabel: "Price vs. Net Asset Value (P/B)",
    unit: "",
    source: "Live Share Price & Balance Sheet",
    formula: "Share Price ÷ Book Value Per Share",
    tooltip:
      "Compares market valuation to accounting net assets (total assets minus total liabilities).",
  },
  dividendYield: {
    key: "dividendYield",
    category: "Valuation",
    technicalLabel: "Dividend Yield",
    plainLabel: "Annual Cash Dividend Yield",
    unit: "%",
    source: "Cash Flow Statement & Share Price",
    formula: "(Annual Dividend Per Share ÷ Share Price) × 100",
    tooltip:
      "Percentage of the current share price returned to shareholders annually via cash dividends.",
  },
  roe: {
    key: "roe",
    category: "Profitability",
    technicalLabel: "Return on Equity (ROE)",
    plainLabel: "Return on Shareholder Money (ROE)",
    unit: "%",
    source: "Income Statement & Balance Sheet",
    formula: "(Net Income ÷ Shareholders' Equity) × 100",
    tooltip:
      "Tracks how efficiently management generates net profit from shareholder capital.",
  },
  roce: {
    key: "roce",
    category: "Profitability",
    technicalLabel: "Return on Capital Employed (ROCE)",
    plainLabel: "Total Capital Efficiency (ROCE)",
    unit: "%",
    source: "Income Statement & Balance Sheet",
    formula: "(EBIT ÷ Total Capital Employed) × 100",
    tooltip:
      "Measures operating profit generated per ₹100 of combined debt and equity capital.",
  },
  opm: {
    key: "opm",
    category: "Profitability",
    technicalLabel: "Operating Profit Margin (OPM)",
    plainLabel: "Core Operating Profit Margin",
    unit: "%",
    source: "Income Statement",
    formula: "(Operating Profit ÷ Net Sales) × 100",
    tooltip:
      "Share of revenue retained after paying core operating expenses, before interest and taxes.",
  },
  debtEquity: {
    key: "debtEquity",
    category: "Leverage",
    technicalLabel: "Debt to Equity (D/E)",
    plainLabel: "Debt Reliance & Solvency Buffer (D/E)",
    unit: "",
    source: "Balance Sheet",
    formula: "Total Borrowings ÷ Shareholders' Equity",
    tooltip:
      "Shows how much borrowed debt the company uses per ₹1 of shareholder equity. Under 0.5 indicates a conservative balance sheet.",
  },
  currentRatio: {
    key: "currentRatio",
    category: "Liquidity",
    technicalLabel: "Current Ratio",
    plainLabel: "Short-Term Debt Buffer (Current Ratio)",
    unit: "",
    source: "Balance Sheet",
    formula: "Current Assets ÷ Current Liabilities",
    tooltip:
      "Measures ability to settle short-term obligations due within one year using liquid current assets.",
  },
  salesGrowth: {
    key: "salesGrowth",
    category: "Efficiency",
    technicalLabel: "Sales Growth (YoY)",
    plainLabel: "Top-Line Revenue Momentum",
    unit: "%",
    source: "Income Statement",
    formula: "((Current Period Sales − Prior Sales) ÷ Prior Sales) × 100",
    tooltip:
      "Year-over-year percentage expansion in revenue from core business operations.",
  },
  profitGrowth: {
    key: "profitGrowth",
    category: "Efficiency",
    technicalLabel: "Profit Growth (YoY)",
    plainLabel: "Bottom-Line Earnings Growth",
    unit: "%",
    source: "Income Statement",
    formula:
      "((Current Net Profit − Prior Net Profit) ÷ Prior Net Profit) × 100",
    tooltip:
      "Year-over-year percentage growth in net profit attributable to shareholders.",
  },
  eps: {
    key: "eps",
    category: "Profitability",
    technicalLabel: "Earnings Per Share (EPS)",
    plainLabel: "Net Profit Per Share (EPS)",
    unit: "₹",
    source: "Income Statement & Live Price/PE",
    formula: "Net Profit ÷ Total Outstanding Shares",
    tooltip:
      "Portion of annual company profit allocated to each individual equity share.",
  },
  promoterHolding: {
    key: "promoterHolding",
    category: "Efficiency",
    technicalLabel: "Promoter Holding",
    plainLabel: "Founder & Promoter Ownership",
    unit: "%",
    source: "Shareholding Pattern",
    formula: "(Promoter Shares ÷ Total Equity Shares) × 100",
    tooltip:
      "Percentage of equity held by founders/promoters, indicating management alignment.",
  },
};

export function explainFundamental(metricKey, rawValue, sectorMedian = null) {
  const meta = FUNDAMENTAL_META[metricKey] || {
    key: metricKey,
    category: "General",
    technicalLabel: metricKey,
    plainLabel: metricKey,
    unit: "",
    source: "Financial Statements",
    formula: metricKey,
    tooltip: "Financial metric from company filings.",
  };
  const val = ratioNumber(rawValue);
  const sectorVal = ratioNumber(sectorMedian);

  if (val == null) {
    return {
      ...meta,
      value: null,
      sectorMedian: sectorVal,
      status: "neutral",
      statusLabel: "Data unavailable",
      narrative: ["dividendYield", "promoterHolding"].includes(metricKey)
        ? "Not available from the connected company data sources. Retry loading company data or import an attributable value via CSV/JSON import. Missing data is not zero."
        : "Not available from the connected sources or loaded financial statements. Retry loading company data or import an attributable value via CSV/JSON import.",
      sectorComparison: null,
    };
  }

  const fmtVal = Number(val).toLocaleString("en-IN", {
    maximumFractionDigits: 2,
  });
  let status = "neutral";
  let statusLabel = "Moderate";
  let narrative = "";

  switch (metricKey) {
    case "pe":
      status =
        val <= 0
          ? "warning"
          : val <= 22
            ? "strong"
            : val <= 38
              ? "neutral"
              : "warning";
      statusLabel =
        val <= 0
          ? "Loss-making"
          : val <= 22
            ? "P/E at or below 22"
            : val <= 38
              ? "P/E above 22, at or below 38"
              : "P/E above 38";
      narrative =
        val > 0
          ? `The provider reports a P/E multiple of ${fmtVal}. Its earnings basis and price observation date are not supplied; this is not calculated from the adjacent price and EPS.`
          : `Earnings are currently negative or near zero (${fmtVal}).`;
      break;
    case "pb":
      status =
        val <= 0
          ? "warning"
          : val <= 3
            ? "strong"
            : val <= 6
              ? "neutral"
              : "warning";
      statusLabel =
        val <= 3 ? "Reasonable P/B" : val <= 6 ? "Moderate P/B" : "Premium P/B";
      narrative = `Shares trade at ${fmtVal} times the company's accounting net book value per share.`;
      break;
    case "roe":
      status = val >= 15 ? "strong" : val >= 10 ? "neutral" : "warning";
      statusLabel =
        val >= 15 ? "Strong ROE" : val >= 10 ? "Moderate ROE" : "Low Return";
      narrative = `Generates ₹${fmtVal} in net profit for every ₹100 of shareholders' equity deployed.`;
      break;
    case "roce":
      status = val >= 15 ? "strong" : val >= 10 ? "neutral" : "warning";
      statusLabel =
        val >= 15
          ? "High Efficiency"
          : val >= 10
            ? "Steady ROCE"
            : "Below Hurdle";
      narrative = `Earns ${fmtVal}% operating return on every ₹100 of total debt and equity capital employed.`;
      break;
    case "opm":
      status = val >= 15 ? "strong" : val >= 8 ? "neutral" : "warning";
      statusLabel =
        val >= 15
          ? "Healthy Margin"
          : val >= 8
            ? "Moderate Margin"
            : "Thin Margin";
      narrative = `Company retains ${fmtVal}% of revenue as operating profit after paying all core operating costs.`;
      break;
    case "debtEquity":
      status = val <= 0.5 ? "strong" : val <= 1.2 ? "neutral" : "warning";
      statusLabel =
        val === 0
          ? "Debt-Free"
          : val <= 0.5
            ? "Low Leverage"
            : val <= 1.2
              ? "Manageable Debt"
              : "High Leverage";
      narrative = `Relies on ₹${fmtVal} of borrowed debt per ₹1.00 of shareholder equity.`;
      break;
    case "currentRatio":
      status = val >= 1.5 ? "strong" : val >= 1.0 ? "neutral" : "warning";
      statusLabel =
        val >= 1.5
          ? "Strong Liquidity"
          : val >= 1.0
            ? "Adequate Buffer"
            : "Tight Liquidity";
      narrative = `Company holds ₹${fmtVal} in liquid current assets to cover every ₹1.00 of short-term debt.`;
      break;
    case "dividendYield":
      status = val >= 2 ? "strong" : val > 0 ? "neutral" : "neutral";
      statusLabel =
        val >= 2
          ? "Income Payer"
          : val > 0
            ? "Modest Payout"
            : "No Dividend Yield";
      narrative = `Distributes ${fmtVal}% of the current share price annually in cash dividends.`;
      break;
    case "salesGrowth":
      status = val >= 12 ? "strong" : val >= 4 ? "neutral" : "warning";
      statusLabel =
        val >= 12
          ? "Fast Expansion"
          : val >= 4
            ? "Steady Growth"
            : "Slowing Sales";
      narrative = `Top-line revenue changed by ${fmtVal}% year-over-year.`;
      break;
    case "profitGrowth":
      status = val >= 15 ? "strong" : val >= 5 ? "neutral" : "warning";
      statusLabel =
        val >= 15
          ? "Strong Earnings Growth"
          : val >= 5
            ? "Moderate Growth"
            : "Earnings Pressure";
      narrative = `Net profit changed by ${fmtVal}% compared to the prior year period.`;
      break;
    case "eps":
      status = val > 0 ? "strong" : "warning";
      statusLabel = val > 0 ? "Profitable Per Share" : "Negative EPS";
      narrative = `Reported EPS is ₹${fmtVal}. Check its reporting period, accounting basis and share denominator before comparison.`;
      break;
    case "promoterHolding":
      status = val >= 50 ? "strong" : val >= 30 ? "neutral" : "warning";
      statusLabel =
        val >= 50
          ? "High Skin in Game"
          : val >= 30
            ? "Balanced Ownership"
            : "Widely Held";
      narrative = `Founders and promoters directly hold ${fmtVal}% of total company shares.`;
      break;
    default:
      narrative = `Reported ${meta.plainLabel.toLowerCase()} is ${fmtVal}${meta.unit}.`;
  }

  let sectorComparison = null;
  if (sectorVal != null && sectorVal > 0) {
    const diffPct = ((val - sectorVal) / Math.abs(sectorVal)) * 100;
    const fmtSector = sectorVal.toLocaleString("en-IN", {
      maximumFractionDigits: 2,
    });
    if (
      metricKey === "pe" ||
      metricKey === "pb" ||
      metricKey === "debtEquity"
    ) {
      sectorComparison =
        val < sectorVal
          ? `${Math.abs(diffPct).toFixed(0)}% lower than sector benchmark (${fmtSector}${meta.unit})`
          : `${Math.abs(diffPct).toFixed(0)}% above sector benchmark (${fmtSector}${meta.unit})`;
    } else {
      sectorComparison =
        val >= sectorVal
          ? `${Math.abs(diffPct).toFixed(0)}% above sector benchmark (${fmtSector}${meta.unit})`
          : `${Math.abs(diffPct).toFixed(0)}% below sector benchmark (${fmtSector}${meta.unit})`;
    }
  }

  return {
    ...meta,
    value: val,
    sectorMedian: sectorVal,
    status,
    statusLabel,
    narrative,
    sectorComparison,
  };
}

export function generateProsAndCons(stock = {}, apiPayload = []) {
  stock = { ...stock };
  for (const key of Object.keys(FIELDS))
    if (metricState(stock, key) !== "valid") stock[key] = null;
  const pros = [];
  const cons = [];
  const sectorMap = {};
  if (Array.isArray(apiPayload)) {
    for (const r of apiPayload) {
      if (r.name && r.sector_value != null) {
        sectorMap[r.name] = ratioNumber(r.sector_value);
      }
    }
  }

  const roe = ratioNumber(stock.roe);
  const roce = ratioNumber(stock.roce);
  const pe = ratioNumber(stock.pe);
  const pb = ratioNumber(stock.pb);
  const de = ratioNumber(stock.debtEquity);
  const div = ratioNumber(stock.dividendYield);
  const sg = ratioNumber(stock.salesGrowth);
  const pg = ratioNumber(stock.profitGrowth);
  const opm = ratioNumber(stock.opm);
  const prom = ratioNumber(stock.promoterHolding);

  if (de != null) {
    if (de === 0)
      pros.push(
        "Reported D/E is zero; review the debt definition and reporting period.",
      );
    else if (de < 0.5)
      pros.push(
        `Conservative balance sheet with low debt-to-equity of ${de.toFixed(2)}.`,
      );
    else if (de > 1.5)
      cons.push(
        `Elevated leverage with debt-to-equity ratio at ${de.toFixed(2)}.`,
      );
  }
  if (roe != null) {
    if (roe >= 15)
      pros.push(`Reported Return on Equity (ROE) of ${roe.toFixed(1)}%.`);
    else if (roe < 9)
      cons.push(
        `Company has a low return on equity of ${roe.toFixed(2)}% under the absolute 9% reference threshold.`,
      );
  }
  if (roce != null) {
    if (roce >= 16)
      pros.push(
        `Healthy operating efficiency with ROCE at ${roce.toFixed(1)}%.`,
      );
    else if (roce < 9)
      cons.push(
        `Sub-par Return on Capital Employed (ROCE) of ${roce.toFixed(2)}%.`,
      );
  }
  if (pe != null) {
    const secPe = sectorMap["P/E"];
    if (pe > 0 && pe <= 22)
      pros.push(
        `P/E is below this model’s absolute threshold of 22: ${pe.toFixed(1)} P/E.`,
      );
    else if (pe > 0 && secPe && pe < secPe * 0.85)
      pros.push(
        `Valued at a discount (${pe.toFixed(1)} P/E) compared to provider benchmark (${secPe.toFixed(1)}).`,
      );
    else if (pe > 45)
      cons.push(
        `Stock trades at an elevated valuation multiple of ${pe.toFixed(1)} times earnings.`,
      );
    else if (pe < 0)
      cons.push("Company reported negative trailing earnings (loss-making).");
  }
  if (pb != null && pb > 6 && (roe == null || roe < 18)) {
    cons.push(
      `Stock is trading at ${pb.toFixed(2)} times its book value without commensurate ROE.`,
    );
  }
  if (div != null && div >= 2) {
    pros.push(
      `Provides an attractive cash dividend yield of ${div.toFixed(2)}%.`,
    );
  }
  if (sg != null) {
    if (sg >= 12)
      pros.push(`Delivering healthy revenue growth of ${sg.toFixed(1)}% YoY.`);
    else if (sg < 3)
      cons.push(`Muted top-line sales growth of ${sg.toFixed(1)}% YoY.`);
  }
  if (pg != null) {
    if (pg >= 15)
      pros.push(
        `Strong bottom-line profit expansion of ${pg.toFixed(1)}% YoY.`,
      );
    else if (pg < 0)
      cons.push(`Net profit contracted by ${Math.abs(pg).toFixed(1)}% YoY.`);
  }
  if (opm != null) {
    if (opm >= 18)
      pros.push(
        `High operating margin of ${opm.toFixed(1)}% meets the 18% margin threshold; it does not establish pricing power.`,
      );
    else if (opm < 7)
      cons.push(`Thin operating profit margin of ${opm.toFixed(1)}%.`);
  }
  if (prom != null) {
    if (prom >= 50)
      pros.push(
        `Strong promoter skin-in-the-game at ${prom.toFixed(1)}% ownership.`,
      );
    else if (prom < 25)
      cons.push(`Low promoter shareholding of ${prom.toFixed(1)}%.`);
  }

  if (!pros.length) {
    if (
      stock.price != null &&
      stock.high52 != null &&
      stock.price >= stock.high52 * 0.9
    ) {
      pros.push(
        "Trading within 10% of its 52-week high, showing resilient price trend.",
      );
    } else {
      pros.push(
        "Load API key ratios or import supplemental fundamentals to unlock full strengths.",
      );
    }
  }
  if (!cons.length) {
    if (pe == null && roe == null) {
      cons.push("Fundamental ratios not yet loaded for this security.");
    } else {
      cons.push(
        "No major balance-sheet or profitability red flags detected in loaded fields.",
      );
    }
  }

  return { pros: pros.slice(0, 5), cons: cons.slice(0, 5) };
}

export function computeExecutiveVerdict(stock = {}, apiPayload = []) {
  const groups = [
    ["roe", "roce", "opm"],
    ["pe", "pb"],
    ["debtEquity"],
    ["salesGrowth", "profitGrowth"],
    ["price", "high52", "low52", "change"],
  ];
  const clean = { ...stock };
  for (const key of groups.flat())
    if (metricState(stock, key) !== "valid") clean[key] = null;
  if (!(clean.pe > 0)) clean.pe = null;
  if (!(clean.pb > 0)) clean.pb = null;
  if (!(clean.debtEquity >= 0)) clean.debtEquity = null;
  if (!(clean.price > 0 && clean.low52 > 0 && clean.high52 > clean.low52)) {
    clean.high52 = null;
    clean.low52 = null;
  }
  const result = legacyVerdict(clean, apiPayload);
  const missing = groups.flat().filter((key) => clean[key] == null);
  result.inputIssues = {
    missing: [],
    invalid: [],
    notApplicable: [],
    review: [],
  };
  for (const key of missing) {
    const state = metricState(stock, key);
    const category =
      state === "not-applicable"
        ? "notApplicable"
        : state === "invalid"
          ? "invalid"
          : ["unsuitable", "review-required", "valid"].includes(state)
            ? "review"
            : "missing";
    result.inputIssues[category].push(key);
  }
  const sectorUnsupported = /bank|financial/i.test(
    `${stock.sector || ""} ${stock.name || ""}`,
  );
  const instrumentUnsupported = /ETF|FUND|INDEX/i.test(
    stock.instrumentType || stock.instrument_type || "",
  );
  result.modelSupported = !sectorUnsupported && !instrumentUnsupported;
  result.methodologyVersion = "2.0.0";
  result.confidence = `${groups.flat().length - missing.length} / ${groups.flat().length} required inputs usable`;
  result.missingInputs = missing;
  result.factors = result.factors.map((factor, i) =>
    groups[i].some((key) => clean[key] == null)
      ? { ...factor, score: null, status: "neutral" }
      : factor,
  );
  if (missing.length || !result.modelSupported) {
    result.composite = null;
    result.verdictLabel = sectorUnsupported
      ? "Model not supported for this sector"
      : instrumentUnsupported
        ? "Model not supported for this instrument"
        : result.inputIssues.invalid.length
          ? "Invalid inputs"
          : result.inputIssues.review.length
            ? "Inputs need review"
            : "Missing data";
    result.verdictTone = "neutral";
    result.summary = !result.modelSupported
      ? "Score withheld: this operating-company model does not support this sector or instrument. Not-applicable metrics are not missing data; another refresh will not make this model suitable."
      : `Score withheld. ${Object.entries(result.inputIssues)
          .filter(([, fields]) => fields.length)
          .map(
            ([category, fields]) =>
              `${category === "notApplicable" ? "Not applicable" : category === "review" ? "Unsuitable or review required" : category}: ${fields.join(", ")}`,
          )
          .join(". ")}. No values are imputed. Methodology 2.0.0.`;
    result.primaryDriver = "Score withheld";
    result.primaryRisk = !result.modelSupported
      ? "Sector/instrument outside model scope"
      : result.verdictLabel;
  }
  return result;
}

function legacyVerdict(stock = {}, apiPayload = []) {
  const roe = ratioNumber(stock.roe);
  const roce = ratioNumber(stock.roce);
  const pe = ratioNumber(stock.pe);
  const pb = ratioNumber(stock.pb);
  const de = ratioNumber(stock.debtEquity);
  const sg = ratioNumber(stock.salesGrowth);
  const pg = ratioNumber(stock.profitGrowth);
  const opm = ratioNumber(stock.opm);
  const div = ratioNumber(stock.dividendYield);
  const price = ratioNumber(stock.price);
  const high52 = ratioNumber(stock.high52);
  const low52 = ratioNumber(stock.low52);
  const change = ratioNumber(stock.change);

  let profScore = 55;
  if (roe != null || roce != null || opm != null) {
    const rVal = roe ?? roce ?? 12;
    const cVal = roce ?? roe ?? 12;
    const mVal = opm ?? 14;
    profScore = Math.max(
      15,
      Math.min(
        98,
        Math.round(
          Math.min(100, (rVal / 22) * 85) * 0.45 +
            Math.min(100, (cVal / 22) * 85) * 0.35 +
            Math.min(100, (mVal / 20) * 80) * 0.2,
        ),
      ),
    );
  }

  let valScore = 55;
  if (pe != null || pb != null) {
    if (pe != null && pe <= 0) {
      valScore = 25;
    } else {
      const pePart =
        pe != null ? Math.max(20, Math.min(95, 105 - pe * 1.8)) : 60;
      const pbPart =
        pb != null && pb > 0
          ? Math.max(20, Math.min(95, 100 - pb * 8))
          : pePart;
      valScore = Math.round(pePart * 0.7 + pbPart * 0.3);
    }
  }

  let healthScore = 60;
  if (de != null) {
    healthScore =
      de === 0 ? 95 : de <= 0.3 ? 88 : de <= 0.7 ? 75 : de <= 1.2 ? 58 : 35;
  } else if (roce != null && roe != null) {
    healthScore = roce >= roe * 0.9 ? 78 : 58;
  }

  let growthScore = 55;
  if (sg != null || pg != null) {
    const sPart = sg != null ? Math.max(20, Math.min(96, 50 + sg * 2.2)) : 55;
    const pPart =
      pg != null ? Math.max(20, Math.min(96, 50 + pg * 1.8)) : sPart;
    growthScore = Math.round(sPart * 0.5 + pPart * 0.5);
  } else if (roe != null && roe >= 16) {
    growthScore = 74;
  }

  let momScore = 55;
  if (price != null && high52 != null && low52 != null && high52 > low52) {
    const pos = ((price - low52) / (high52 - low52)) * 100;
    const chgBoost =
      change != null ? Math.max(-10, Math.min(10, change * 2)) : 0;
    momScore = Math.round(
      Math.max(15, Math.min(96, pos * 0.85 + 10 + chgBoost)),
    );
  } else if (change != null) {
    momScore = Math.round(Math.max(25, Math.min(90, 55 + change * 5)));
  }

  const hasFundamentals =
    roe != null || roce != null || pe != null || de != null || sg != null;
  const hasPrice = price != null;

  const composite = Math.round(
    profScore * 0.3 +
      valScore * 0.25 +
      healthScore * 0.2 +
      growthScore * 0.15 +
      momScore * 0.1,
  );

  let verdictLabel = "Balanced Profile";
  let verdictTone = "neutral";
  if (!hasFundamentals && !hasPrice) {
    verdictLabel = "Awaiting Snapshot Data";
    verdictTone = "neutral";
  } else if (composite >= 72) {
    verdictLabel = "Strong Alignment";
    verdictTone = "strong";
  } else if (composite < 48) {
    verdictLabel = "Watch / Elevated Risk";
    verdictTone = "warning";
  }

  const factors = [
    {
      label: "Profitability & Returns (30%)",
      score: profScore,
      status:
        profScore >= 70 ? "strong" : profScore >= 50 ? "neutral" : "warning",
    },
    {
      label: "Valuation Comfort (25%)",
      score: valScore,
      status:
        valScore >= 70 ? "strong" : valScore >= 50 ? "neutral" : "warning",
    },
    {
      label: "Balance Sheet Health (20%)",
      score: healthScore,
      status:
        healthScore >= 70
          ? "strong"
          : healthScore >= 50
            ? "neutral"
            : "warning",
    },
    {
      label: "Growth & Efficiency (15%)",
      score: growthScore,
      status:
        growthScore >= 70
          ? "strong"
          : growthScore >= 50
            ? "neutral"
            : "warning",
    },
    {
      label: "Price Trend & Momentum (10%)",
      score: momScore,
      status:
        momScore >= 70 ? "strong" : momScore >= 50 ? "neutral" : "warning",
    },
  ];

  const sortedFactors = [...factors].sort((a, b) => b.score - a.score);
  const primaryDriver =
    hasFundamentals || hasPrice
      ? `${sortedFactors[0].label.split(" (")[0]} (${sortedFactors[0].score}/100)`
      : "Load ratios or quotes to evaluate";
  const lowestFactor = sortedFactors[sortedFactors.length - 1];
  const primaryRisk =
    hasFundamentals || hasPrice
      ? lowestFactor.score < 55
        ? `${lowestFactor.label.split(" (")[0]} (${lowestFactor.score}/100)`
        : "Moderate market & sector cyclicality"
      : "Incomplete ratio coverage";

  const loadedFieldsCount = [
    price,
    pe,
    pb,
    roe,
    roce,
    de,
    sg,
    pg,
    opm,
    div,
  ].filter((x) => x != null).length;
  const confidence =
    loadedFieldsCount >= 6
      ? "Six or more inputs available"
      : loadedFieldsCount >= 3
        ? "Medium · Partial ratio coverage"
        : "Low · Load ratios or import data";

  const checklist = [
    {
      label: "Capital Efficiency (ROCE > 15%)",
      status: roce == null ? "neutral" : roce >= 15 ? "strong" : "warning",
      detail: roce != null ? `${roce.toFixed(1)}%` : "Derived / Import",
    },
    {
      label: "Shareholder Returns (ROE > 15%)",
      status: roe == null ? "neutral" : roe >= 15 ? "strong" : "warning",
      detail: roe != null ? `${roe.toFixed(1)}%` : "Loading…",
    },
    {
      label: "Valuation Multiple (0 < P/E < 28)",
      status:
        pe == null
          ? "neutral"
          : pe > 0 && pe <= 28
            ? "strong"
            : pe > 28 && pe <= 45
              ? "neutral"
              : "warning",
      detail: pe != null ? `${pe.toFixed(1)}` : "Loading…",
    },
    {
      label: "Balance Sheet Leverage (D/E < 0.5)",
      status:
        de == null
          ? "neutral"
          : de <= 0.5
            ? "strong"
            : de <= 1.0
              ? "neutral"
              : "warning",
      detail: de != null ? `${de.toFixed(2)}` : "From Balance Sheet",
    },
    {
      label: "Operating Margin Buffer (OPM > 12%)",
      status:
        opm == null
          ? "neutral"
          : opm >= 12
            ? "strong"
            : opm >= 7
              ? "neutral"
              : "warning",
      detail: opm != null ? `${opm.toFixed(1)}%` : "From P&L",
    },
    {
      label: "Revenue Expansion (Sales Growth > 10%)",
      status:
        sg == null
          ? "neutral"
          : sg >= 10
            ? "strong"
            : sg >= 4
              ? "neutral"
              : "warning",
      detail: sg != null ? `${sg.toFixed(1)}%` : "From P&L",
    },
    {
      label: "Earnings Momentum (Profit Growth > 12%)",
      status:
        pg == null
          ? "neutral"
          : pg >= 12
            ? "strong"
            : pg >= 4
              ? "neutral"
              : "warning",
      detail: pg != null ? `${pg.toFixed(1)}%` : "From P&L",
    },
    {
      label: "52-Week Price Strength (> 75% of High)",
      status:
        price != null && high52 != null && high52 > 0
          ? price >= high52 * 0.75
            ? "strong"
            : price >= high52 * 0.55
              ? "neutral"
              : "warning"
          : "neutral",
      detail:
        price != null && high52 != null && high52 > 0
          ? `${((price / high52) * 100).toFixed(0)}% of 52W High`
          : "Quote needed",
    },
  ];

  const { pros, cons } = generateProsAndCons(stock, apiPayload);

  const summary =
    hasFundamentals || hasPrice
      ? `${stock.name || stock.symbol} scores ${composite}/100 (${verdictLabel}) based on deterministic weighting across profitability (30%), valuation comfort (25%), balance sheet health (20%), growth (15%), and price trend (10%).`
      : `Select "Refresh prices" or "Load universe ratios" to compute a live multi-factor conviction score for ${stock.name || stock.symbol}.`;

  return {
    composite,
    verdictLabel,
    verdictTone,
    primaryDriver,
    primaryRisk,
    confidence,
    summary,
    factors,
    checklist,
    pros,
    cons,
  };
}
