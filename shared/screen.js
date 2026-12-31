export const FIELDS = {
  price: ["Current price", "₹"],
  change: ["Day change", "%"],
  volume: ["Volume", "shares"],
  high52: ["52-week high", "₹"],
  low52: ["52-week low", "₹"],
  marketCap: ["Market capitalization", "₹ Cr"],
  pe: ["Price to earnings", ""],
  pb: ["Price to book", ""],
  roe: ["Return on equity", "%"],
  roce: ["Return on capital employed", "%"],
  debtEquity: ["Debt to equity", ""],
  dividendYield: ["Dividend yield", "%"],
  salesGrowth: ["Sales growth", "%"],
  profitGrowth: ["Profit growth", "%"],
  opm: ["Operating margin", "%"],
  eps: ["Earnings per share", "₹"],
  promoterHolding: ["Promoter holding", "%"],
};

const aliases = new Map(
  Object.entries(FIELDS).flatMap(([key, [label]]) => [
    [key.toLowerCase(), key],
    [label.toLowerCase(), key],
  ]),
);
for (const [a, k] of Object.entries({
  "market cap": "marketCap",
  "p/e": "pe",
  "p/b": "pb",
  "debt to equity": "debtEquity",
  "dividend yield": "dividendYield",
  roce: "roce",
  roe: "roe",
  "52 week high": "high52",
  "52 week low": "low52",
  "current price": "price",
}))
  aliases.set(a, k);

const names = [...aliases.keys()].sort((a, b) => b.length - a.length);

export function compileQuery(query = "") {
  if (query.length > 4000)
    throw Error("Query is too long (maximum 4,000 characters).");
  if (!query.trim()) return Object.assign(() => true, { fields: [] });
  const tokens = [];
  let s = query.trim();
  while (s) {
    s = s.trimStart();
    if (!s) break;
    let m = s.match(/^(AND|OR)\b/i);
    if (m) {
      tokens.push({ type: m[0].toUpperCase() });
      s = s.slice(m[0].length);
      continue;
    }
    const name = names.find(
      (n) => s.toLowerCase().startsWith(n) && !/[\w]/.test(s[n.length] || ""),
    );
    if (name) {
      tokens.push({ type: "value", field: aliases.get(name) });
      s = s.slice(name.length);
      continue;
    }
    m = s.match(/^(?:\d+(?:\.\d*)?|\.\d+)%?/);
    if (m) {
      tokens.push({ type: "value", value: Number(m[0].replace("%", "")) });
      s = s.slice(m[0].length);
      continue;
    }
    m = s.match(/^(>=|<=|!=|==|>|<|=|\+|-|\*|\/|\(|\))/);
    if (m) {
      tokens.push({ type: m[0] });
      s = s.slice(m[0].length);
      continue;
    }
    throw Error(
      `Unknown field or token near “${s.slice(0, 30)}”. Use fields from the reference below.`,
    );
  }
  let i = 0;
  const is = (t) => tokens[i]?.type === t;
  const take = (t) => {
    if (!is(t)) throw Error(`Expected ${t} at token ${i + 1}.`);
    i++;
  };
  function primary() {
    if (is("(")) {
      i++;
      const x = or();
      take(")");
      return x;
    }
    if (is("-")) {
      i++;
      const x = primary();
      return (r) => {
        const v = x(r);
        return v == null ? null : -v;
      };
    }
    if (!is("value"))
      throw Error(`Expected a field or number at token ${i + 1}.`);
    const t = tokens[i++];
    return (r) =>
      t.field
        ? metricState(r, t.field) === "valid"
          ? r[t.field]
          : null
        : t.value;
  }
  function math(next, ops) {
    let left = next();
    while (ops.includes(tokens[i]?.type)) {
      const op = tokens[i++].type,
        right = next(),
        a = left;
      left = (r) => {
        const x = a(r),
          y = right(r);
        if (
          x == null ||
          y == null ||
          typeof x !== "number" ||
          typeof y !== "number"
        )
          return null;
        const z =
          op === "+"
            ? x + y
            : op === "-"
              ? x - y
              : op === "*"
                ? x * y
                : y === 0
                  ? null
                  : x / y;
        return Number.isFinite(z) ? z : null;
      };
    }
    return left;
  }
  const product = () => math(primary, ["*", "/"]);
  const sum = () => math(product, ["+", "-"]);
  function compare() {
    let a = sum();
    if ([">", "<", ">=", "<=", "=", "==", "!="].includes(tokens[i]?.type)) {
      const op = tokens[i++].type,
        b = sum(),
        left = a;
      a = (r) => {
        const x = left(r),
          y = b(r);
        if (x == null || y == null) return false;
        return op === ">"
          ? x > y
          : op === "<"
            ? x < y
            : op === ">="
              ? x >= y
              : op === "<="
                ? x <= y
                : op === "!="
                  ? x !== y
                  : x === y;
      };
    }
    return a;
  }
  function and() {
    let a = compare();
    while (is("AND")) {
      i++;
      const b = compare(),
        left = a;
      a = (r) => Boolean(left(r) && b(r));
    }
    return a;
  }
  function or() {
    let a = and();
    while (is("OR")) {
      i++;
      const b = and(),
        left = a;
      a = (r) => Boolean(left(r) || b(r));
    }
    return a;
  }
  const fn = or();
  if (i !== tokens.length)
    throw Error(`Unexpected ${tokens[i].type} at token ${i + 1}.`);
  return Object.assign((r) => Boolean(fn(r)), {
    fields: [...new Set(tokens.filter((t) => t.field).map((t) => t.field))],
  });
}

