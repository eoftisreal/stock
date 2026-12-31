import test from "node:test";
import assert from "node:assert/strict";
import { dividends, ownership } from "../server/rest-fundamentals.js";
import {
  compileQuery,
  evaluateScreen,
  metricState,
  sma,
  rsi,
  normalizeQuote,
  csvExport,
  PRESETS,
  BUCKET_FILTERS,
  computeSignalValue,
} from "../shared/screen.js";
import {
  parseCSV,
  validateFundamentals,
  stageImportPreview,
} from "../shared/import.js";
import {
  normalizeRatios,
  explainFundamental,
  computeExecutiveVerdict,
  computeHistoricalRatios,
  generateProsAndCons,
  deriveRatiosFromStatements,
  mergeStockData,
  statementRows,
} from "../shared/fundamentals.js";

test("query precedence, field aliases, arithmetic and percentage syntax", () => {
  assert.equal(
    compileQuery("ROCE > 15 AND (PE < 25 OR ROE > 40)")({
      roce: 20,
      pe: 30,
      roe: 45,
    }),
    true,
  );
  assert.equal(
    compileQuery("ROCE > 15 AND (PE < 25 OR ROE > 40)")({
      roce: 12,
      pe: 20,
      roe: 45,
    }),
    false,
  );
  assert.equal(
    compileQuery("Current price > high52 * 0.95 AND Return on equity > 15%")({
      price: 98,
      high52: 100,
      roe: 16,
    }),
    true,
  );
  assert.equal(
    compileQuery("PE = 20 OR PE = 30 AND ROE > 10")({ pe: 20, roe: 0 }),
    true,
  );
  assert.equal(compileQuery("(price + 20) / 2 >= 60")({ price: 100 }), true);
});

test("missing ratios never pass comparisons or division, including inequality", () => {
  for (const q of ["PE < 20", "PE != 20", "PE * 0 = 0", "price / 0 > 0"])
    assert.equal(compileQuery(q)({ price: 100 }), false);
  assert.equal(compileQuery("PE < 20 OR price > 50")({ price: 100 }), true);
  assert.equal(compileQuery("")({}), true);
});

test("unsafe code, invalid fields, incomplete comparisons and excess length rejected", () => {
  for (const q of [
    "alert(1)",
    "price.constructor > 0",
    "PE >",
    "PE > 10 AND",
    "(PE > 10",
    "PE > 0; fetch(1)",
    "x".repeat(4001),
  ])
    assert.throws(() => compileQuery(q));
});

test("technical indicators include flat RSI neutrality", () => {
  assert.deepEqual(sma([1, 2, 3, 4], 3), [null, null, 2, 3]);
  assert.equal(rsi(Array(16).fill(10)), 50);
  assert.equal(rsi(Array.from({ length: 20 }, (_, i) => i)), 100);
  assert.equal(rsi([1, 2]), null);
});

test("V3 previous close is distinct from current-session OHLC close", () => {
  const q = normalizeQuote(
    { symbol: "X" },
    { last_price: 110, prev_close_price: 100, ohlc: { close: 110 }, volume: 0 },
  );
  assert.equal(q.change, 10);
  assert.equal(q.volume, 0);
  assert.equal(
    normalizeQuote({}, { last_price: 110, ohlc: { close: 100 } }).change,
    null,
  );
  assert.equal(normalizeQuote({}, { last_price: null }).price, null);
});

test("fundamentals preserve percent units and unavailable ratios", () => {
  assert.deepEqual(
    normalizeRatios([
      { name: "P/E", company_value: "20.15" },
      { name: "ROE", company_value: "18.4%" },
      { name: "P/B", company_value: "-" },
    ]),
    { pe: 20.15, roe: 18.4, pb: null },
  );
  assert.throws(() => normalizeRatios({}));
});

