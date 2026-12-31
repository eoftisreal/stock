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
  return withQuoteMetrics(out);
}

// Recalculate price-dependent metrics whenever a REST quote or fundamentals arrive.
export function withQuoteMetrics(row) {
  if (!(row.price > 0) || !Number.isFinite(row.price)) return row;
  const out = { ...row };
  if (
    out.issuedShares > 0 &&
    (!out.marketCap || out.marketCapSource?.startsWith("NSE "))
  ) {
    out.marketCap = Number(((out.issuedShares * out.price) / 1e7).toFixed(4));
    out.marketCapSource = "NSE issued shares × quoted price";
    out.marketCapAsOf = out.quoteTime || "Quote date unavailable";
    out.marketCapBasis = "Issued shares as of " + out.sharesAsOf;
    out.marketCapRetrievedAt = out.quoteRetrievedAt;
    out.marketCapUrl = out.sharesUrl;
    out.marketCapInputs = {
      price: out.price,
      issuedShares: out.issuedShares,
      sharesAsOf: out.sharesAsOf,
    };
  }
  if (
    Number.isFinite(out.trailingDividend) &&
    (out.dividendYield == null ||
      out.dividendYieldSource === "Calculated from Upstox dividends")
  ) {
    out.dividendYield = Number(
      ((100 * out.trailingDividend) / out.price).toFixed(2),
    );
    out.dividendYieldSource = "Calculated from Upstox dividends";
    out.dividendYieldBasis = "Trailing 12 months";
    out.dividendYieldAsOf = out.dividendThrough;
    out.dividendYieldRetrievedAt = out.dividendChecked;
    out.dividendYieldInputs = {
      perShare: out.trailingDividend,
      price: out.price,
      quoteTime: out.quoteTime,
    };
    out.dividendYieldUnit = "%";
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

export const PROVENANCE_VERSION = 3;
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

// Accept the REST statement format and explicitly normalized statements.
// Separate annual periods from quarterly observations and never use liabilities as debt.
export function deriveRatiosFromStatements({
  stock = {},
  incomePayload,
  balancePayload,
} = {}) {
  const out = {};
  const annual = (data) => {
    if (!data || (data.time_period && data.time_period !== "yearly"))
      return null;
    if (data.units_in !== "crore" && data.unit !== "INR crore") return null;
    const basis = data.type ?? data.basis;
    return ["consolidated", "standalone"].includes(basis) ? basis : null;
  };
  const incomeBasis = annual(incomePayload),
    balanceBasis = annual(balancePayload);
  const entries = (data, part) => statementRows(data, part);
  const select = (rows, pattern) => {
    const row = rows.find((r) =>
      pattern.test(r.label.replaceAll("_", " ").trim()),
    );
    return (row?.history || [])
      .map((h) => ({
        ...h,
        date: Date.parse(
          /^\d{4}$/.test(h.period) ? h.period + "-03-31" : h.period,
        ),
      }))
      .filter((h) => Number.isFinite(h.date))
      .sort((a, b) => b.date - a.date);
  };
  const put = (key, value, period, basis, inputs) => {
    if (stock[key] != null || !Number.isFinite(value) || !period) return;
    out[key] = Number(value.toFixed(2));
    out[key + "Source"] = "Calculated from Upstox statements";
    out[key + "AsOf"] = period;
    out[key + "Basis"] = basis;
    out[key + "Unit"] = FIELDS[key][1] || "ratio";
    out[key + "RetrievedAt"] = new Date().toISOString();
    out[key + "Inputs"] = inputs;
  };
  const income = incomeBasis
    ? [
        ...entries(incomePayload, "income_statement"),
        ...entries(incomePayload, "full_statement"),
      ]
    : [];
  const sales = select(
    income,
    /^(revenue( from operations)?|sales|total income|interest earned)$/i,
  );
  const profit = select(
    income,
    /^(net profit( after tax)?|profit after tax|net income)$/i,
  );
  const [op] = select(income, /^(operating profit( ebit)?|ebit)$/i);
  const [eps] = select(income, /^(eps|earnings per share)(\s*-?\s*basic)?$/i);
  if (eps?.value != null)
    put("eps", eps.value, eps.period, incomeBasis, {
      row: "Basic EPS",
      reportedValue: eps.value,
    });
  for (const [key, [latest, prior]] of [
    ["salesGrowth", sales],
    ["profitGrowth", profit],
  ]) {
    if (latest?.value == null || prior?.value == null || prior.value === 0)
      continue;
    const days = (latest.date - prior.date) / 86400000;
    if (days >= 350 && days <= 380)
      put(
        key,
        ((latest.value - prior.value) * 100) / Math.abs(prior.value),
        latest.period,
        incomeBasis,
        { latest, prior },
      );
  }
  if (sales[0]?.value > 0 && op?.value != null && op.date === sales[0].date)
    put("opm", (op.value * 100) / sales[0].value, op.period, incomeBasis, {
      operatingProfit: op.value,
      revenue: sales[0].value,
    });
  if (balanceBasis) {
    const rows = entries(balancePayload, "full_statement");
    if (Array.isArray(balancePayload.history)) {
      for (const key of ["total_debt", "total_equity"])
        if (balancePayload.history.some((h) => h[key] != null))
          rows.push({
            label: key,
            history: balancePayload.history.map((h) => ({
              period: h.period,
              value: numeric(h[key]),
            })),
          });
    }
    const [debt] = select(rows, /^(total )?(debt|borrowings?)$/i);
    const [equity] = select(
      rows,
      /^(shareholders[’']? equity|total equity|net worth)$/i,
    );
    if (
      debt?.value != null &&
      debt.value >= 0 &&
      equity?.value > 0 &&
      debt.date === equity.date
    ) {
      const inputs = { debt: debt.value, equity: equity.value };
      put(
        "debtEquity",
        debt.value / equity.value,
        debt.period,
        balanceBasis,
        inputs,
      );
      if (
        incomeBasis === balanceBasis &&
        op?.value != null &&
        op.date === debt.date
      )
        put(
          "roce",
          (op.value * 100) / (equity.value + debt.value),
          op.period,
          balanceBasis,
          { ...inputs, operatingProfit: op.value },
        );
    }
  }
  return out;
}

// Compute multi-year efficiency and return ratios from aligned annual statements.
// Supplement only missing items in the same period, basis and units.
export function computeHistoricalRatios({
  incomePayload,
  balancePayload,
  filings,
  manual = {},
  selectedBasis,
} = {}) {
  const annualBasis = (data) => {
    if (!data || (data.time_period && data.time_period !== "yearly"))
      return null;
    if (data.units_in && data.units_in.toLowerCase() !== "crore") return null;
    if (data.unit && data.unit !== "INR crore") return null;
    const basis = data.type ?? data.basis;
    return ["consolidated", "standalone"].includes(basis) ? basis : null;
  };
  const incomeBasis = annualBasis(incomePayload);
  const balanceBasis = annualBasis(balancePayload);
  const basis =
    incomeBasis && balanceBasis && incomeBasis === balanceBasis
      ? incomeBasis
      : incomeBasis || balanceBasis;
  if (
    !incomeBasis ||
    !balanceBasis ||
    incomeBasis !== balanceBasis ||
    (selectedBasis && basis !== selectedBasis)
  ) {
    return {
      basis: null,
      periods: [],
      rows: [],
      details: [],
      hasAnyData: false,
      cogsBasis: null,
      workingCapitalBasis: null,
      missingInputs: [],
    };
  }

  const normalizeLabel = (label) =>
    String(label || "")
      .replaceAll("_", " ")
      .replace(/[()[\],:/-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const MONTHS = {
    jan: 0,
    feb: 1,
    mar: 2,
    apr: 3,
    may: 4,
    jun: 5,
    jul: 6,
    aug: 7,
    sep: 8,
    sept: 8,
    oct: 9,
    nov: 10,
    dec: 11,
  };

  // Always parse reporting periods in UTC so "Mar 2023" never shifts to "Feb 2023" in IST/positive offsets.
  const parseDate = (period) => {
    const raw = String(period || "").trim();
    if (/^\d{4}$/.test(raw)) return Date.UTC(Number(raw), 2, 31);
    const iso = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/.exec(raw);
    if (iso) {
      return Date.UTC(
        Number(iso[1]),
        Number(iso[2]) - 1,
        iso[3] ? Number(iso[3]) : 1,
      );
    }
    const monYear = /^([a-z]{3,9})\s+'?(\d{2,4})$/i.exec(raw);
    if (monYear) {
      const m =
        MONTHS[monYear[1].slice(0, 4).toLowerCase()] ??
        MONTHS[monYear[1].slice(0, 3).toLowerCase()];
      if (m != null) {
        const y =
          monYear[2].length === 2
            ? Number(`20${monYear[2]}`)
            : Number(monYear[2]);
        return Date.UTC(y, m, 1);
      }
    }
    const fy = /^fy\s*'?(?:\d{2,4}\s*[-–/]\s*)?(\d{2,4})$/i.exec(raw);
    if (fy) {
      const y = fy[1].length === 2 ? Number(`20${fy[1]}`) : Number(fy[1]);
      return Date.UTC(y, 2, 31);
    }
    const dmy = /^(\d{1,2})[-/\s]([a-z]{3,9})[-/\s]'?(\d{2,4})$/i.exec(raw);
    if (dmy) {
      const m =
        MONTHS[dmy[2].slice(0, 4).toLowerCase()] ??
        MONTHS[dmy[2].slice(0, 3).toLowerCase()];
      if (m != null) {
        const y = dmy[3].length === 2 ? Number(`20${dmy[3]}`) : Number(dmy[3]);
        return Date.UTC(y, m, Number(dmy[1]));
      }
    }
    return NaN;
  };

  const toPeriodKey = (period) => {
    const d = parseDate(period);
    if (Number.isFinite(d)) return new Date(d).toISOString().slice(0, 7);
    return null;
  };

  const formatPeriod = (period) => {
    const raw = String(period || "").trim();
    if (/^\d{4}$/.test(raw)) return `Mar ${raw}`;
    const d = parseDate(raw);
    if (Number.isFinite(d)) {
      return new Date(d).toLocaleString("en-US", {
        timeZone: "UTC",
        month: "short",
        year: "numeric",
      });
    }
    return raw;
  };

  const flattenStatement = (list, out = []) => {
    if (!Array.isArray(list)) return out;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      if (Array.isArray(item.history)) {
        out.push({
          label: item.particular || item.category || item.name || "Metric",
          history: item.history.map((h) => ({
            period: String(h.period),
            value: ratioNumber(h.value),
          })),
        });
      }
      for (const nestedKey of [
        "children",
        "sub_items",
        "subItems",
        "items",
        "breakdown",
        "details",
        "rows",
      ]) {
        if (Array.isArray(item[nestedKey])) {
          flattenStatement(item[nestedKey], out);
        }
      }
    }
    return out;
  };

  const incomeRows = incomeBasis
    ? [
        ...flattenStatement(incomePayload?.full_statement),
        ...flattenStatement(incomePayload?.income_statement),
      ]
    : [];
  const balanceRows = balanceBasis
    ? flattenStatement(balancePayload?.full_statement)
    : [];

  const periodLabels = new Map();
  const indexRow = (row) => {
    const map = new Map();
    if (!row) return map;
    for (const h of row.history || []) {
      const key = toPeriodKey(h.period);
      if (!key) continue;
      if (!periodLabels.has(key)) periodLabels.set(key, formatPeriod(h.period));
      if (h.value != null && Number.isFinite(h.value) && !map.has(key)) {
        map.set(key, h.value);
      }
    }
    return map;
  };

  const findRow = (rows, patterns, exclude = null) => {
    const combined = new Map();
    for (const pattern of patterns) {
      const candidates = rows.filter((r) => {
        const text = normalizeLabel(r.label);
        if (exclude && exclude.test(text)) return false;
        return pattern.test(text);
      });
      for (const row of candidates) {
        for (const [period, value] of indexRow(row)) {
          if (!combined.has(period)) combined.set(period, value);
        }
      }
    }
    return combined;
  };

  const sales = findRow(incomeRows, [
    /^(revenue from operations|net sales|sales|total revenue from operations|revenue)$/i,
    /\brevenue from operations\b/i,
  ]);
  const ebitExplicit = findRow(incomeRows, [
    /^(operating profit ebit|ebit|profit before interest and tax(es)?|pbit)$/i,
    /\bebit\b/i,
  ]);
  const operatingProfit = findRow(incomeRows, [
    /^(operating profit|operating income)$/i,
  ]);
  const netIncome = findRow(incomeRows, [
    /^(profit after tax|net profit|net income)$/i,
  ]);
  const pbt = findRow(incomeRows, [
    /^(profit before tax(es)?|pbt|earnings before tax(es)?)$/i,
  ]);
  const financeCosts = findRow(incomeRows, [
    /^(finance costs?|interest expense|interest paid|borrowing costs?|interest)$/i,
  ]);
  const cogsExplicit = findRow(incomeRows, [
    /^(cost of goods sold|cogs|cost of sales|cost of revenue|total cost of goods sold)$/i,
  ]);
  const rawMaterials = findRow(incomeRows, [
    /^(cost of materials? consumed|raw materials? cost|raw materials? consumed|raw materials?)$/i,
    /\bcost of materials? consumed\b/i,
  ]);
  const purchases = findRow(incomeRows, [
    /^(purchases? of stock in trade|traded goods purchased|purchases? of traded goods)$/i,
  ]);
  const inventoryChange = findRow(incomeRows, [/^changes? in inventories/i]);

  const receivables = findRow(
    balanceRows,
    [
      /^(trade receivables?|accounts? receivables?|sundry debtors?|debtors?|receivables?)$/i,
      /^(total )?(trade|accounts?) receivables?( net| current)?$/i,
      /\b(trade|accounts?) receivables?\b/i,
      /\bsundry debtors?\b/i,
    ],
    /\b(other|non current|long term|deferred|tax|loan|advance|impairment|allowance|provision)\b/i,
  );
  const inventories = findRow(
    balanceRows,
    [
      /^(inventor(y|ies)|total inventor(y|ies)|inventor(y|ies) net)$/i,
      /\binventor(y|ies)\b/i,
      /\bstock in trade\b/i,
    ],
    /\b(change|changes|increase|decrease|opening|closing|write|provision)\b/i,
  );
  const payables = findRow(
    balanceRows,
    [
      /^(trade payables?|accounts? payables?|sundry creditors?|creditors?|payables?)$/i,
      /^(total )?(trade|accounts?) payables?( net| current)?$/i,
      /\b(trade|accounts?) payables?\b/i,
      /\bsundry creditors?\b/i,
    ],
    /\b(other|non current|long term|deferred|tax|lease|provision|micro|msme)\b/i,
  );
  const currentAssets = findRow(balanceRows, [
    /^(total current assets?|current assets?)$/i,
  ]);
  const currentLiabilities = findRow(balanceRows, [
    /^(total current liabilit(y|ies)|current liabilit(y|ies))$/i,
  ]);
  const totalAssets = findRow(balanceRows, [/^(total assets?|total asset)$/i]);
  const debt = findRow(balanceRows, [
    /^(total )?(debt|borrowings?)$/i,
    /^total borrowings?$/i,
  ]);
  const equity = findRow(balanceRows, [
    /^(shareholders[’']? equity|total equity|net worth|total shareholders[’']? funds?)$/i,
  ]);

  // Verify the instrument and basis against an overlapping statement before
  // extending the history. Never overwrite a restated or conflicting year.
  const archive = Object.entries(filings?.[basis] ?? {});
  if (archive.some(([key, row]) => totalAssets.get(key) === row.assets)) {
    for (const [key, row] of archive) {
      if (!Number.isFinite(row.assets) || !(row.revenue > 0)) continue;
      if (periodLabels.has(key) && totalAssets.get(key) !== row.assets)
        continue;
      periodLabels.set(key, formatPeriod(key));
      for (const [map, value] of [
        [totalAssets, row.assets],
        [sales, row.revenue],
        [pbt, row.pbt],
        [currentAssets, row.currentAssets],
        [currentLiabilities, row.currentLiabilities],
      ]) {
        if (!map.has(key) && Number.isFinite(value)) map.set(key, value);
      }
    }
  }
  const allKeys = [...periodLabels.keys()].sort();
  const missingInputs = new Set();
  const details = [];
  const debtorValues = [],
    inventoryValues = [],
    payableValues = [],
    cccValues = [],
    wcValues = [],
    roceValues = [],
    liquidity = [],
    margins = [],
    turnover = [],
    returnsOnAssets = [];
  const asDays = (value, denominator) =>
    value >= 0 && value != null && denominator > 0
      ? (value * 365) / denominator
      : null;
  const round = (n) => (n == null ? null : Math.round(n));
  for (const k of allKeys) {
    const candidate = filings?.[basis]?.[k];
    // A different asset total can indicate a restatement or an entity mismatch.
    const filing =
      candidate && totalAssets.get(k) === candidate.assets ? candidate : null;
    const supplied = manual[k] || {};
    const locked = {};
    const sources = {};
    const input = (name, map) => {
      const value = map.get(k) ?? filing?.[name];
      locked[name] = value != null;
      const entry = supplied[name];
      if (map.has(k)) sources[name] = "Statement";
      else if (value != null) sources[name] = "Annual filing";
      else if (Number.isFinite(entry) && entry >= 0)
        sources[name] = "Your entry";
      return value ?? (sources[name] ? entry : null);
    };
    const rev = sales.get(k);
    const recv = input("receivables", receivables);
    const inv = input("inventory", inventories);
    const pay = input("payables", payables);
    let cost = input("cogs", cogsExplicit);
    let costBasis = cost > 0 ? "cogs" : null;
    const costParts = [
      rawMaterials.get(k) ?? filing?.materials,
      purchases.get(k) ?? filing?.purchases,
      inventoryChange.get(k) ?? filing?.inventoryChange,
    ];
    if (cost == null && costParts.every(Number.isFinite)) {
      cost = costParts.reduce((a, b) => a + b, 0);
      if (cost > 0) costBasis = "materials";
    }
    const debtor = asDays(recv, rev),
      inventory = asDays(inv, cost),
      payable = asDays(pay, cost);
    const cycle = [debtor, inventory, payable].every(Number.isFinite)
      ? debtor + inventory - payable
      : null;
    const ca = currentAssets.get(k),
      cl = currentLiabilities.get(k);
    const wc =
      rev > 0 && ca != null && cl != null ? ((ca - cl) * 365) / rev : null;

    const finance = financeCosts.get(k) ?? filing?.financeCosts;
    const hasPbt = pbt.has(k) && finance != null;
    const ebit =
      ebitExplicit.get(k) ??
      (hasPbt ? pbt.get(k) + finance : operatingProfit.get(k));
    const ce =
      equity.has(k) && debt.has(k)
        ? equity.get(k) + debt.get(k)
        : totalAssets.has(k) && cl != null
          ? totalAssets.get(k) - cl
          : null;
    const roce = ebit != null && ce > 0 ? (ebit * 100) / ce : null;

    debtorValues.push(round(debtor));
    inventoryValues.push(round(inventory));
    payableValues.push(round(payable));
    cccValues.push(round(cycle));
    wcValues.push(round(wc));
    roceValues.push(roce == null ? null : Number(roce.toFixed(2)));
    liquidity.push(ca != null && cl > 0 ? Number((ca / cl).toFixed(2)) : null);
    margins.push(
      rev > 0 && netIncome.has(k)
        ? Number(((netIncome.get(k) * 100) / rev).toFixed(1))
        : null,
    );
    const assets = totalAssets.get(k);
    turnover.push(
      assets > 0 && rev != null ? Number((rev / assets).toFixed(2)) : null,
    );
    returnsOnAssets.push(
      assets > 0 && netIncome.has(k)
        ? Number(((netIncome.get(k) * 100) / assets).toFixed(2))
        : null,
    );
    details.push({
      key: k,
      rev,
      receivables: recv,
      inventory: inv,
      payables: pay,
      cogs: cost,
      costBasis,
      materials: costParts[0],
      purchases: costParts[1],
      inventoryChange: costParts[2],
      ebit,
      ce,
      ca,
      cl,
      assets,
      profit: netIncome.get(k),
      operatingProxy: !ebitExplicit.has(k) && !hasPbt && ebit != null,
      locked,
      sources,
      source: filing?.source,
      costSource:
        filing?.cogs != null && !cogsExplicit.has(k) ? filing.costSource : null,
    });
  }

  const rows = [
    { key: "debtorDays", label: "Debtor Days", unit: "", values: debtorValues },
    {
      key: "inventoryDays",
      label: "Inventory Days",
      unit: "",
      values: inventoryValues,
    },
    {
      key: "daysPayable",
      label: "Days Payable",
      unit: "",
      values: payableValues,
    },
    {
      key: "cashConversionCycle",
      label: "Cash Conversion Cycle",
      unit: "",
      emphasis: true,
      values: cccValues,
    },
    {
      key: "workingCapitalDays",
      label: "Working Capital Days",
      unit: "",
      values: wcValues,
    },
    {
      key: "rocePct",
      label: "ROCE %",
      unit: "%",
      emphasis: true,
      values: roceValues,
    },
  ];

  // Keep the requested ratios distinct from other ratios supported by totals.
  // Never fill a missing trade balance with a current-asset or liability total.
  const supplemental = [
    {
      key: "currentRatio",
      label: "Current Ratio",
      unit: "×",
      values: liquidity,
    },
    {
      key: "netMargin",
      label: "Net Profit Margin",
      unit: "%",
      values: margins,
    },
    {
      key: "assetTurnover",
      label: "Asset Turnover (year-end)",
      unit: "×",
      values: turnover,
    },
    {
      key: "returnOnAssets",
      label: "ROA (year-end)",
      unit: "%",
      values: returnsOnAssets,
    },
  ];
  if (rows.some((row) => row.values.every((v) => v == null))) {
    rows.push(
      ...supplemental.filter((row) => row.values.some((v) => v != null)),
    );
  }
  const activeIndices = allKeys
    .map((_, i) => i)
    .filter(
      (i) =>
        rows.some((row) => row.values[i] != null) || sales.get(allKeys[i]) > 0,
    )
    .slice(-12);
  const periods = activeIndices.map((i) => periodLabels.get(allKeys[i]));
  const visibleDetails = activeIndices.map((i) => details[i]);
  for (const d of visibleDetails) {
    if (d.receivables == null) missingInputs.add("Trade Receivables");
    if (d.inventory == null) missingInputs.add("Inventories");
    if (d.payables == null) missingInputs.add("Trade Payables");
    if (!d.costBasis && !d.locked.cogs) missingInputs.add("Cost of Goods Sold");
  }
  const filteredRows = rows.map((row) => ({
    ...row,
    values: activeIndices.map((i) => row.values[i]),
  }));

  return {
    basis,
    periods,
    rows: filteredRows,
    hasAnyData: activeIndices.length > 0,
    details: visibleDetails,
    cogsBasis: visibleDetails.some((d) => d.costBasis === "materials")
      ? "materials"
      : visibleDetails.some((d) => d.costBasis === "cogs")
        ? "cogs"
        : null,
    workingCapitalBasis: "standard",
    missingInputs: [...missingInputs],
  };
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
        "Load company ratios or import financial data to see more details.",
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