export function metricState(row, key) {
  const explicit = row[key + "State"];
  if (explicit && explicit !== "valid") return explicit;
  const type = String(
    row.instrumentType || row.instrument_type || "",
  ).toUpperCase();
  const fundamental = ![
    "price",
    "change",
    "volume",
    "high52",
    "low52",
  ].includes(key);
  if (fundamental && /ETF|FUND|INDEX/.test(type)) return "not-applicable";
  if (
    ["roce", "debtEquity", "opm"].includes(key) &&
    /bank|financial/i.test(`${row.sector || ""} ${row.name || ""}`)
  )
    return "not-applicable";
  if (row[key] == null) return "unavailable";
  if (typeof row[key] !== "number" || !Number.isFinite(row[key]))
    return "invalid";
  if (key === "eps" && Math.abs(row[key]) > 10000) return "review-required";
  if (key === "debtEquity" && row[key] < 0) return "unsuitable";
  if (
    ["roe", "roce"].includes(key) &&
    (Math.abs(row[key]) > 200 || row.equity <= 0)
  )
    return "unsuitable";
  return "valid";
}

// Eligibility requires every referenced input, including both sides of OR.
export function evaluateScreen(rows, query = "", extraFields = []) {
  const predicate = compileQuery(query);
  const fields = [...new Set([...predicate.fields, ...extraFields])];
  const missing = Object.fromEntries(fields.map((key) => [key, 0]));
  const matched = [],
    failed = [],
    notEvaluated = [];
  for (const row of rows) {
    const absent = fields.filter((key) => metricState(row, key) !== "valid");
    absent.forEach((key) => missing[key]++);
    if (absent.length) notEvaluated.push(row);
    else (predicate(row) ? matched : failed).push(row);
  }
  return {
    fields,
    missing,
    matched,
    failed,
    notEvaluated,
    evaluated: matched.length + failed.length,
  };
}

export function sma(values, period) {
  let sum = 0;
  return values.map((v, i) => {
    sum += v;
    if (i >= period) sum -= values[i - period];
    return i < period - 1 ? null : sum / period;
  });
}