test("dated issued shares update capitalization from prices and preserve imported values", () => {
  const row = {
    issuedShares: 20000000,
    sharesAsOf: "2026-12-30",
    marketCap: 240,
    marketCapSource: "NSE close × issued shares",
  };
  assert.equal(mergeStockData(row, { price: 140 }).marketCap, 280);
  assert.equal(mergeStockData(row, { price: null }).marketCap, 240);
  assert.equal(
    mergeStockData(row, {
      price: 140,
      marketCap: 290,
      marketCapSource: "Import",
    }).marketCap,
    290,
  );
});
test("REST dividends use past ex-dates once and avoid unadjusted split periods", () => {
  const today = "2026-12-31T08:00:00Z";
  const event = { name: "Dividend", expiry_date: "14 Aug 2026", amount: 5 };
  const records = [
    event,
    event,
    { ...event, expiry_date: "01 Jan 2027" },
    { ...event, expiry_date: "31 Dec 2025" },
  ];
  const row = dividends(records, today);
  assert.equal(row.trailingDividend, 5);
  assert.equal(mergeStockData(row, { price: 200 }).dividendYield, 2.5);
  assert.equal(mergeStockData(row, { price: 100 }).dividendYield, 5);
  assert.equal(
    dividends(
      [...records, { name: "Split", expiry_date: "30 Sep 2026" }],
      today,
    ).trailingDividend,
    undefined,
  );
  assert.deepEqual(dividends([], today), {});
});
test("REST ownership requires promoters for the most recent reported quarter", () => {
  const rows = [
    {
      category: "promoters",
      history: [
        { period: "Jun 2026", value: 51 },
        { period: "Sep 2026", value: 0 },
      ],
    },
  ];
  const result = ownership(rows, "now");
  assert.equal(result.promoterHolding, 0);
  assert.equal(result.promoterHoldingAsOf, "Sep 2026");
  assert.deepEqual(
    ownership(
      [
        ...rows,
        { category: "public", history: [{ period: "Dec 2026", value: 60 }] },
      ],
      "now",
    ),
    {},
  );
});
test("partial quote and ratio updates retain last available fields and accept explicit zero", () => {
  const previous = {
    price: 100,
    marketCap: 4000,
    pe: 20,
    peSource: "Imported data",
    peAsOf: "Mar 2026",
    dividendYield: 2,
  };
  const next = mergeStockData(previous, {
    price: null,
    marketCap: undefined,
    pe: NaN,
    dividendYield: 0,
  });
  assert.equal(next.price, 100);
  assert.equal(next.marketCap, 4000);
  assert.equal(next.pe, 20);
  assert.equal(next.peSource, "Imported data");
  assert.equal(next.dividendYield, 0);
  const replaced = mergeStockData(previous, { pe: 21 });
  assert.equal(replaced.pe, 21);
  assert.equal(replaced.peSource, undefined);
  assert.equal(replaced.peAsOf, undefined);
  const imported = mergeStockData(
    { marketCap: 8000 },
    { marketCap: null },
    { marketCap: null },
  );
  assert.equal(imported.marketCap, 8000);
});

test("financial statements parse grouped numeric values and leave missing values blank", () => {
  const [row] = statementRows(
    {
      full_statement: [
        {
          particular: "Revenue",
          history: [
            { period: "Mar 2026", value: "1,234.50" },
            { period: "Mar 2025", value: "—" },
            { period: "Mar 2024", value: 0 },
          ],
        },
      ],
    },
    "full_statement",
  );
  assert.deepEqual(
    row.history.map((h) => h.value),
    [1234.5, null, 0],
  );
});

test("CSV accepts quoted commas and rejects broken rows", () => {
  assert.deepEqual(parseCSV('symbol,source\r\nABC,"A, B"\r\n'), [
    { symbol: "ABC", source: "A, B" },
  ]);
  assert.equal(parseCSV('a,b\n"line\nline","say ""hi"""')[0].b, 'say "hi"');
  assert.throws(() => parseCSV("a,b\n1"));
  assert.throws(() => parseCSV("a,a\n1,2"));
  assert.throws(() => parseCSV('a,b\n"oops,2'));
});

test("imports require provenance, preserve blanks, and reject duplicate symbols", () => {
  const base = {
    symbol: "INFY",
    asOf: "2025-03-31",
    source: "Test fixture",
    pe: "20",
    roe: "",
    basis: "consolidated",
  };
  const [r] = validateFundamentals([base]);
  assert.equal(r.pe, 20);
  assert.equal(r.roe, null);
  for (const bad of [
    { ...base, asOf: "2025-02-30" },
    { ...base, source: "" },
    { ...base, pe: "1,234" },
    { ...base, basis: "unknown" },
  ])
    assert.throws(() => validateFundamentals([bad]));
  assert.throws(() => validateFundamentals([base, base]));
});

