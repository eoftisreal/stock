import React, { useState } from "react";
import { FIELDS } from "../shared/screen.js";
import { groups, compareMetric } from "../shared/comparison.js";
import { metricProvenance } from "../shared/fundamentals.js";
import { fmt, fmtCompact, formatAsOfTime } from "./utils.js";
import "./compare.css";

function CompanyPicker({ catalog, selected, onToggle }) {
  const [term, setTerm] = useState("");
  const [active, setActive] = useState(0);
  const q = term.trim().toUpperCase();
  const matches = q
    ? catalog
        .filter(
          (r) =>
            !selected.includes(r.symbol) &&
            (r.symbol.includes(q) || r.name.toUpperCase().includes(q)),
        )
        .sort((a, b) => rank(a) - rank(b))
        .slice(0, 6)
    : [];
  function rank(r) {
    return r.symbol === q ? 0 : r.symbol.startsWith(q) ? 1 : 2;
  }
  function reset(value = "") {
    setTerm(value);
    setActive(0);
  }
  function choose(stock) {
    if (stock) {
      onToggle(stock.symbol);
      reset();
    }
  }
  return (
    <div className="compare-search">
      <input
        type="search"
        role="combobox"
        aria-label="Add company to comparison"
        placeholder="+ Add company or ticker"
        aria-expanded={!!q}
        aria-controls="company-options"
        autoComplete="off"
        aria-autocomplete="list"
        aria-activedescendant={
          matches[active] ? "option-" + matches[active].symbol : undefined
        }
        value={term}
        onChange={(e) => reset(e.target.value)}
        onBlur={() => reset()}
        onKeyDown={(e) => {
          if (e.key === "Escape") reset();
          if (e.key === "Enter") choose(matches[active]);
          if (matches.length && ["ArrowUp", "ArrowDown"].includes(e.key)) {
            e.preventDefault();
            setActive(
              (active + (e.key === "ArrowDown" ? 1 : -1) + matches.length) %
                matches.length,
            );
          }
        }}
      />
      {q && (
        <div
          className="compare-options"
          role="listbox"
          id="company-options"
          aria-label="Matching companies"
        >
          {matches.map((r, i) => (
            <div
              role="option"
              key={r.symbol}
              id={"option-" + r.symbol}
              aria-selected={active === i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(r)}
            >
              <b>{r.symbol}</b> {r.name}
            </div>
          ))}
          {!matches.length && <p>No other companies match.</p>}
        </div>
      )}
    </div>
  );
}

function sourceDetails(row, field) {
  const info = metricProvenance(row, field);
  const period = /^\d{4}-\d\d-\d\dT/.test(info.period)
    ? formatAsOfTime(info.period)
    : info.period;
  return (
    <div className="compare-source">
      {/^https:\/\//i.test(info.url) ? (
        <a href={info.url} target="_blank" rel="noreferrer">
          {info.source}
        </a>
      ) : (
        info.source
      )}
      <div>
        {period}
        {info.basis !== "Unknown" && " · " + info.basis}
      </div>
      {info.retrievedAt && (
        <div>Fetched {formatAsOfTime(info.retrievedAt)}</div>
      )}
      {info.review && <div>{info.review.reason}</div>}
      <details>
        <summary>Raw source record</summary>
        <pre>{JSON.stringify(info, null, 2)}</pre>
      </details>
    </div>
  );
}

function Difference({ cell, field }) {
  if (cell.reason) return <small className="compare-flag">{cell.reason}</small>;
  if (cell.delta == null) return null;
  if (cell.delta === 0) return <small className="same-value">Same</small>;
  const size = Math.abs(cell.delta);
  const value =
    cell.unit === "pp"
      ? fmt(size) + " pp"
      : field === "volume"
        ? fmt(size)
        : fmtCompact(size, field);
  return (
    <small className={cell.delta > 0 ? "above-base" : "below-base"}>
      {cell.delta > 0 ? "+" : "−"}
      {value}
    </small>
  );
}

function Value({ cell, row, field, sources }) {
  const label = {
    "not-applicable": "N/A",
    "review-required": "Review",
    unsuitable: "Unsuitable",
    invalid: "Invalid",
  }[cell.state];
  const raw =
    cell.state === "valid" ||
    cell.state === "review-required" ||
    cell.state === "unsuitable";
  return (
    <td>
      <div className="compare-amount">
        {raw ? (
          <strong>
            {field === "volume"
              ? fmt(row[field])
              : fmtCompact(row[field], field)}
          </strong>
        ) : (
          !label && (
            <span className="muted" aria-label="Unavailable">
              —
            </span>
          )
        )}
        {label ? (
          <small className="compare-flag">{label}</small>
        ) : (
          <Difference cell={cell} field={field} />
        )}
      </div>
      {sources && sourceDetails(row, field)}
    </td>
  );
}

