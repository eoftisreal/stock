import { FIELDS } from "./screen.js";

export const FUND_FIELDS = Object.keys(FIELDS).filter(
  (k) => !["price", "change", "volume", "high52", "low52"].includes(k),
);

const HEADER_ALIASES = {
  ticker: "symbol",
  nse_symbol: "symbol",
  tradingsymbol: "symbol",
  company_symbol: "symbol",
  data_source: "source",
  provider: "source",
  as_of: "asOf",
  date: "asOf",
  reporting_date: "asOf",
  statement_basis: "basis",
  industry: "sector",
  mcap: "marketCap",
  market_cap: "marketCap",
  p_e: "pe",
  "p/e": "pe",
  p_b: "pb",
  "p/b": "pb",
  debt_to_equity: "debtEquity",
  de: "debtEquity",
  div_yield: "dividendYield",
  dividend_yield: "dividendYield",
  sales_growth: "salesGrowth",
  profit_growth: "profitGrowth",
  operating_margin: "opm",
  promoter_holding: "promoterHolding",
};

// RFC-style quoted fields, embedded commas/newlines and escaped quotes.
export function parseCSV(text) {
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (!quoted && cell.length)
        throw Error("Unexpected quote in CSV.");
      else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw Error("Unclosed CSV quote.");
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  if (rows.length < 2)
    throw Error("CSV needs a header and at least one data row.");
  const headers = rows.shift().map((x) => x.trim().replace(/^\uFEFF/, ""));
  if (new Set(headers).size !== headers.length)
    throw Error("Duplicate CSV headers.");
  return rows.map((r, i) => {
    if (r.length !== headers.length)
      throw Error(
        `CSV row ${i + 2} has ${r.length} cells; expected ${headers.length}.`,
      );
    return Object.fromEntries(headers.map((h, j) => [h, r[j].trim()]));
  });
}

export const annualHeaders = [
  "symbol",
  "basis",
  "period",
  "receivables",
  "inventory",
  "payables",
  "cogs",
];

// Validate the entire file before changing any saved figure. A blank cell
// leaves a previous entry intact. A reported zero is a meaningful balance.
export function parseAnnualFigures(text, catalog) {
  const keys = new Map(catalog.map((s) => [s.symbol, s.key]));
  const rows = parseCSV(text);
  if (rows.length > 15000)
    throw Error("Import up to 15,000 annual records at a time.");
  if (Object.keys(rows[0]).some((k) => !annualHeaders.includes(k)))
    throw Error("Unknown column. Use the annual figures template.");
  const updates = {};
  for (const [index, row] of rows.entries()) {
    const fail = (message) => {
      throw Error("Row " + (index + 2) + " — " + message);
    };
    const symbol = row.symbol?.toUpperCase();
    const instrument = keys.get(symbol);
    if (!/^NSE_EQ\|[A-Z0-9]{12}$/.test(instrument)) fail("Unknown NSE symbol.");
    const basis = row.basis?.toLowerCase();
    if (!["consolidated", "standalone"].includes(basis))
      fail("Choose consolidated or standalone.");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(row.period))
      fail("Use YYYY-MM for the fiscal year end.");
    const key = instrument + ":" + basis;
    const years = (updates[key] ??= {});
    if (years[row.period]) fail("Duplicate company, basis and period.");
    const values = {};
    for (const field of annualHeaders.slice(3)) {
      const raw = row[field];
      if (!raw) continue;
      const amount = Number(raw);
      if (
        !/^\d+(?:\.\d+)?$/.test(raw) ||
        !Number.isFinite(amount) ||
        (field === "cogs" && amount <= 0)
      )
        fail("Invalid " + field + " amount in ₹ crore.");
      values[field] = amount;
    }
    if (!Object.keys(values).length) fail("Enter at least one amount.");
    years[row.period] = values;
  }
  return {
    updates,
    count: rows.length,
    symbols: new Set(rows.map((r) => r.symbol.toUpperCase())).size,
  };
}

export function mergeAnnualFigures(previous = {}, updates) {
  const next = { ...previous };
  for (const [key, years] of Object.entries(updates)) {
    const group = (next[key] = { ...previous[key] });
    for (const [period, values] of Object.entries(years)) {
      group[period] = { ...group[period], ...values };
    }
  }
  return next;
}