test("CSV export neutralizes spreadsheet formulas and escapes quotes", () => {
  const out = csvExport(
    [{ name: '=HYPERLINK("x")', price: 100 }],
    ["name", "price"],
  );
  assert.ok(out.includes("'=HYPERLINK"));
  assert.ok(out.includes('""x""'));
});

test("v4 strategy presets and bucket filters compile cleanly and generate signal values", () => {
  for (const preset of PRESETS) {
    const fn = compileQuery(preset.query);
    assert.equal(typeof fn, "function");
  }
  for (const bucket of BUCKET_FILTERS) {
    for (const opt of bucket.options) {
      assert.equal(typeof compileQuery(opt.query), "function");
    }
  }
  const sig = computeSignalValue(
    { symbol: "TCS", roce: 28.4, roe: 32.1, pe: 24.0 },
    "ROCE > 15 AND PE < 25",
  );
  assert.ok(sig.text.includes("ROCE 28.4%"));
  assert.equal(sig.tone, "strong");
});

test("signals use growth and valuation before falling back to a neutral summary", () => {
  const row = {
    pe: 17.14,
    roe: 8.69,
    profitGrowth: 17.77,
    salesGrowth: 9.65,
    debtEquity: 0.43,
    price: 1231,
    low52: 1152.2,
  };
  const signal = computeSignalValue(row);
  assert.equal(signal.text, "Profit +17.8%");
  assert.deepEqual(
    signal.matches.map((m) => m.fields),
    [["profitGrowth"], ["debtEquity"], ["price", "low52"]],
  );
  assert.equal(
    computeSignalValue({ pe: 10.53, roe: 13.75 }).text,
    "P/E below 15 · 10.53×",
  );
  const finance = computeSignalValue({
    pe: 31.74,
    roe: 17.61,
    profitGrowth: 15.22,
    salesGrowth: 19.11,
  });
  assert.deepEqual(
    finance.matches.map((m) => m.text),
    ["Profit +15.2%", "Sales +19.1%"],
  );
  const neutral = computeSignalValue({
    pe: 15,
    roe: 13.75,
    profitGrowth: 15,
    salesGrowth: 10,
    opm: 20,
    dividendYield: 2,
    debtEquity: 0.5,
  });
  assert.equal(neutral.tone, "neutral");
  assert.equal(neutral.matches.length, 1);
  assert.equal(neutral.text, "P/E 15.0 · ROE 13.8%");
});

test("signal priorities preserve screening fields and avoid substring matches", () => {
  const row = { opm: 21, pe: 12, roe: 20, profitGrowth: -21, roce: 30 };
  assert.match(computeSignalValue(row).text, /Quality GARP/);
  const active = computeSignalValue(row, "Operating margin > 20");
  assert.equal(active.text, "Margin 21.0%");
  assert.deepEqual(active.fields, ["opm"]);
  const decline = computeSignalValue(row, "profitGrowth < 0");
  assert.equal(decline.text, "Profit -21.0%");
  assert.equal(decline.tone, "warning");
  assert.equal(
    decline.matches.filter((m) => m.text === decline.text).length,
    1,
  );
  assert.equal(computeSignalValue({ profitGrowth: -20 }).tone, "warning");
  assert.equal(computeSignalValue({ salesGrowth: -12 }).tone, "warning");
  assert.equal(computeSignalValue({ price: 95, high52: 100 }).tone, "strong");
  assert.equal(computeSignalValue({ change: -1.5 }).tone, "warning");
});

test("signal rules reject unavailable, invalid and inapplicable values", () => {
  const bad = {
    profitGrowth: 60,
    profitGrowthState: "unavailable",
    salesGrowth: Infinity,
    roe: -400,
    pe: NaN,
    price: 100,
    high52: 90,
    low52: 110,
  };
  assert.equal(computeSignalValue(bad).text, "Price ₹100.0");
  assert.equal(
    computeSignalValue({
      sector: "Banking",
      debtEquity: 0,
      opm: 27,
      roce: 32,
      pe: 18,
    }).text,
    "P/E 18.0",
  );
  assert.equal(
    computeSignalValue({
      instrumentType: "ETF",
      pe: 10,
      roe: 19,
      profitGrowth: 20,
      change: 1,
    }).text,
    "Day +1.0%",
  );
  assert.equal(computeSignalValue({}).tone, "muted");
  assert.equal(
    computeSignalValue({ dividendYield: 3, pe: 25 }).text,
    "Yield 3.0%",
  );
});

