import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateScreen,
  metricState,
  normalizeQuote,
  numeric,
} from "../shared/screen.js";
import {
  computeExecutiveVerdict,
  deriveRatiosFromStatements,
  metricProvenance,
  peReconciliation,
  mergeStockData,
  ingestProviderRatios,
  explainFundamental,
} from "../shared/fundamentals.js";
import { csvExport } from "../shared/screen.js";
import { validateFundamentals } from "../shared/import.js";
import { validateWorkspace } from "../shared/workspace.js";
import {
  commitChartSnapshot,
  candlesForContext,
} from "../shared/chart-state.js";
import { readRoute, routeUrl } from "../shared/routes.js";

test("coverage requires every active metric including OR branches and market-cap buckets", () => {
  const rows = [
    { symbol: "A", pe: 10, roe: 20, roce: 18 },
    { symbol: "B", pe: 8, roe: 25 },
    { symbol: "C", pe: 40, roe: 20, roce: 10 },
  ];
  const r = evaluateScreen(rows, "PE < 25 AND ROE > 15 AND ROCE > 15");
  assert.equal(r.evaluated, 2);
  assert.deepEqual(
    r.matched.map((s) => s.symbol),
    ["A"],
  );
  assert.deepEqual(
    r.failed.map((s) => s.symbol),
    ["C"],
  );
  assert.deepEqual(
    r.notEvaluated.map((s) => s.symbol),
    ["B"],
  );
  assert.equal(r.missing.roce, 1);
  assert.equal(
    evaluateScreen([{ pe: 10 }], "PE < 20 OR ROCE > 15").notEvaluated.length,
    1,
  );
  assert.equal(evaluateScreen(rows, "PE < 20", ["marketCap"]).evaluated, 0);
});

test("zero debt qualifies, absent/pending/invalid/inapplicable debt cannot qualify", () => {
  const r = evaluateScreen(
    [
      { debtEquity: 0 },
      {},
      { debtEquity: 0, debtEquityState: "pending" },
      { debtEquity: NaN },
      { debtEquity: 0, instrumentType: "ETF" },
    ],
    "Debt to equity < 0.1",
  );
  assert.equal(r.matched.length, 1);
  assert.equal(r.notEvaluated.length, 4);
  assert.equal(numeric("  "), null);
  assert.equal(numeric(false), null);
  assert.equal(metricState({ roe: -800269.91 }, "roe"), "unsuitable");
  assert.equal(
    metricState({ sector: "Banking", debtEquity: 0 }, "debtEquity"),
    "not-applicable",
  );
});

test("provider P/E mismatch is disclosed and EPS is not inferred", () => {
  assert.match(
    peReconciliation({ price: 1209, eps: 55.22, pe: 18.53 }),
    /21.89/,
  );
  assert.match(
    peReconciliation({ price: 1209, eps: 55.22, pe: 18.53 }),
    /not interchangeable/,
  );
  assert.equal(
    deriveRatiosFromStatements({ stock: { price: 1209, pe: 18.53 } }).eps,
    undefined,
  );
  assert.equal(
    metricProvenance(
      { pe: 18.53, peSource: "Provider A", peBasis: "TTM" },
      "pe",
    ).source,
    "Provider A",
  );
});

test("old market observation remains old when retrieved today", () => {
  const q = normalizeQuote(
    {},
    { last_price: 100, timestamp: "2020-01-01T10:00:00+05:30" },
  );
  assert.equal(q.quoteTime, "2020-01-01T04:30:00.000Z");
  assert.ok(Date.parse(q.quoteRetrievedAt) > Date.parse(q.quoteTime));
});

test("outliers preserve raw values while scoring withholds unsupported conclusions", () => {
  const stock = { roe: -800269.91, pe: 20 };
  const v = computeExecutiveVerdict(stock);
  assert.equal(stock.roe, -800269.91);
  assert.equal(v.composite, null);
  assert.equal(v.factors[0].score, null);
  assert.match(v.summary, /unsuitable/i);
  assert.doesNotMatch(v.confidence, /verified|High|predict/);
});