export function rsi(values, p = 14) {
  if (values.length <= p) return null;
  let gain = 0,
    loss = 0;
  for (let i = 1; i <= p; i++) {
    const d = values[i] - values[i - 1];
    gain += Math.max(d, 0);
    loss += Math.max(-d, 0);
  }
  gain /= p;
  loss /= p;
  for (let i = p + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (p - 1) + Math.max(d, 0)) / p;
    loss = (loss * (p - 1) + Math.max(-d, 0)) / p;
  }
  return !gain && !loss ? 50 : !loss ? 100 : 100 - 100 / (1 + gain / loss);
}

export const PRESETS = [
  {
    name: "All companies",
    description: "Explore your entire loaded universe.",
    query: "",
    category: "Core",
    badge: "Universe",
  },
  {
    name: "Quality at a fair price",
    description: "High capital returns (ROCE & ROE > 15%) with P/E below 25.",
    query: "ROCE > 15 AND ROE > 15 AND PE > 0 AND PE < 25",
    category: "Quality",
    badge: "GARP",
  },
  {
    name: "Low debt, growing profits",
    description:
      "Sales & profit expansion backed by a conservative balance sheet.",
    query: "Debt to equity < 0.5 AND Sales growth > 10 AND Profit growth > 15",
    category: "Growth",
    badge: "Compounder",
  },
  {
    name: "Dividend payers",
    description: "Profitable companies returning > 2% annual cash yield.",
    query: "Dividend yield > 2 AND PE > 0",
    category: "Income",
    badge: "Yield",
  },
  {
    name: "Near yearly highs",
    description: "Strong momentum within 5% of the trailing 52-week high.",
    query: "Current price >= high52 * 0.95 AND high52 > 0",
    category: "Momentum",
    badge: "Breakout",
  },
  {
    name: "Positive session",
    description: "Positive intraday price gain supported by active volume.",
    query: "change > 0 AND volume > 100000",
    category: "Momentum",
    badge: "Active",
  },
  {
    name: "Undervalued growth",
    description: "Profit growth > 15% trading at a modest P/E under 20.",
    query: "Profit growth > 15 AND PE > 0 AND PE < 20",
    category: "Valuation",
    badge: "Value Growth",
  },
  {
    name: "Debt-free compounders",
    description: "Zero or minimal debt (D/E < 0.1) with ROE > 18%.",
    query: "Debt to equity < 0.1 AND ROE > 18",
    category: "Quality",
    badge: "Fortress",
  },
  {
    name: "High operating margin",
    description: "Pricing-power leaders retaining > 20% operating margin.",
    query: "Operating margin > 20 AND ROCE > 15",
    category: "Profitability",
    badge: "Margin Leader",
  },
  {
    name: "Deep value book discount",
    description: "Profitable businesses trading below 1.5 book value.",
    query: "PB > 0 AND PB < 1.5 AND ROE > 10",
    category: "Valuation",
    badge: "Deep Value",
  },
  {
    name: "High promoter conviction",
    description: "Promoter ownership > 55% with strong capital efficiency.",
    query: "Promoter holding > 55 AND ROCE > 15",
    category: "Quality",
    badge: "Aligned",
  },
  {
    name: "52-week value rebound",
    description: "Trading within 10% of 52-week low with positive earnings.",
    query: "low52 > 0 AND Current price <= low52 * 1.10 AND PE > 0",
    category: "Valuation",
    badge: "Rebound",
  },
];

