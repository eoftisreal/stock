import React, { useLayoutEffect, useRef, useState } from "react";
import { fmt } from "./utils.js";

const fields = [
  ["receivables", "Trade receivables"],
  ["inventory", "Inventories"],
  ["payables", "Trade payables"],
  ["cogs", "Cost of goods sold"],
];
const costRows = new Set([
  "inventoryDays",
  "daysPayable",
  "cashConversionCycle",
]);
function estimateNote(key, d) {
  if (costRows.has(key) && d.costBasis === "materials")
    return "Estimated using materials consumed, purchases and inventory changes.";
  if (key === "rocePct" && d.operatingProxy)
    return "Estimated using operating profit because EBIT is unavailable.";
  return "";
}

// Start at the latest year on small screens without moving the whole page.
function HistoryScroll({ periods, children, className = "" }) {
  const ref = useRef(null);
  const lastPeriod = periods.at(-1);
  useLayoutEffect(() => {
    const el = ref.current;
    const showLatest = () => {
      el.scrollLeft = el.scrollWidth - el.clientWidth;
    };
    const disclosure = el.closest("details");
    showLatest();
    disclosure?.addEventListener("toggle", showLatest);
    return () => disclosure?.removeEventListener("toggle", showLatest);
  }, [lastPeriod, periods.length]);
  return (
    <div ref={ref} className={"tablewrap stock-ratios-wrap " + className}>
      {children}
    </div>
  );
}