test("liabilities are not debt and mismatched periods cannot produce ratios", () => {
  const row = (particular, period, value) => ({
    particular,
    history: [{ period, value }],
  });
  const out = deriveRatiosFromStatements({
    incomePayload: {
      unit: "INR crore",
      basis: "consolidated",
      full_statement: [
        row("Operating Profit EBIT", "2025", 100),
        row("Revenue", "2024", 500),
      ],
    },
    balancePayload: {
      unit: "INR crore",
      basis: "consolidated",
      full_statement: [
        row("Shareholders Equity", "2025", 1000),
        row("Total Liabilities", "2025", 600),
      ],
    },
  });
  assert.equal(out.debtEquity, undefined);
  assert.equal(out.roce, undefined);
  assert.equal(out.opm, undefined);
});

test("company, screen and comparison URLs survive round trips", () => {
  for (const company of [null, "M&M"]) {
    const state = {
      company,
      tab: "Compare",
      applied: "ROCE > 15 AND PE < 25",
      search: "test",
      sector: "Banking",
      scope: "watch",
      capBucket: "large",
      selected: ["TCS", "M&M"],
    };
    assert.deepEqual(readRoute(routeUrl(state)), state);
  }
});

test("newer market observations survive a late response with an older quote", () => {
  const latest = { price: 200, quoteTime: "2026-10-22T10:00:00+05:30" };
  assert.equal(
    mergeStockData(latest, {
      price: 100,
      quoteTime: "2026-10-21T10:00:00+05:30",
    }).price,
    200,
  );
  const stale = mergeStockData({ debtEquity: 0 }, { debtEquity: null });
  assert.equal(stale.debtEquity, 0);
  assert.equal(evaluateScreen([stale], "Debt to equity < 0.1").evaluated, 0);
  assert.equal(
    evaluateScreen(
      [mergeStockData(stale, { debtEquity: 0 })],
      "Debt to equity < 0.1",
    ).matched.length,
    1,
  );
});

test("an older chart request resolving last cannot replace the selected range", async () => {
  let resolveOld, resolveNew;
  let snapshot = { context: null, candles: [] };
  let active = "old";
  const old = new Promise((r) => {
    resolveOld = r;
  }).then((candles) => {
    snapshot = commitChartSnapshot(snapshot, "old", active, candles);
  });
  active = "new";
  const newer = new Promise((r) => {
    resolveNew = r;
  }).then((candles) => {
    snapshot = commitChartSnapshot(snapshot, "new", active, candles);
  });
  resolveNew([{ close: 200 }]);
  await newer;
  resolveOld([{ close: 100 }]);
  await old;
  assert.equal(candlesForContext(snapshot, "new")[0].close, 200);
  assert.deepEqual(candlesForContext(snapshot, "third"), []);
});

test("backup round trip retains rules, notes, selections and attribution", () => {
  const record = {
    symbol: "TCS",
    source: "Fixture",
    asOf: "2025-03-31",
    basis: "consolidated",
    pe: 20,
    peUrl: "https://example.com/filing",
    peUnit: "ratio",
  };
  const workspace = {
    watch: ["TCS"],
    screens: [
      {
        name: "Quality",
        query: "PE < 25",
        methodologyVersion: "2.0.0",
        scope: "watch",
      },
    ],
    notes: { TCS: "Review equity" },
    comparison: ["TCS"],
    columns: ["pe"],
    fundamentals: validateFundamentals([record]),
  };
  const restored = validateWorkspace(JSON.parse(JSON.stringify(workspace)));
  assert.deepEqual(restored, workspace);
  const csv = csvExport(restored.fundamentals, ["symbol", "pe"]);
  assert.match(csv, /peSource/);
  assert.match(csv, /Fixture/);
  assert.match(csv, /2025-03-31/);
  assert.match(csv, /consolidated/);
  assert.throws(
    () => validateFundamentals([{ ...record, peUnit: "percent" }]),
    /unit/,
  );
  assert.throws(
    () => validateFundamentals([{ ...record, pe: false }]),
    /plain number/,
  );
  assert.throws(() =>
    validateWorkspace({
      ...workspace,
      screens: [{ name: "Bad", query: "PE >" }],
    }),
  );
});

test("score formula matches independently calculated factor weights", () => {
  const value = computeExecutiveVerdict({
    roe: 22,
    roce: 22,
    opm: 20,
    pe: 20,
    pb: 2,
    debtEquity: 0.3,
    salesGrowth: 10,
    profitGrowth: 10,
    price: 150,
    high52: 200,
    low52: 100,
    change: 0,
  });
  assert.deepEqual(
    value.factors.map((f) => f.score),
    [84, 74, 88, 70, 53],
  );
  assert.equal(value.composite, 77);
});