test("v4 explainFundamental and computeExecutiveVerdict generate plain-English narratives", () => {
  const peInfo = explainFundamental("pe", 20, 25);
  assert.equal(peInfo.status, "strong");
  assert.match(peInfo.narrative, /provider reports a P\/E multiple of 20/);
  assert.doesNotMatch(peInfo.narrative, /Investors pay/);
  assert.ok(peInfo.sectorComparison.includes("lower than sector benchmark"));

  const verdict = computeExecutiveVerdict(
    {
      symbol: "TCS",
      name: "Tata Consultancy Services",
      price: 3800,
      high52: 4000,
      low52: 3200,
      roce: 45,
      roe: 38,
      pe: 24,
      pb: 5,
      change: 1,
      debtEquity: 0.05,
      salesGrowth: 14,
      profitGrowth: 16,
      opm: 25,
    },
    [{ name: "P/E", sector_value: "28" }],
  );
  assert.ok(verdict.composite >= 72);
  assert.equal(verdict.verdictLabel, "Strong Alignment");
  assert.equal(verdict.factors.length, 5);
  assert.equal(verdict.checklist.length, 8);
  const { pros, cons } = generateProsAndCons({
    roe: 24,
    debtEquity: 0,
    pe: 18,
  });
  assert.ok(pros.length >= 2);
  assert.ok(cons.length >= 1);
});

test("v4 stageImportPreview maps column aliases and reports matched NSE symbols", () => {
  const csv =
    "ticker,provider,reporting_date,p_e,roe\nTCS,Manual,2025-03-31,24.5,38.2\n";
  const preview = stageImportPreview(csv, "sample.csv", [{ symbol: "TCS" }]);
  assert.equal(preview.totalRecords, 1);
  assert.equal(preview.matchedCount, 1);
  assert.equal(preview.unmatchedCount, 0);
  assert.equal(preview.records[0].pe, 24.5);
  assert.ok(preview.mappedNotes.length >= 3);
});

test("v4 deriveRatiosFromStatements computes EPS, OPM, Sales/Profit Growth, D/E, and ROCE", () => {
  const derived = deriveRatiosFromStatements({
    stock: { symbol: "YESBANK", price: 21.36, pe: 17.35 },
    incomePayload: {
      unit: "INR crore",
      basis: "consolidated",
      full_statement: [
        {
          particular: "Revenue_from_Operations",
          history: [
            { period: "2024", value: 20000 },
            { period: "2025", value: 24000 },
          ],
        },
        {
          particular: "Operating_Profit_EBIT",
          history: [
            { period: "2024", value: 3600 },
            { period: "2025", value: 4800 },
          ],
        },
        {
          particular: "Net_Profit_After_Tax",
          history: [
            { period: "2024", value: 2000 },
            { period: "2025", value: 2600 },
          ],
        },
      ],
    },
    balancePayload: {
      unit: "INR crore",
      basis: "consolidated",
      full_statement: [
        {
          particular: "Total_Assets",
          history: [{ period: "2025", value: 30000 }],
        },
        {
          particular: "Total_Borrowings",
          history: [{ period: "2025", value: 5000 }],
        },
        {
          particular: "Shareholders_Equity",
          history: [{ period: "2025", value: 20000 }],
        },
      ],
    },
  });
  assert.equal(
    derived.eps,
    undefined,
    "price / provider P/E must not invent EPS",
  );
  assert.equal(derived.salesGrowth, 20);
  assert.equal(derived.profitGrowth, 30);
  assert.equal(derived.opm, 20);
  assert.equal(derived.debtEquity, 0.25);
  assert.equal(derived.roce, 19.2);
});

