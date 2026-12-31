import React, { useState } from "react";
import {
  annualHeaders,
  parseAnnualFigures,
  mergeAnnualFigures,
} from "../shared/import.js";
import { download } from "./utils.js";

export default function AnnualImport({ catalog, onChange }) {
  const [pending, setPending] = useState(null);
  const [status, setStatus] = useState("");
  async function read(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    setPending(null);
    setStatus("");
    try {
      if (file.size > 5 * 1024 * 1024) throw Error("File exceeds 5 MB.");
      setPending(parseAnnualFigures(await file.text(), catalog));
    } catch (e) {
      setStatus(e.message);
    }
  }
  function apply() {
    onChange((old) => mergeAnnualFigures(old, pending.updates));
    setStatus(
      "Saved " +
        pending.count +
        " annual records for " +
        pending.symbols +
        " companies in this browser.",
    );
    setPending(null);
  }
  return (
    <section className="panel" aria-label="Annual figures">
      <h2>Annual figures</h2>
      <p>
        Fill gaps in the Ratios tab for several companies at once. Use ₹ crore
        and one row per symbol, reporting basis and fiscal year end (YYYY-MM).
      </p>
      <p className="muted">
        Amounts replace matching manual entries. Blank cells preserve saved
        figures. Statements and published filings take priority. Only matching
        periods appear.
      </p>
      <div className="actions">
        <button
          onClick={() =>
            download(
              "annual-figures.csv",
              annualHeaders.join(",") + "\n",
              "text/csv",
            )
          }
        >
          Download template
        </button>
        <label className="button primary">
          Choose annual CSV
          <input
            hidden
            type="file"
            accept=".csv"
            onChange={read}
            disabled={!catalog.length}
          />
        </label>
      </div>
      {pending && (
        <>
          <p>
            {pending.count} annual records across {pending.symbols} companies
          </p>
          <div className="actions">
            <button className="primary" onClick={apply}>
              Save annual figures
            </button>
            <button onClick={() => setPending(null)}>Cancel</button>
          </div>
        </>
      )}
      {status && <p role="status">{status}</p>}
    </section>
  );
}
