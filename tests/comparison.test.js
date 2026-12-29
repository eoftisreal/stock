import test from "node:test";
import assert from "node:assert/strict";
import { compareMetric, groups } from "../shared/comparison.js";
import { FIELDS } from "../shared/screen.js";

test("quotes from different Indian trading dates are flagged", () => {
  const a = { price: 100, quoteTime: "2026-10-12T09:00:00Z" };
  const b = { price: 108, quoteTime: "2026-10-12T09:30:00Z" };
  assert.equal(compareMetric(a, b, "price").delta, 8);
  b.quoteTime = "2026-10-13T09:30:00Z";
  assert.equal(compareMetric(a, b, "price").reason, "Different dates");
});

test("comparison groups include every supported field exactly once", () => {
  assert.deepEqual(
    groups.flatMap(([, fields]) => fields).sort(),
    Object.keys(FIELDS).sort(),
  );
});

test("differences use percentage points, preserve zero and follow the baseline", () => {
  const a = { roe: -3.23, pe: 10.34, debtEquity: 0 };
  const b = { roe: 8.44, pe: 9.22, debtEquity: 0.25 };
  assert.deepEqual(compareMetric(a, b, "roe"), {
    state: "valid",
    delta: 11.67,
    unit: "pp",
  });
  assert.equal(compareMetric(a, b, "pe").delta, -1.12);
  assert.equal(compareMetric(b, a, "pe").delta, 1.12);
  assert.equal(compareMetric(a, b, "debtEquity").delta, 0.25);
  assert.equal(compareMetric(a, a, "pe").delta, null);
  assert.equal(compareMetric(a, { ...a }, "pe").delta, 0);
});

test("missing, flagged and sector-inapplicable inputs are never treated as comparable", () => {
  assert.equal(compareMetric({}, { pe: 1 }, "pe").delta, null);
  assert.equal(compareMetric({ pe: 1 }, {}, "pe").delta, null);
  assert.equal(
    compareMetric({ eps: 2 }, { eps: -288200 }, "eps").state,
    "review-required",
  );
  assert.equal(compareMetric({ eps: -288200 }, { eps: 2 }, "eps").delta, null);
  assert.equal(
    compareMetric({ roce: 12 }, { name: "HDFC Bank", roce: 0 }, "roce").state,
    "not-applicable",
  );
});

test("different reported periods, bases and units withhold gaps", () => {
  for (const sidecar of ["roeAsOf", "roeBasis", "roeUnit"]) {
    const match = compareMetric(
      { roe: 1, [sidecar]: "x" },
      { roe: 2, [sidecar]: "y" },
      "roe",
    );
    assert.equal(match.delta, null);
    assert.match(match.reason, /Different/);
  }
});
