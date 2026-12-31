import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeHistoricalRatios } from "../shared/fundamentals.js";
import { validateWorkspace } from "../shared/workspace.js";
import { parseAnnualFigures, mergeAnnualFigures } from "../shared/import.js";

const instrument = "NSE_EQ|INE002A01018";
const filings = JSON.parse(
  readFileSync(new URL("../data/annual-filings.json", import.meta.url), "utf8"),
)[instrument];
function statement(rows, type = "consolidated") {
  return {
    type,
    time_period: "yearly",
    units_in: "crore",
    full_statement: Object.entries(rows).map(([particular, value]) => ({
      particular,
      history: [{ period: "Mar 2026", value }],
    })),
  };
}
const annual = {
  incomePayload: statement({ Revenue: 1057219, "Profit Before Tax": 123162 }),
  balancePayload: statement({
    "Total Assets": 2178140,
    "Current Assets": 594249,
    "Current Liabilities": 541254,
  }),
  filings,
};
const metrics = (result) =>
  Object.fromEntries(result.rows.map((r) => [r.key, r.values.at(-1)]));

test("published annual filings match HUL, ITC and TCS by instrument and basis", () => {
  const archive = JSON.parse(
    readFileSync(new URL("../data/annual-filings.json", import.meta.url)),
  );
  for (const [isin, assets, standaloneAssets, years] of [
    ["INE030A01027", 79752, 77982, 12],
    ["INE154A01025", 93792.38, 88915.86, 4],
    ["INE467B01029", 182372, 149268, 4],
  ]) {
    for (const basis of ["consolidated", "standalone"]) {
      const filings = archive["NSE_EQ|" + isin];
      const result = computeHistoricalRatios({
        filings,
        selectedBasis: basis,
        incomePayload: statement({}, basis),
        balancePayload: statement(
          {
            "Total Assets":
              basis === "consolidated" ? assets : standaloneAssets,
          },
          basis,
        ),
      });
      assert.equal(result.periods.length, years);
      for (const d of result.details) {
        assert.ok(filings.sources[d.source]);
        if (d.costSource) assert.ok(filings.sources[d.costSource]);
      }
      if (isin === "INE467B01029" && basis === "standalone") {
        assert.equal(metrics(result).inventoryDays, null);
        assert.equal(metrics(result).debtorDays, 94);
      } else
        for (const row of result.rows.slice(0, 6))
          assert.ok(row.values.every(Number.isFinite), isin + " " + row.key);
      if (isin === "INE030A01027" && basis === "consolidated") {
        assert.equal(metrics(result).debtorDays, 19);
        assert.equal(metrics(result).cashConversionCycle, -79);
        assert.equal(result.details[0].receivables, 1010.28);
        assert.deepEqual(result.rows[4].values.slice(-4), [30, 50, 32, 20]);
      }
    }
  }
});

test("totals-only records support other clearly labelled ratios, with no invented balances", () => {
  const r = computeHistoricalRatios({
    incomePayload: statement({ Revenue: 100, "Profit After Tax": 12 }),
    balancePayload: statement({
      "Total Assets": 200,
      "Current Assets": 60,
      "Current Liabilities": 50,
    }),
  });
  const m = metrics(r);
  assert.equal(m.inventoryDays, null);
  assert.equal(m.debtorDays, null);
  assert.equal(m.currentRatio, 1.2);
  assert.equal(m.netMargin, 12);
  assert.equal(m.returnOnAssets, 6);
  assert.equal(m.assetTurnover, 0.5);
});

test("bulk annual records preserve blanks, reject duplicates and fill only matching statements", () => {
  const catalog = [
    { symbol: "ABC", key: instrument },
    { symbol: "HINDUNILVR", key: "NSE_EQ|INE030A01027" },
  ];
  const header = "symbol,period,basis,inventory,receivables,payables,cogs\n";
  const row = "ABC,2026-03,consolidated,0,,500,1000";
  const csv = header + row + "\nHINDUNILVR,2025-03,standalone,333,,100,450";
  const { updates, symbols, count } = parseAnnualFigures(csv, catalog);
  assert.equal(symbols, 2);
  assert.equal(count, 2);
  const key = instrument + ":consolidated";
  const before = { [key]: { "2026-03": { receivables: 1000, inventory: 25 } } };
  const merged = mergeAnnualFigures(before, updates);
  assert.equal(before[key]["2026-03"].inventory, 25);
  assert.equal(merged[key]["2026-03"].receivables, 1000);
  const report = computeHistoricalRatios({
    ...annual,
    filings: undefined,
    manual: merged[key],
  });
  assert.equal(metrics(report).inventoryDays, 0);
  assert.equal(metrics(report).daysPayable, 183);
  assert.deepEqual(report.missingInputs, []);
  for (const invalid of [
    row,
    row.replace("ABC", "MISSING"),
    row.replace("2026-03", "2026-13"),
    row.replace(",0,", ",-1,"),
    row.replace("1000", "0"),
  ]) {
    assert.throws(() => parseAnnualFigures(csv + "\n" + invalid, catalog));
  }
});

