import React from "react";
import { METHODOLOGY } from "../shared/methodology.js";

const lines = METHODOLOGY.split("\n");
const factors = lines.slice(3, 8).map((line) => {
  const separator = line.indexOf(":");
  return [line.slice(0, separator), line.slice(separator + 1).trim()];
});
export default function Methodology() {
  return (
    <div className="methodology">
      <p>{lines[0]}</p>
      <h3>Eligibility rules</h3>
      <ul>
        {lines[1].split(/(?<=\.) /).map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
      <p>
        EPS above ₹10,000 in absolute value requires review of units, company
        mapping, share count and reporting basis. The raw value is retained and
        excluded from EPS screening; this threshold alone does not prove an
        error.
      </p>
      <h3>Factors and formulas</h3>
      <p>{lines[2]}</p>
      <div
        className="tablewrap"
        tabIndex={0}
        aria-label="Scoring factor formulas"
      >
        <table>
          <thead>
            <tr>
              <th>Factor and weight</th>
              <th>Calculation</th>
            </tr>
          </thead>
          <tbody>
            {factors.map(([factor, formula]) => (
              <tr key={factor}>
                <th scope="row">{factor}</th>
                <td>
                  <code>{formula}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Composite and interpretation</h3>
      <p>{lines[8]}</p>
      <h3>Exclusions, benchmarks and freshness</h3>
      {lines.slice(9).map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
