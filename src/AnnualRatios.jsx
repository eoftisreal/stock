import React, { useState } from "react";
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
        {result.missingInputs.length ? "Add missing figures" : "View inputs"}{" "}
        &amp; formulas
      </summary>
      <p>
        Annual amounts in ₹ crore.{" "}
        {editable &&
          "Fill only the gaps from the matching annual accounts. Clear a field and save to remove your entry."}
      </p>
      <form onSubmit={save} onChange={() => setSaved(false)}>
        <div className="tablewrap stock-ratios-wrap">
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
            </tbody>
          </table>
        </div>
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
  const rows = result.rows.filter((r) => r.values.some((v) => v != null));
  const missing = result.rows
    .filter((r) => r.values.every((v) => v == null))
    .map((r) => r.label);
  return (
    <>
      {!!rows.length && (
        <div className="tablewrap stock-ratios-wrap">
          <table className="stock-ratios-table" aria-label="Annual ratios">
            <thead>
              <tr>
                <th scope="col">Metric</th>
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
                  <th scope="row">{row.label}</th>
                  {row.values.map((val, i) => {
                    const d = result.details[i];
                    const estimated =
                      (costRows.has(row.key) && d.costBasis === "materials") ||
                      (row.key === "rocePct" && d.operatingProxy);
                    return (
                      <td
                        key={d.key}
                        className="num-cell"
                        data-metric={row.key}
                      >
                        {val == null
                          ? "—"
                          : (estimated ? "≈ " : "") + fmt(val) + row.unit}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!missing.length && (
        <p className="stock-ratios-note">
          Insufficient data for {missing.join(", ")}.{" "}
          {result.missingInputs.length > 0 &&
            "You can enter " + result.missingInputs.join(", ") + " below."}
        </p>
      )}
      {result.cogsBasis === "materials" && (
        <p className="muted stock-ratios-note">
          ≈ Inventory days, payable days and the cash cycle use materials
          consumed, purchases and changes in inventory to estimate cost of
          sales. Enter reported cost of goods sold below to replace the
          estimate.
        </p>
      )}
      {result.details.some((d) => d.operatingProxy) && (
        <p className="muted stock-ratios-note">
          ≈ ROCE uses reported operating profit when EBIT is unavailable.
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