test("unchanged values retain original attribution across partial updates and JSON caches", () => {
  const original = {
    eps: -288200,
    epsSource: "Screener.in",
    epsUrl: "https://www.screener.in/company/VISL/consolidated/#profit-loss",
    epsAsOf: "Mar 2026",
    epsBasis: "consolidated",
    epsUnit: "₹",
    epsRetrievedAt: "2026-10-21T20:38:49.814Z",
    epsInputs: { row: "EPS in Rs", shareCount: null },
  };
  const updated = mergeStockData(JSON.parse(JSON.stringify(original)), {
    eps: -288200,
  });
  assert.deepEqual(
    metricProvenance(updated, "eps"),
    metricProvenance(original, "eps"),
  );
  const unavailable = mergeStockData(updated, {
    eps: null,
    epsSource: "Different source",
    epsAsOf: "New period",
  });
  assert.equal(unavailable.epsSource, "Screener.in");
  assert.equal(unavailable.epsAsOf, "Mar 2026");
  assert.equal(
    mergeStockData(updated, { eps: 3 }).epsSource,
    undefined,
    "changed anonymous values must not inherit attribution",
  );
});

test("provider ingestion keeps exact dataset identity and original provider record", () => {
  const rows = [{ name: "P/E", company_value: "18.53", sector_value: "12.46" }];
  const data = ingestProviderRatios(rows, {
    symbol: "RELIANCE",
    isin: "INE002A01018",
    retrievedAt: "2026-10-22T00:00:00Z",
  });
  assert.equal(
    data.peUrl,
    "https://api.upstox.com/v2/fundamentals/INE002A01018/key-ratios",
  );
  assert.deepEqual(data.peInputs.providerRecord, rows[0]);
  assert.equal(data.peBasis, "Provider basis not disclosed");
  assert.equal(data.peAsOf, "Provider period not disclosed");
  assert.match(
    explainFundamental("pe", 18.53).formula,
    /not calculated from the adjacent/,
  );
});

test("new observations cannot inherit an old period or calculation, regardless of property order", () => {
  const previous = {
    eps: 20,
    epsSource: "Provider A",
    epsAsOf: "Mar 2025",
    epsBasis: "standalone",
    epsInputs: { old: true },
  };
  const changed = mergeStockData(previous, {
    epsSource: "Provider B",
    eps: 21,
  });
  assert.equal(changed.epsSource, "Provider B");
  assert.equal(changed.epsAsOf, undefined);
  assert.equal(changed.epsInputs, undefined);
  assert.equal(changed.epsBasis, undefined);
  const equal = mergeStockData(previous, {
    epsBasis: "consolidated",
    epsSource: "Provider B",
    eps: 20,
  });
  assert.equal(equal.epsBasis, "consolidated");
  assert.equal(equal.epsAsOf, undefined);
});

test("extreme EPS stays raw but requires denominator review and cannot pass EPS screening", () => {
  assert.equal(metricState({ eps: -288200 }, "eps"), "review-required");
  const evaluated = evaluateScreen([{ eps: -288200 }, { eps: -2 }], "EPS < 0");
  assert.equal(evaluated.matched.length, 1);
  assert.equal(evaluated.notEvaluated.length, 1);
  assert.equal(evaluated.notEvaluated[0].eps, -288200);
});

test("unsupported bank models are distinct from missing, invalid and unsuitable data", () => {
  const bank = computeExecutiveVerdict({ name: "HDFC Bank", roe: 15, pe: 20 });
  assert.equal(bank.modelSupported, false);
  assert.equal(bank.verdictLabel, "Model not supported for this sector");
  assert.ok(bank.inputIssues.notApplicable.includes("debtEquity"));
  assert.ok(bank.inputIssues.missing.includes("pb"));
  assert.match(bank.summary, /another refresh will not/);
  const invalid = computeExecutiveVerdict({ roe: NaN });
  assert.equal(invalid.verdictLabel, "Invalid inputs");
  assert.deepEqual(invalid.inputIssues.invalid, ["roe"]);
  assert.equal(computeExecutiveVerdict({}).verdictLabel, "Missing data");
});