export const BUCKET_FILTERS = [
  {
    id: "valuation_pe",
    category: "Valuation",
    label: "Price to Earnings (P/E)",
    options: [
      { label: "Any", query: "" },
      { label: "Low (<15)", query: "PE > 0 AND PE < 15" },
      { label: "Moderate (15–25)", query: "PE >= 15 AND PE <= 25" },
      { label: "Growth (<40)", query: "PE > 0 AND PE <= 40" },
    ],
  },
  {
    id: "profitability_roe",
    category: "Profitability",
    label: "Return on Equity (ROE)",
    options: [
      { label: "Any", query: "" },
      { label: "Solid (>12%)", query: "ROE > 12" },
      { label: "Strong (>15%)", query: "ROE > 15" },
      { label: "Exceptional (>22%)", query: "ROE > 22" },
    ],
  },
  {
    id: "profitability_roce",
    category: "Profitability",
    label: "Capital Efficiency (ROCE)",
    options: [
      { label: "Any", query: "" },
      { label: "Solid (>12%)", query: "ROCE > 12" },
      { label: "High (>16%)", query: "ROCE > 16" },
      { label: "Elite (>24%)", query: "ROCE > 24" },
    ],
  },
  {
    id: "leverage_de",
    category: "Leverage",
    label: "Debt to Equity (D/E)",
    options: [
      { label: "Any", query: "" },
      { label: "Near Debt-Free (<0.1)", query: "Debt to equity < 0.1" },
      { label: "Conservative (<0.5)", query: "Debt to equity < 0.5" },
      { label: "Moderate (<1.0)", query: "Debt to equity < 1" },
    ],
  },
  {
    id: "efficiency_growth",
    category: "Efficiency & Growth",
    label: "Sales & Profit Growth",
    options: [
      { label: "Any", query: "" },
      { label: "Sales >10% YoY", query: "Sales growth > 10" },
      { label: "Profit >15% YoY", query: "Profit growth > 15" },
      { label: "High Margin (OPM >18%)", query: "Operating margin > 18" },
    ],
  },
  {
    id: "liquidity_momentum",
    category: "Liquidity & Trend",
    label: "Session & 52W Position",
    options: [
      { label: "Any", query: "" },
      { label: "Positive Today", query: "change > 0" },
      {
        label: "Near 52W High (≥95%)",
        query: "high52 > 0 AND price >= high52 * 0.95",
      },
      { label: "High Volume (>1L)", query: "volume > 100000" },
    ],
  },
];

const signalNames = {
  price: "Price",
  change: "Day",
  volume: "Vol",
  high52: "52W high",
  low52: "52W low",
  marketCap: "Cap",
  pe: "P/E",
  pb: "P/B",
  roe: "ROE",
  roce: "ROCE",
  debtEquity: "D/E",
  dividendYield: "Yield",
  salesGrowth: "Sales",
  profitGrowth: "Profit",
  opm: "Margin",
  eps: "EPS",
  promoterHolding: "Promoters",
};

function signalMetric(stock, key) {
  const value = stock[key];
  const unit = FIELDS[key][1];
  const number = value.toLocaleString("en-IN", {
    minimumFractionDigits: ["volume", "marketCap"].includes(key) ? 0 : 1,
    maximumFractionDigits: ["volume", "marketCap"].includes(key)
      ? 0
      : ["debtEquity", "price", "change"].includes(key)
        ? 2
        : 1,
  });
  const sign =
    value > 0 && ["change", "salesGrowth", "profitGrowth"].includes(key)
      ? "+"
      : "";
  return (
    signalNames[key] +
    " " +
    sign +
    (unit.startsWith("₹") ? "₹" : "") +
    number +
    (unit === "%" ? "%" : key === "marketCap" ? " Cr" : "")
  );
}