function AnnualInputs({ result, manual, onSave, filings }) {
  const [saved, setSaved] = useState(false);
  const { details, periods } = result;
  const sources = [...new Set(details.map((d) => d.source).filter(Boolean))];
  const editable = details.some((d) =>
    fields.some(([field]) => !d.locked[field]),
  );
  const costComponents =
    result.cogsBasis === "materials"
      ? [
          ["materials", "Materials consumed"],
          ["purchases", "Stock purchases"],
          ["inventoryChange", "Inventory change"],
        ]
      : [];
  function save(e) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const next = { ...manual };
    for (const d of details) {
      const year = { ...next[d.key] };
      for (const [field] of fields) {
        const value = data.get(d.key + field);
        if (value === null) continue;
        if (value === "") delete year[field];
        else year[field] = Number(value);
      }
      if (Object.keys(year).length) next[d.key] = year;
      else delete next[d.key];
    }
    onSave(next);
    setSaved(true);
  }
  return (
    <details className="annual-inputs">
      <summary>
        {result.missingInputs.length ? "Add figures" : "Inputs & formulas"}
      </summary>
      {result.cogsBasis === "materials" && (
        <p>
          ≈ marks estimates based on materials consumed, purchases and changes
          in inventories. Enter reported cost of goods sold to replace the
          estimate for a year.
        </p>
      )}
      {details.some((d) => d.operatingProxy) && (
        <p>≈ ROCE uses operating profit when EBIT is unavailable.</p>
      )}
      <p>
        Annual amounts in ₹ crore.{" "}
        {editable &&
          "Fill only the gaps from the matching annual accounts. Clear a field and save to remove your entry."}
      </p>
      <form onSubmit={save} onChange={() => setSaved(false)}>
        <HistoryScroll periods={periods}>
          <table className="stock-ratios-table">
            <thead>
              <tr>
                <th scope="col">₹ crore</th>
                {periods.map((p) => (
                  <th scope="col" key={p}>
                    {p}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[
                ["rev", "Revenue"],
                ...fields,
                ...costComponents,
                ["ca", "Current assets"],
                ["cl", "Current liabilities"],
                ["ebit", "Earnings for ROCE"],
                ["ce", "Capital employed"],
              ].map(([field, label]) => (
                <tr key={field}>
                  <th scope="row">{label}</th>
                  {details.map((d, i) => (
                    <td
                      key={d.key}
                      className="num-cell"
                      title={d.sources[field]}
                    >
                      {d.locked[field] === false ? (
                        <input
                          aria-label={label + " " + periods[i]}
                          type="number"
                          min={field === "cogs" ? "0.000001" : "0"}
                          step="any"
                          name={d.key + field}
                          defaultValue={manual[d.key]?.[field] ?? ""}
                          placeholder={
                            field === "cogs" && d.costBasis === "materials"
                              ? "≈ " + fmt(d.cogs)
                              : "—"
                          }
                        />
                      ) : (
                        fmt(d[field])
                      )}
                    </td>
                  ))}
                </tr>
              ))}
              {result.rows
                .filter((row) =>
                  ["rocePct", "currentRatio", "netMargin"].includes(row.key),
                )
                .map((row) => (
                  <tr key={row.key}>
                    <th scope="row">
                      {row.key === "rocePct" ? "Year-end ROCE" : row.label}
                    </th>
                    {row.values.map((value, i) => (
                      <td className="num-cell" key={periods[i]}>
                        {value == null
                          ? "—"
                          : (estimateNote(row.key, details[i]) ? "≈ " : "") +
                            fmt(value) +
                            row.unit}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </HistoryScroll>
        {editable && (
          <div className="annual-save">
            <button className="primary" type="submit">
              Save figures
            </button>
            <small role="status">
              {saved
                ? "Saved to this workspace."
                : "Entries stay in your browser."}
            </small>
          </div>
        )}
      </form>
      <ul>
        <li>Debtor days use closing trade receivables ÷ revenue × 365.</li>
        <li>
          Inventory days and days payable use the closing balance ÷ cost of
          goods sold × 365.
        </li>
        <li>
          The cash cycle adds debtor and inventory days and subtracts payable
          days before rounding.
        </li>
        <li>
          Working capital days use (current assets − current liabilities) ÷
          revenue × 365.
        </li>
        <li>
          ROCE uses earnings before interest and tax ÷ closing capital employed.
          Capital employed uses equity plus debt when available, otherwise total
          assets less current liabilities.
        </li>
      </ul>
      {sources.length > 0 && (
        <p>
          Additional figures from company filings{" "}
          {sources.map((s) => (
            <a
              key={s}
              href={filings.sources[s]}
              target="_blank"
              rel="noreferrer"
            >
              {s} ↗
            </a>
          ))}
        </p>
      )}
    </details>
  );
}

export default function AnnualRatios({ result, manual, onSave, filings }) {
  const rows = result.rows.filter(
    (r) => r.key !== "currentRatio" && r.key !== "netMargin",
  );
  const hasGaps = rows.some((r) => r.values.some((v) => v == null));
  return (
    <>
      {!!rows.length && (
        <HistoryScroll periods={result.periods} className="annual-history">
          <table className="stock-ratios-table" aria-label="Annual ratios">
            <thead>
              <tr>
                <th scope="col" aria-label="Metric" />
                {result.periods.map((p) => (
                  <th scope="col" key={p} className="num-cell">
                    {p}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.key}
                  className={row.emphasis ? "is-emphasis" : undefined}
                >
                  <th scope="row">
                    {row.label}
                    {result.details.some(
                      (d, i) =>
                        row.values[i] != null && estimateNote(row.key, d),
                    ) && (
                      <sup
                        aria-label="Includes estimates"
                        title="Includes estimates. See Inputs & formulas for details."
                      >
                        ≈
                      </sup>
                    )}
                  </th>
                  {row.values.map((val, i) => {
                    const d = result.details[i];
                    const estimated = estimateNote(row.key, d);
                    const exact =
                      val == null ? "Unavailable" : fmt(val) + row.unit;
                    return (
                      <td
                        key={d.key}
                        className="num-cell"
                        data-metric={row.key}
                        title={
                          result.periods[i] +
                          " · " +
                          row.label +
                          " · " +
                          exact +
                          (estimated ? " · " + estimated : "")
                        }
                      >
                        {val == null ? "—" : fmt(Math.round(val)) + row.unit}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </HistoryScroll>
      )}
      {hasGaps && (
        <p className="stock-ratios-note">
          — indicates missing statement figures.{" "}
          {result.missingInputs.length > 0 &&
            "Open Add figures to supply them."}
        </p>
      )}
      <AnnualInputs
        result={result}
        manual={manual}
        filings={filings}
        onSave={onSave}
      />
    </>
  );
}