export default function Compare({
  rows,
  catalog,
  selected,
  onSelect,
  onToggle,
  onOpen,
  watch,
  recent,
  status,
  busy,
  mode,
  onRefresh,
}) {
  const [onlyDifferences, setOnlyDifferences] = useState(false);
  const [sources, setSources] = useState(false);
  const base = rows[0];
  const comparing = rows.length >= 2;
  const filter = comparing && onlyDifferences;
  const shortcuts = [...new Set([...watch, ...(recent || [])])]
    .filter((s) => !selected.includes(s) && catalog.some((r) => r.symbol === s))
    .slice(0, 6);
  const metrics = groups.map(([title, keys]) => ({
    title,
    items: keys.map((field) => {
      const values = rows.map((r) => compareMetric(base, r, field));
      return {
        field,
        values,
        different: values.some((v) => v.delta != null && v.delta !== 0),
      };
    }),
  }));
  const count = metrics
    .flatMap((group) => group.items)
    .filter((item) => item.different).length;

  return (
    <section className="comparison panel" data-mode={mode}>
      <div className="compare-top">
        <div>
          <h2>Compare companies</h2>
          <span className="muted">{selected.length} of 4 selected</span>
        </div>
        <div className="actions">
          {selected.length < 4 && (
            <CompanyPicker
              catalog={catalog}
              selected={selected}
              onToggle={onToggle}
            />
          )}
          {base && onRefresh && (
            <button onClick={onRefresh} disabled={busy}>
              ↻ Refresh
            </button>
          )}
          {!!selected.length && (
            <button onClick={() => onSelect([])}>Clear all</button>
          )}
        </div>
      </div>
      {!!catalog.length &&
        selected
          .filter((s) => !rows.some((r) => r.symbol === s))
          .map((s) => (
            <button key={s} onClick={() => onToggle(s)}>
              {s} unavailable · Remove ×
            </button>
          ))}
      {!comparing && (
        <div className="compare-start">
          <b>
            {base
              ? "Add another company to see differences"
              : "Choose two to four companies"}
          </b>
          <p>Search by name or ticker. The first company sets the baseline.</p>
          <div className="actions">
            {shortcuts.map((symbol) => (
              <button key={symbol} onClick={() => onToggle(symbol)}>
                + {symbol}
              </button>
            ))}
          </div>
        </div>
      )}
      {base && (
        <>
          <div className="compare-tools">
            {comparing && (
              <label>
                Compare against
                <select
                  value={base.symbol}
                  onChange={(e) =>
                    onSelect([
                      e.target.value,
                      ...selected.filter((s) => s !== e.target.value),
                    ])
                  }
                >
                  {rows.map((r) => (
                    <option key={r.symbol}>{r.symbol}</option>
                  ))}
                </select>
              </label>
            )}
            {comparing && (
              <label>
                <input
                  type="checkbox"
                  checked={filter}
                  onChange={(e) => setOnlyDifferences(e.target.checked)}
                />
                Differences only ({count})
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={sources}
                onChange={(e) => setSources(e.target.checked)}
              />
              Show sources & dates
            </label>
          </div>
          <div role="status" className="compare-note">
            {status ||
              (!onRefresh &&
                "Market feed unavailable. Showing saved values.") ||
              (comparing &&
                "Differences from " +
                  base.symbol +
                  " · pp = percentage points")}
          </div>
          <div
            className="tablewrap compare-scroll"
            tabIndex={0}
            role="region"
            aria-label="Company comparison"
          >
            <table
              aria-label="Company metrics"
              style={{
                "--compare-width": 218 + rows.length * 198 + "px",
                "--compare-mobile": 108 + rows.length * 121 + "px",
              }}
            >
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  {rows.map((r, i) => (
                    <th scope="col" key={r.symbol}>
                      <div className="compare-heading">
                        <button
                          className="compare-name"
                          onClick={() => onOpen(r.symbol)}
                          title={r.name}
                        >
                          {r.symbol}
                        </button>
                        <button
                          className="compare-remove"
                          aria-label={"Remove " + r.symbol}
                          onClick={() => onToggle(r.symbol)}
                        >
                          ×
                        </button>
                      </div>
                      <small>{r.name}</small>
                      {comparing && (
                        <span className="compare-caption">
                          {i === 0 ? "Baseline" : "vs " + base.symbol}
                        </span>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              {metrics.map(({ title, items }) => {
                const show = items.filter((item) => !filter || item.different);
                return (
                  show.length > 0 && (
                    <tbody key={title}>
                      <tr className="metric-heading">
                        <th scope="rowgroup" colSpan={rows.length + 1}>
                          <span>{title}</span>
                        </th>
                      </tr>
                      {show.map(({ field, values }) => (
                        <tr key={field} data-field={field}>
                          <th scope="row">
                            {FIELDS[field][0]}
                            {field === "volume" && " (shares)"}
                          </th>
                          {values.map((cell, i) => (
                            <Value
                              key={rows[i].symbol}
                              row={rows[i]}
                              field={field}
                              cell={cell}
                              sources={sources}
                            />
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  )
                );
              })}
            </table>
            {filter && !count && (
              <p className="compare-note">
                No comparable differences found. Turn off “Differences only” to
                see matching and unavailable values.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