// The first match is the table badge. Keep the other matches and their
// inputs so a user can see why each rule fired without another API call.
export function computeSignalValue(row = {}, activeQuery = "", queryFields) {
  const stock = {};
  for (const key of Object.keys(FIELDS)) {
    if (metricState(row, key) === "valid") stock[key] = row[key];
  }
  const matches = [];
  const add = (text, tone, rule, fields) => {
    if (matches[0]?.text === text) return;
    matches.push({ text, tone, rule, fields });
  };
  const summary = (fields) =>
    fields
      .slice(0, 2)
      .map((k) => signalMetric(stock, k))
      .join(" · ");
  if (activeQuery) {
    const fields = (queryFields ?? compileQuery(activeQuery).fields).filter(
      (k) => stock[k] != null,
    );
    if (fields.length) {
      const decline = fields.some(
        (k) =>
          ["change", "salesGrowth", "profitGrowth", "roe"].includes(k) &&
          stock[k] < 0,
      );
      add(summary(fields), decline ? "warning" : "strong", activeQuery, fields);
    }
  }

  const {
    pe,
    roe,
    roce,
    debtEquity,
    price,
    high52,
    low52,
    change,
    profitGrowth,
    salesGrowth,
    opm,
    dividendYield,
  } = stock;
  if (roce >= 18 && pe > 0 && pe <= 25)
    add(
      "Quality GARP · " + signalMetric(stock, "roce"),
      "strong",
      "ROCE is at least 18% and P/E is above 0 and at most 25.",
      ["roce", "pe"],
    );
  if (roe >= 18)
    add(
      "High ROE (" + roe.toFixed(1) + "%)",
      "strong",
      "Return on equity is at least 18%.",
      ["roe"],
    );
  if (debtEquity === 0)
    add(
      "D/E reported as 0",
      "strong",
      "The reported debt-to-equity ratio is zero at the available precision.",
      ["debtEquity"],
    );
  const validRange = !(low52 > 0 && high52 > 0 && low52 >= high52);
  if (validRange && high52 > 0 && price >= high52 * 0.95 && price <= high52)
    add(
      "Near 52W High (" + Math.round((price / high52) * 100) + "%)",
      "strong",
      "The price is within 5% of its 52-week high.",
      ["price", "high52"],
    );
  if (Math.abs(change) >= 1.5)
    add(
      (change > 0 ? "Session Gainer (+" : "Session Pullback (") +
        change.toFixed(2) +
        "%)",
      change > 0 ? "strong" : "warning",
      "The price moved at least 1.5% from the previous close.",
      ["change"],
    );

  // Use the screener's growth, margin, dividend and valuation thresholds.
  // Mirror growth thresholds for declines so negative changes remain visible.
  for (const [key, value, limit] of [
    ["profitGrowth", profitGrowth, 15],
    ["salesGrowth", salesGrowth, 10],
  ]) {
    if (Math.abs(value) > limit)
      add(
        signalMetric(stock, key),
        value > 0 ? "strong" : "warning",
        (key === "profitGrowth" ? "Profit" : "Sales") +
          (value > 0 ? " rose" : " fell") +
          " by more than " +
          limit +
          "%.",
        [key],
      );
  }
  if (roe < 0)
    add(
      signalMetric(stock, "roe"),
      "warning",
      "Return on equity is negative.",
      ["roe"],
    );
  if (opm > 20)
    add(signalMetric(stock, "opm"), "strong", "Operating margin exceeds 20%.", [
      "opm",
    ]);
  if (dividendYield > 2 && pe > 0)
    add(
      signalMetric(stock, "dividendYield"),
      "neutral",
      "Dividend yield exceeds 2% and P/E is positive.",
      ["dividendYield", "pe"],
    );
  if (pe > 0 && pe < 15)
    add(
      "P/E below 15 · " + pe.toFixed(2) + "×",
      "neutral",
      "P/E falls in the screener’s positive, below-15 range.",
      ["pe"],
    );
  if (debtEquity > 0 && debtEquity < 0.5)
    add(
      "Low debt · " + signalMetric(stock, "debtEquity"),
      "neutral",
      "Reported debt to equity is above zero and below 0.5.",
      ["debtEquity"],
    );
  if (validRange && low52 > 0 && price >= low52 && price <= low52 * 1.1)
    add(
      "Near 52W low · +" + ((price / low52 - 1) * 100).toFixed(1) + "%",
      "neutral",
      "The price is within 10% of its 52-week low.",
      ["price", "low52"],
    );

  if (!matches.length) {
    const fields = ["pe", "roe", "change", "price"]
      .filter((k) => stock[k] != null && (k !== "pe" || pe > 0))
      .slice(0, 2);
    if (fields.length)
      add(
        summary(fields),
        "neutral",
        "No signal threshold matched the available data. These are the latest available figures.",
        fields,
      );
    else
      add(
        "Data unavailable",
        "muted",
        "No usable quote or matching company metrics are available yet.",
        [],
      );
  }
  return { ...matches[0], matches };
}

