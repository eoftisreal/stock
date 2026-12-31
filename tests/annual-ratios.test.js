import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeHistoricalRatios } from "../shared/fundamentals.js";
import { validateWorkspace } from "../shared/workspace.js";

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
