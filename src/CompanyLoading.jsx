import React from "react";
export default function CompanyLoading({
  symbol,
  name,
  message = "Loading company research…",
}) {
  return (
    <section
      className="panel company-loading"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <p className="eyebrow">Company research</p>
      <h2>{name || symbol || "Company"}</h2>
      <p>{message}</p>
      <div
        className="skeleton"
        aria-hidden="true"
        style={{ height: 64, marginBottom: 20 }}
      />
      <div className="skeleton" aria-hidden="true" style={{ height: 220 }} />
      <p className="muted">
        Price history, financial ratios and source details will appear here.
      </p>
    </section>
  );
}