export function validateFundamentals(records) {
  if (!Array.isArray(records) || !records.length || records.length > 15000)
    throw Error("Import 1–15,000 records.");
  const seen = new Set();
  return records.map((r, i) => {
    const fail = (m) => {
      throw Error(`Row ${i + 1}: ${m}`);
    };
    if (!r || typeof r !== "object") fail("expected an object.");
    const symbol = String(r.symbol || "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z0-9&_.-]{1,40}$/.test(symbol)) fail("invalid NSE symbol.");
    if (seen.has(symbol)) fail(`duplicate symbol ${symbol}.`);
    seen.add(symbol);
    const source = String(r.source || "").trim(),
      asOf = String(r.asOf || "").trim();
    if (!source || source.length > 300)
      fail("source is required (maximum 300 characters).");
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(asOf) ||
      !Number.isFinite(Date.parse(asOf)) ||
      new Date(asOf).toISOString().slice(0, 10) !== asOf
    )
      fail("asOf must be a valid YYYY-MM-DD date.");
    if (asOf > new Date().toISOString().slice(0, 10))
      fail("asOf cannot be in the future.");
    const out = {
      symbol,
      source,
      asOf,
      sector: String(r.sector || "Unclassified").slice(0, 100),
      basis: r.basis || "unspecified",
    };
    if (!["consolidated", "standalone", "unspecified"].includes(out.basis))
      fail("basis must be consolidated, standalone or unspecified.");
    if (r.instrumentType) {
      if (!["EQ", "ETF", "FUND", "INDEX", "UNKNOWN"].includes(r.instrumentType))
        fail("instrumentType must be EQ, ETF, FUND, INDEX or UNKNOWN.");
      out.instrumentType = r.instrumentType;
    }
    for (const k of FUND_FIELDS) {
      if (r[k] == null || (typeof r[k] === "string" && !r[k].trim())) {
        out[k] = null;
        continue;
      }
      const n = Number(r[k]);
      if (typeof r[k] === "boolean" || !Number.isFinite(n))
        fail(`${k} must be a plain number (no commas, units or %).`);
      out[k] = n;
      const expectedUnit = FIELDS[k][1] || "ratio";
      if (r[k + "Unit"] && r[k + "Unit"] !== expectedUnit)
        fail(`${k} unit must be ${expectedUnit}. Convert before importing.`);
      out[k + "Source"] = String(r[k + "Source"] || source).slice(0, 300);
      out[k + "AsOf"] = String(r[k + "AsOf"] || asOf).slice(0, 100);
      out[k + "Basis"] = String(r[k + "Basis"] || out.basis).slice(0, 100);
      out[k + "Unit"] = expectedUnit;
      if (r[k + "Inputs"] != null) {
        if (
          typeof r[k + "Inputs"] !== "object" ||
          JSON.stringify(r[k + "Inputs"]).length > 100000
        )
          fail(`${k} calculation inputs must be a bounded object.`);
        out[k + "Inputs"] = r[k + "Inputs"];
      }
      if (r[k + "RetrievedAt"])
        out[k + "RetrievedAt"] = String(r[k + "RetrievedAt"]).slice(0, 100);
      if (r[k + "Url"]) {
        if (!/^https?:\/\//i.test(r[k + "Url"]))
          fail(`${k} source URL must use http or https.`);
        out[k + "Url"] = String(r[k + "Url"]).slice(0, 2000);
      }
    }
    if (r.financials != null) {
      if (!Array.isArray(r.financials) || r.financials.length > 80)
        fail("financials must have at most 80 periods.");
      const periods = new Set();
      out.financials = r.financials.map((f) => {
        if (!f || !/^\d{4}(-Q[1-4])?$/.test(String(f.period)))
          fail("financial period must be YYYY or YYYY-Q1…Q4.");
        if (periods.has(f.period)) fail("duplicate financial period.");
        periods.add(f.period);
        const item = { period: f.period };
        for (const k of [
          "sales",
          "operatingProfit",
          "netProfit",
          "assets",
          "liabilities",
          "equity",
          "operatingCashFlow",
          "investingCashFlow",
          "financingCashFlow",
        ]) {
          if (f[k] == null || f[k] === "") item[k] = null;
          else if (!Number.isFinite(Number(f[k])))
            fail(`invalid financial ${k}.`);
          else item[k] = Number(f[k]);
        }
        return item;
      });
    }
    return out;
  });
}

export function stageImportPreview(
  rawText,
  fileName = "import.csv",
  catalog = [],
) {
  const isCSV = fileName.toLowerCase().endsWith(".csv");
  const rawParsed = isCSV ? parseCSV(rawText) : JSON.parse(rawText);
  if (!Array.isArray(rawParsed) || !rawParsed.length) {
    throw Error("No records found in uploaded file.");
  }

  const mappedNotes = [];
  const normalizedRecords = rawParsed.map((row) => {
    if (!row || typeof row !== "object") return row;
    const next = { ...row };
    for (const [k, v] of Object.entries(row)) {
      const cleanKey = k.trim().toLowerCase().replace(/\s+/g, "_");
      const target = HEADER_ALIASES[cleanKey];
      if (target && next[target] === undefined) {
        next[target] = v;
        const msg = `Mapped column "${k}" → "${target}"`;
        if (!mappedNotes.includes(msg)) mappedNotes.push(msg);
      }
    }
    return next;
  });

  const validated = validateFundamentals(normalizedRecords);
  const catalogSet = new Set(catalog.map((c) => c.symbol));
  const matched = validated.filter((r) => catalogSet.has(r.symbol)).length;
  const unmatched = validated.length - matched;
  const detectedFields = FUND_FIELDS.filter((f) =>
    validated.some((r) => r[f] != null),
  );

  return {
    fileName,
    totalRecords: validated.length,
    matchedCount: matched,
    unmatchedCount: unmatched,
    detectedFields,
    mappedNotes,
    previewRows: validated.slice(0, 5),
    records: validated,
  };
}