test("matched annual filing completes Reliance ratios using signed changes in inventory", () => {
  const result = computeHistoricalRatios(annual);
  const years = Array.from({ length: 12 }, (_, i) => "Mar " + (2015 + i));
  assert.deepEqual(result.periods, years);
  assert.equal(result.details[0].receivables, 5315);
  assert.equal(result.details[0].payables, 59407);
  assert.equal(result.details[7].rev, 721634);
  assert.deepEqual(metrics(result), {
    debtorDays: 20,
    inventoryDays: 88,
    daysPayable: 84,
    cashConversionCycle: 24,
    workingCapitalDays: 18,
    rocePct: 9.18,
  });
  assert.equal(result.cogsBasis, "materials");
  assert.equal(result.details.at(-1).cogs, 688663);
  assert.deepEqual(result.missingInputs, []);
  const standalone = computeHistoricalRatios({
    filings,
    selectedBasis: "standalone",
    incomePayload: statement({ Revenue: 505465 }, "standalone"),
    balancePayload: statement({ "Total Assets": 1165809 }, "standalone"),
  });
  assert.equal(standalone.details.at(-1).receivables, 16641);
  assert.equal(standalone.details[0].receivables, 4661);
  assert.deepEqual(standalone.periods, years);
  for (const report of [result, standalone]) {
    assert.equal(report.rows.length, 6);
    for (const row of report.rows) {
      assert.equal(row.values.length, 12);
      assert.ok(row.values.every(Number.isFinite));
    }
    for (const d of report.details) assert.ok(filings.sources[d.source]);
  }
  assert.equal(metrics(standalone).debtorDays, 12);
});

test("ignore unverified filing, mismatched units and stale basis", () => {
  const other = computeHistoricalRatios({
    ...annual,
    balancePayload: statement({ "Total Assets": 2178141 }),
  });
  assert.equal(metrics(other).debtorDays, null);
  assert.equal(other.details[0].source, undefined);
  assert.equal(
    computeHistoricalRatios({ ...annual, selectedBasis: "standalone" })
      .hasAnyData,
    false,
  );
  assert.equal(
    computeHistoricalRatios({
      ...annual,
      incomePayload: { ...annual.incomePayload, units_in: "lakhs" },
    }).hasAnyData,
    false,
  );
});

test("entered costs replace estimates only, and missing costs never default to revenue", () => {
  const manual = { "2026-03": { inventory: 0, cogs: 730000 } };
  const entered = computeHistoricalRatios({ ...annual, manual });
  assert.equal(metrics(entered).inventoryDays, 83);
  assert.equal(entered.details.at(-1).costBasis, "cogs");
  assert.equal(entered.details[0].costBasis, "materials");
  const reported = computeHistoricalRatios({
    ...annual,
    manual,
    incomePayload: statement({ Revenue: 1057219, COGS: 365000 }),
  });
  assert.equal(metrics(reported).inventoryDays, 167);
  const missing = computeHistoricalRatios({
    ...annual,
    filings: undefined,
    manual: {
      "2026-03": { receivables: 0, inventory: 342, payables: 144 },
      "2025-03": { cogs: 100 },
    },
  });
  assert.equal(metrics(missing).debtorDays, 0);
  assert.equal(metrics(missing).inventoryDays, null);
  assert.equal(metrics(missing).daysPayable, null);
  assert.equal(metrics(missing).cashConversionCycle, null);
  assert.deepEqual(missing.missingInputs, ["Cost of Goods Sold"]);
});

test("workspace backup preserves annual inputs scoped by instrument and basis", () => {
  const backup = {
    watch: [],
    screens: [],
    notes: {},
    columns: [],
    fundamentals: [],
  };
  const restore = (values) =>
    validateWorkspace({
      ...backup,
      annualFigures: { [instrument + ":consolidated"]: { "2026-03": values } },
    });
  assert.equal(
    restore({ inventory: 0 }).annualFigures[instrument + ":consolidated"][
      "2026-03"
    ].inventory,
    0,
  );
  for (const values of [
    { cogs: 0 },
    { inventory: -1 },
    { payables: "10" },
    { revenue: 200 },
  ]) {
    assert.throws(() => restore(values), /Invalid annual/);
  }
});