test("computeHistoricalRatios computes Screener-style efficiency and ROCE rows", () => {
  const result = computeHistoricalRatios({
    incomePayload: {
      type: "consolidated",
      time_period: "yearly",
      full_statement: [
        {
          particular: "Revenue_from_Operations",
          history: [
            { period: "2024", value: 3650 },
            { period: "2025", value: 7300 },
          ],
        },
        {
          particular: "Cost_of_Goods_Sold",
          history: [
            { period: "2024", value: 1825 },
            { period: "2025", value: 3650 },
          ],
        },
        {
          particular: "Operating_Profit_EBIT",
          history: [
            { period: "2024", value: 500 },
            { period: "2025", value: 1120 },
          ],
        },
      ],
    },
    balancePayload: {
      type: "consolidated",
      full_statement: [
        {
          particular: "Trade_Receivables",
          history: [
            { period: "2024", value: 180 },
            { period: "2025", value: 380 },
          ],
        },
        {
          particular: "Inventories",
          history: [
            { period: "2024", value: 300 },
            { period: "2025", value: 610 },
          ],
        },
        {
          particular: "Trade_Payables",
          history: [
            { period: "2024", value: 780 },
            { period: "2025", value: 1690 },
          ],
        },
        {
          particular: "Current_Assets",
          history: [
            { period: "2024", value: 1000 },
            { period: "2025", value: 1800 },
          ],
        },
        {
          particular: "Current_Liabilities",
          history: [
            { period: "2024", value: 1200 },
            { period: "2025", value: 2300 },
          ],
        },
        {
          particular: "Total_Borrowings",
          history: [
            { period: "2024", value: 500 },
            { period: "2025", value: 1000 },
          ],
        },
        {
          particular: "Shareholders_Equity",
          history: [
            { period: "2024", value: 1500 },
            { period: "2025", value: 3000 },
          ],
        },
      ],
    },
  });
  assert.equal(result.hasAnyData, true);
  assert.deepEqual(result.periods, ["Mar 2024", "Mar 2025"]);
  const byKey = Object.fromEntries(result.rows.map((r) => [r.key, r.values]));
  assert.deepEqual(byKey.debtorDays, [18, 19]);
  assert.deepEqual(byKey.inventoryDays, [60, 61]);
  assert.deepEqual(byKey.daysPayable, [156, 169]);
  assert.deepEqual(byKey.cashConversionCycle, [-78, -89]);
  assert.deepEqual(byKey.workingCapitalDays, [-20, -25]);
  assert.deepEqual(byKey.rocePct, [25, 28]);
  assert.equal(result.cogsBasis, "cogs");

  const mismatched = computeHistoricalRatios({
    incomePayload: { type: "consolidated", full_statement: [] },
    balancePayload: { type: "standalone", full_statement: [] },
  });
  assert.equal(mismatched.hasAnyData, false);

  // Month-year labels like "Mar 2023" must stay Mar (never shift to Feb in IST),
  // nested statement rows must flatten, and missing balance-sheet lines must be reported.
  const marNested = computeHistoricalRatios({
    incomePayload: {
      type: "consolidated",
      time_period: "yearly",
      full_statement: [
        {
          particular: "Revenue from Operations",
          history: [
            { period: "Mar 2023", value: 3650 },
            { period: "Mar 2024", value: 7300 },
          ],
        },
        {
          particular: "Operating Profit (EBIT)",
          history: [
            { period: "Mar 2023", value: 400 },
            { period: "Mar 2024", value: 800 },
          ],
        },
      ],
    },
    balancePayload: {
      type: "consolidated",
      full_statement: [
        {
          particular: "Current Assets",
          history: [
            { period: "Mar 2023", value: 1200 },
            { period: "Mar 2024", value: 1500 },
          ],
          children: [
            {
              particular: "Trade Receivables - Current",
              history: [
                { period: "Mar 2023", value: 190 },
                { period: "Mar 2024", value: 380 },
              ],
            },
          ],
        },
        {
          particular: "Current Liabilities",
          history: [
            { period: "Mar 2023", value: 1000 },
            { period: "Mar 2024", value: 1200 },
          ],
        },
        {
          particular: "Total Equity",
          history: [
            { period: "Mar 2023", value: 3000 },
            { period: "Mar 2024", value: 4000 },
          ],
        },
        {
          particular: "Total Borrowings",
          history: [
            { period: "Mar 2023", value: 2000 },
            { period: "Mar 2024", value: 1000 },
          ],
        },
      ],
    },
  });
  assert.deepEqual(marNested.periods, ["Mar 2023", "Mar 2024"]);
  const nestedByKey = Object.fromEntries(
    marNested.rows.map((r) => [r.key, r.values]),
  );
  assert.deepEqual(nestedByKey.debtorDays, [19, 19]);
  assert.deepEqual(nestedByKey.inventoryDays, [null, null]);
  assert.deepEqual(nestedByKey.rocePct, [8, 16]);
  assert.deepEqual(marNested.missingInputs, [
    "Inventories",
    "Trade Payables",
    "Cost of Goods Sold",
  ]);
});