export const numeric = (v) =>
  v == null ||
  typeof v === "boolean" ||
  (typeof v === "string" && !v.trim()) ||
  !Number.isFinite(Number(v))
    ? null
    : Number(v);

export function normalizeQuote(stock, q) {
  const price = numeric(q.last_price),
    prev = numeric(q.prev_close_price);
  const quoteRetrievedAt = new Date().toISOString();
  const rawTime = q.timestamp ?? q.last_trade_time;
  const parsedTime = /^\d{10,13}$/.test(String(rawTime))
    ? new Date(Number(rawTime) * (String(rawTime).length === 10 ? 1000 : 1))
    : new Date(rawTime);
  const quoteTime =
    rawTime != null && Number.isFinite(parsedTime.getTime())
      ? parsedTime.toISOString()
      : null;
  const provenance = Object.fromEntries(
    ["price", "change", "volume", "high52", "low52"].flatMap((key) => [
      [key + "Source", "Upstox Quotes"],
      [key + "Url", "https://upstox.com/"],
      [key + "AsOf", quoteTime || "Market observation time unavailable"],
      [key + "RetrievedAt", quoteRetrievedAt],
      [key + "Basis", "Market quote snapshot"],
      [key + "Unit", FIELDS[key][1]],
    ]),
  );
  return {
    ...stock,
    ...provenance,
    price,
    change: price != null && prev > 0 ? ((price - prev) / prev) * 100 : null,
    volume: numeric(q.volume ?? q.ohlc?.volume),
    high52: numeric(q.year_high),
    low52: numeric(q.year_low),
    open: numeric(q.ohlc?.open),
    high: numeric(q.ohlc?.high),
    low: numeric(q.ohlc?.low),
    previousClose: prev,
    quoteTime,
    quoteRetrievedAt,
  };
}

export function csvExport(rows, columns) {
  // Keep the value and its attribution together in downloaded research.
  const suffixes = [
    "Source",
    "Url",
    "AsOf",
    "Basis",
    "RetrievedAt",
    "Unit",
    "State",
    "Inputs",
  ];
  columns = [
    ...new Set(
      columns.flatMap((key) =>
        Object.hasOwn(FIELDS, key)
          ? [key, ...suffixes.map((s) => key + s)]
          : [key],
      ),
    ),
  ];
  const cell = (v) =>
    '"' +
    String(v ?? "")
      .replace(/^[=+@\-\t\r]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  return [
    columns.map((c) => cell(FIELDS[c]?.[0] || c)).join(","),
    ...rows.map((r) =>
      columns
        .map((c) => {
          const suffix = suffixes.find(
            (s) =>
              c.endsWith(s) && Object.hasOwn(FIELDS, c.slice(0, -s.length)),
          );
          const key = suffix ? c.slice(0, -suffix.length) : c;
          let value = r[c];
          if (suffix === "Source") value ??= r.source || "Source not recorded";
          if (suffix === "AsOf") value ??= r.asOf || "Unknown";
          if (suffix === "Basis") value ??= r.basis || "Unknown";
          if (suffix === "RetrievedAt")
            value ??= ["price", "change", "volume", "high52", "low52"].includes(
              key,
            )
              ? r.quoteRetrievedAt
              : r.ratioRetrievedAt;
          if (suffix === "Unit") value ??= FIELDS[key][1] || "ratio";
          if (suffix === "State") value = metricState(r, key);
          return cell(
            typeof value === "object" && value !== null
              ? JSON.stringify(value)
              : value,
          );
        })
        .join(","),
    ),
  ].join("\r\n");
}
