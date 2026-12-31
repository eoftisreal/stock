import { peReconciliation, metricReview } from "../shared/fundamentals.js";
import Methodology from "./Methodology.jsx";
import {
  commitChartSnapshot,
  candlesForContext,
} from "../shared/chart-state.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Area,
  ComposedChart,
  Line,
  Bar,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { FIELDS, sma, rsi } from "../shared/screen.js";
import {
  statementRows,
  explainFundamental,
  computeExecutiveVerdict,
  deriveRatiosFromStatements,
  mergeStockData,
} from "../shared/fundamentals.js";
import {
  api,
  displayMetric,
  metricDetails,
  fmt,
  fmtCompact,
  fmtDelta,
  formatAsOfTime,
} from "./utils.js";

function FinancialTable({ rows, loading = false, error = "", onRetry }) {
  const periods = [
    ...new Set(rows.flatMap((r) => r.history.map((h) => h.period))),
  ];
  if (!rows.length && loading)
    return (
      <div className="empty" role="status">
        Loading financial statement…
      </div>
    );
  if (!rows.length && error)
    return (
      <div className="notice error">
        <span>{error}</span>
        {onRetry && <button onClick={onRetry}>Retry statement</button>}
      </div>
    );
  return rows.length ? (
    <div className="tablewrap">
      {error && (
        <div className="notice error">
          <span>{error} Showing the last loaded statement.</span>
          {onRetry && <button onClick={onRetry}>Retry statement</button>}
        </div>
      )}
      <table className="density-compact">
        <thead>
          <tr>
            <th>Particulars · ₹ Cr</th>
            {periods.map((p) => (
              <th key={p}>{p}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>{r.label.replaceAll("_", " ")}</td>
              {periods.map((p) => (
                <td className="num-cell" key={p}>
                  {fmt(r.history.find((h) => h.period === p)?.value)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <div className="empty">
      No statement data available for this selection.
      {onRetry && <button onClick={onRetry}>Retry statement</button>}
    </div>
  );
}

const CORE_RATIO_KEYS = [
  "pe",
  "pb",
  "roe",
  "roce",
  "opm",
  "debtEquity",
  "dividendYield",
  "salesGrowth",
  "profitGrowth",
  "eps",
  "promoterHolding",
];

const CHART_RANGES = [
  [5, "5D"],
  [30, "1M"],
  [90, "3M"],
  [180, "6M"],
  [365, "1Y"],
  [1825, "5Y"],
  [3653, "10Y"],
  [5479, "15Y"],
  [7305, "20Y"],
];

export default function Company({
  stock,
  peers = [],
  mode = "guided",
  onToggleMode,
  onSelectCompany,
  onBack,
  backLabel,
  compared,
  comparisonFull,
  onCompare,
  watched,
  onWatch,
  notes,
  onNote,
  onRatios,
  onQuote,
}) {
  const [quoteError, setQuoteError] = useState("");
  const [days, setDays] = useState(365),
    [unit, setUnit] = useState("days"),
    [basis, setBasis] = useState("consolidated"),
    [period, setPeriod] = useState("yearly"),
    [chartSnapshot, setChartSnapshot] = useState({
      context: null,
      candles: [],
    }),
    [chartError, setChartError] = useState(""),
    [chartBusy, setChartBusy] = useState(false),
    [ratiosPayload, setRatiosPayload] = useState(null),
    [incomePayload, setIncomePayload] = useState(null),
    [balancePayload, setBalancePayload] = useState(null),
    [cashFlowPayload, setCashFlowPayload] = useState(null),
    [error, setError] = useState(""),
    [dataWarning, setDataWarning] = useState(""),
    [busy, setBusy] = useState(true),
    [profile, setProfile] = useState(null),
    [activeSection, setActiveSection] = useState(() => {
      const hash = window.location.hash.slice(1);
      return [
        "stock-overview",
        "stock-fundamentals",
        "stock-analysis",
        "stock-financials",
        "stock-peers",
        "stock-notes",
      ].includes(hash)
        ? hash
        : "stock-overview";
    }),
    [statementState, setStatementState] = useState({}),
    [retry, setRetry] = useState(0);
  const chartContext = `${stock.symbol}:${days}:${unit}`;
  const activeChartContext = useRef(chartContext);
  activeChartContext.current = chartContext;
  const statementContext = useRef(null);
  const statementRequests = useRef({});
  const lastChart = useRef(null);

  useEffect(() => {
    document.body.classList.add("stock-detail-view");
    return () => document.body.classList.remove("stock-detail-view");
  }, []);

  useEffect(() => {
    const validSections = new Set([
      "stock-overview",
      "stock-fundamentals",
      "stock-analysis",
      "stock-financials",
      "stock-peers",
      "stock-notes",
    ]);
    const onHashChange = () => {
      const hash = window.location.hash.slice(1);
      if (validSections.has(hash)) setActiveSection(hash);
      else if (!hash) setActiveSection("stock-overview");
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  function updateProfile(data) {
    setProfile((previous) => {
      const next = mergeStockData(previous, data);
      if (data.company_profile && !data.company_profile_source) {
        delete next.company_profile_source;
        delete next.company_profile_url;
      }
      return next;
    });
  }

  async function fetchStatement(section, signal, refresh = false) {
    setStatementState((s) => ({
      ...s,
      [section]: { loading: true, error: "" },
    }));
    try {
      const x = await api(
        `/api/fundamentals/${encodeURIComponent(stock.symbol)}/${section}?basis=${basis}&period=${period}${refresh ? "&refresh=1" : ""}`,
        signal,
      );
      if (!signal.aborted) {
        const hasData =
          ["full_statement", "income_statement", "cash_flow"].some((key) =>
            statementRows(x.data, key).some((row) =>
              row.history.some((h) => h.value != null),
            ),
          ) ||
          (Array.isArray(x.data?.history) && x.data.history.length > 0);
        if (hasData) {
          if (section === "income-statement") setIncomePayload(x.data);
          if (section === "balance-sheet") setBalancePayload(x.data);
          if (section === "cash-flow") setCashFlowPayload(x.data);
        }
        setStatementState((s) => ({
          ...s,
          [section]: {
            loading: false,
            error: hasData
              ? ""
              : "No statement data was returned for this selection.",
          },
        }));
      }
      return x;
    } catch (e) {
      if (!signal.aborted)
        setStatementState((s) => ({
          ...s,
          [section]: { loading: false, error: e.message },
        }));
      throw e;
    }
  }

  // Fetch live quote if not recently fetched or on retry
  useEffect(() => {
    const c = new AbortController();
    setQuoteError("");
    api("/api/quotes?symbols=" + encodeURIComponent(stock.symbol), c.signal)
      .then((x) => {
        const quote = x.rows.find((row) => row.symbol === stock.symbol);
        if (quote) onQuote(stock.symbol, quote);
        else if (stock.price == null)
          setQuoteError("No quote was returned for this company.");
      })
      .catch((e) => {
        if (!c.signal.aborted && stock.price == null) setQuoteError(e.message);
      });
    return () => c.abort();
  }, [stock.symbol, retry]);

  // Fetch historical candles
  useEffect(() => {
    const c = new AbortController();
    const context = `${stock.symbol}:${days}:${unit}`;
    if (lastChart.current?.context !== context)
      setChartSnapshot({ context, candles: [] });
    setChartError("");
    setChartBusy(true);
    api(
      `/api/history/${encodeURIComponent(stock.symbol)}?days=${days}&unit=${unit}`,
      c.signal,
    )
      .then((x) => {
        if (c.signal.aborted) return;
        if (
          !x.candles.length &&
          lastChart.current?.context === context &&
          lastChart.current.candles.length
        ) {
          setChartError(
            "No updated candles were returned. Showing the last loaded chart.",
          );
          setChartSnapshot({ context, candles: lastChart.current.candles });
        } else {
          setChartSnapshot((previous) =>
            commitChartSnapshot(
              previous,
              context,
              activeChartContext.current,
              x.candles,
            ),
          );
          if (x.candles.length)
            lastChart.current = { context, candles: x.candles };
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setChartError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setChartBusy(false);
      });
    return () => c.abort();
  }, [stock.symbol, days, unit, retry]);

  // Fetch profile, key-ratios, income-statement, and balance-sheet IN PARALLEL on mount
  // so P/E, ROE, ROCE, OPM, Sales Growth, Profit Growth, D/E, and EPS populate immediately!
  useEffect(() => {
    const c = new AbortController();
    setBusy(true);
    setError("");
    setDataWarning("");
    const context = `${stock.symbol}:${basis}:${period}`;
    if (statementContext.current !== context) {
      setIncomePayload(null);
      setBalancePayload(null);
      setCashFlowPayload(null);
      setStatementState({});
      statementContext.current = context;
    }

    const sym = encodeURIComponent(stock.symbol);
    Promise.allSettled([
      api(
        `/api/fundamentals/${sym}/key-ratios?basis=${basis}&period=${period}${retry ? "&refresh=1" : ""}`,
        c.signal,
      ).then((x) => {
        if (!c.signal.aborted) {
          setRatiosPayload(x.data);
          setDataWarning(x.warning || "");
          if (x.ratios)
            onRatios(stock.symbol, {
              ...Object.fromEntries(
                Object.entries(x.ratios).filter(([, v]) => v != null),
              ),
              ratioRetrievedAt: x.retrievedAt,
            });
        }
        return x;
      }),
      api(
        `/api/fundamentals/${sym}/profile?basis=${basis}${retry ? "&refresh=1" : ""}`,
        c.signal,
      ).then((x) => {
        if (!c.signal.aborted && x.data) updateProfile(x.data);
        return x;
      }),
      fetchStatement("income-statement", c.signal, retry > 0),
      fetchStatement("balance-sheet", c.signal, retry > 0),
    ]).then(([krRes, profRes, incRes, balRes]) => {
      if (c.signal.aborted) return;

      const krData = krRes.status === "fulfilled" ? krRes.value : null;
      const profData =
        profRes.status === "fulfilled" ? profRes.value?.data : null;
      const incData = incRes.status === "fulfilled" ? incRes.value?.data : null;
      const balData = balRes.status === "fulfilled" ? balRes.value?.data : null;

      if (profData) updateProfile(profData);
      if (krData?.data) setRatiosPayload(krData.data);

      if (krRes.status === "rejected") {
        setError(krRes.reason?.message || "Could not load key ratios.");
      }

      const baseRatios = Object.fromEntries(
        Object.entries(krData?.ratios || {}).filter(([, v]) => v != null),
      );
      const derived = deriveRatiosFromStatements({
        stock: { ...stock, ...baseRatios },
        profile: profData,
        incomePayload: incData,
        balancePayload: balData,
      });

      if (
        Object.keys(baseRatios).length > 0 ||
        Object.keys(derived).length > 0
      ) {
        onRatios(stock.symbol, {
          ...derived,
          ...baseRatios,
          ratioRetrievedAt:
            krData?.retrievedAt ||
            stock.ratioRetrievedAt ||
            new Date().toISOString(),
        });
      }
      setBusy(false);
    });

    return () => {
      c.abort();
      Object.values(statementRequests.current).forEach((request) =>
        request.abort(),
      );
      statementRequests.current = {};
    };
  }, [stock.symbol, basis, period, retry]);

  // Lazy fetch cash-flow statement when opened or in Pro mode
  function loadStatement(section) {
    statementRequests.current[section]?.abort();
    const c = new AbortController();
    statementRequests.current[section] = c;
    fetchStatement(section, c.signal, true).catch(() => {});
  }

  useEffect(() => {
    if (mode === "pro") {
      loadStatement("cash-flow");
    }
  }, [stock.symbol, mode, basis, period, retry]);

  // Live merged stock object with immediate statement-derived fallback
  const enrichedStock = useMemo(() => {
    const derived = deriveRatiosFromStatements({
      stock,
      profile,
      incomePayload,
      balancePayload,
    });
    const out = { ...stock };
    for (const [k, v] of Object.entries(derived)) {
      if (out[k] == null && v != null) out[k] = v;
    }
    return out;
  }, [stock, profile, incomePayload, balancePayload]);

  const candles = candlesForContext(chartSnapshot, chartContext);
  const closes = candles.map((c) => c.close),
    ma20 = sma(closes, 20),
    ma50 = sma(closes, 50);

  const chart = candles.map((c, i) => ({
    ...c,
    date: c.timestamp.slice(0, 10),
    sma20: ma20[i],
    sma50: ma50[i],
  }));

  const windowReturnPct = useMemo(() => {
    if (closes.length < 2) return null;
    const first = closes[0];
    const last = closes[closes.length - 1];
    if (!first || first <= 0) return null;
    return ((last - first) / first) * 100;
  }, [closes]);

  const verdict = useMemo(
    () => computeExecutiveVerdict(enrichedStock, ratiosPayload),
    [enrichedStock, ratiosPayload],
  );

  const sectorBenchmarkMap = useMemo(() => {
    const m = {};
    if (Array.isArray(ratiosPayload)) {
      const nameToKey = {
        "P/E": "pe",
        "P/B": "pb",
        ROE: "roe",
        ROCE: "roce",
      };
      for (const r of ratiosPayload) {
        const k = nameToKey[r.name];
        if (k) m[k] = r.sector_value;
      }
    }
    return m;
  }, [ratiosPayload]);

  const explainedRatios = useMemo(
    () =>
      CORE_RATIO_KEYS.map((k) => {
        const item = explainFundamental(
          k,
          enrichedStock[k],
          sectorBenchmarkMap[k],
        );
        const provenance = displayMetric(enrichedStock, k);
        item.source = `${provenance.source} · ${provenance.period} · ${provenance.basis}`;
        if (provenance.state !== "valid") {
          item.status = "neutral";
          item.statusLabel = provenance.state;
          item.narrative =
            provenance.state === "review-required" && k === "eps"
              ? "Unusual reported EPS: company mapping, INR per-share units, share denominator and reporting basis require review. The raw provider figure is retained; it is excluded from EPS screening and must not be treated as a verified per-share earning."
              : provenance.state === "unsuitable"
                ? "Unusual return ratio: inspect equity/capital denominators. The raw figure is retained and excluded from ordinary scoring."
                : "This input is unavailable or unsuitable for this instrument.";
        }
        if (enrichedStock[k + "Source"]) {
          item.source = provenance.source;
          if (enrichedStock[k + "AsOf"])
            item.source += ` · as of ${enrichedStock[k + "AsOf"]}`;
          if (enrichedStock[k + "Basis"])
            item.source += ` · ${enrichedStock[k + "Basis"]}`;
          item.sourceUrl = provenance.url;
        }
        return item;
      }),
    [enrichedStock, sectorBenchmarkMap],
  );

  const availableRatios = explainedRatios.filter(
    (item) => item.value != null,
  ).length;

  const incomeRows = statementRows(
    incomePayload,
    Array.isArray(incomePayload?.full_statement) &&
      incomePayload.full_statement.length
      ? "full_statement"
      : "income_statement",
  );

  let balanceRows = statementRows(
    balancePayload,
    Array.isArray(balancePayload?.full_statement) &&
      balancePayload.full_statement.length
      ? "full_statement"
      : "full_statement",
  );
  if (!balanceRows.length && Array.isArray(balancePayload?.history)) {
    balanceRows = ["total_asset", "total_liability"].map((k) => ({
      label: k,
      history: balancePayload.history.map((h) => ({
        period: h.period,
        value: h[k],
      })),
    }));
  }

  const cashFlowRows = statementRows(
    cashFlowPayload,
    Array.isArray(cashFlowPayload?.full_statement) &&
      cashFlowPayload.full_statement.length
      ? "full_statement"
      : "cash_flow",
  );

  const importedRows = enrichedStock.financials?.length
    ? [
        "sales",
        "operatingProfit",
        "netProfit",
        "assets",
        "liabilities",
        "equity",
        "operatingCashFlow",
        "investingCashFlow",
        "financingCashFlow",
      ].map((k) => ({
        label: k,
        history: enrichedStock.financials.map((f) => ({
          period: f.period,
          value: f[k],
        })),
      }))
    : [];

  const priceDeltaAbs =
    enrichedStock.price != null && enrichedStock.previousClose != null
      ? enrichedStock.price - enrichedStock.previousClose
      : null;
  const rangeLabel =
    CHART_RANGES.find(([value]) => value === days)?.[1] || `${days}D`;
  const chartTone =
    windowReturnPct != null && windowReturnPct < 0 ? "negative" : "positive";
  const pricePosition = (low, high) =>
    Number.isFinite(low) &&
    Number.isFinite(high) &&
    high > low &&
    Number.isFinite(enrichedStock.price)
      ? Math.max(
          0,
          Math.min(100, ((enrichedStock.price - low) / (high - low)) * 100),
        )
      : null;

  return (
    <div className="stock-page">
      <div className="sectionhead stock-topbar">
        <button className="back" onClick={onBack} style={{ margin: 0 }}>
          ← {backLabel}{" "}
          <span className="stock-breadcrumb">/ {enrichedStock.symbol}</span>
        </button>
        <div className="actions">
          <span className="provenance-pill ok">
            <i />
            Latest trade:{" "}
            {formatAsOfTime(enrichedStock.quoteTime) || "time unavailable"}
            {" · "}Retrieved:{" "}
            {formatAsOfTime(enrichedStock.quoteRetrievedAt) ||
              "time unavailable"}
          </span>
          <button
            onClick={onCompare}
            aria-pressed={compared}
            disabled={!compared && comparisonFull}
          >
            {compared
              ? "✓ In comparison"
              : comparisonFull
                ? "Comparison full"
                : "+ Compare"}
          </button>
          <button
            className={`stock-watch-button ${watched ? "is-watched" : ""}`}
            onClick={onWatch}
            aria-pressed={watched}
          >
            {watched ? "★ In Watchlist" : "☆ Add to Watchlist"}
          </button>
        </div>
      </div>

      {/* Company identity, live price and chart share a single card. */}
      <section
        id="stock-chart"
        className={`panel company-chart-panel stock-chart-card chart-${chartTone}`}
        aria-label="Company price summary and stock chart"
      >
        <div
          className="company-hero stock-card-heading"
          aria-label="Company Price Summary"
        >
          <div className="company-hero-top">
            <div className="stock-identity">
              <div className="stock-monogram" aria-hidden="true">
                {enrichedStock.symbol.slice(0, 2)}
              </div>
              <div>
                <p className="eyebrow">
                  NSE · {enrichedStock.symbol} ·{" "}
                  {profile?.sector || enrichedStock.sector || "Equity"}
                </p>
                <div className="stock-title-row">
                  <h1>{enrichedStock.name}</h1>
                  {profile?.company_profile && (
                    <details
                      className="stock-company-info"
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.currentTarget.open = false;
                          e.currentTarget.querySelector("summary")?.focus();
                        }
                      }}
                    >
                      <summary
                        aria-label={`About ${enrichedStock.name}`}
                        title="Company description"
                      >
                        <svg
                          width="18"
                          height="18"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          aria-hidden="true"
                        >
                          <circle cx="12" cy="12" r="9" />
                          <path d="M12 11v6" />
                          <circle
                            cx="12"
                            cy="7.5"
                            r=".8"
                            fill="currentColor"
                            stroke="none"
                          />
                        </svg>
                      </summary>
                      <div className="stock-company-info-panel">
                        <h3>About {enrichedStock.name}</h3>
                        <p className="description">{profile.company_profile}</p>
                      </div>
                    </details>
                  )}
                </div>
                <p className="muted tiny" style={{ margin: 0 }}>
                  ISIN {enrichedStock.key?.split("|")[1]}
                  {enrichedStock.source
                    ? ` · Supplemental Data: ${enrichedStock.source} (as of ${enrichedStock.asOf})`
                    : ""}
                </p>
              </div>
            </div>
            <div className="stock-price-block">
              <div className="price-hero-line">
                <strong className="bigprice">
                  {enrichedStock.price != null
                    ? `₹${fmt(enrichedStock.price)}`
                    : "₹—"}
                </strong>
                {enrichedStock.change != null && (
                  <span
                    className={`delta-pill ${enrichedStock.change >= 0 ? "positive" : "negative"}`}
                  >
                    {priceDeltaAbs != null
                      ? `${priceDeltaAbs >= 0 ? "+" : ""}₹${fmt(priceDeltaAbs)} `
                      : ""}
                    ({fmtDelta(enrichedStock.change)}) reported session
                  </span>
                )}
              </div>
              <p className="muted tiny" style={{ margin: "6px 0 0" }}>
                Previous Close: ₹{fmt(enrichedStock.previousClose)} · Open: ₹
                {fmt(enrichedStock.open)}
              </p>
            </div>
          </div>
        </div>

        {quoteError && <div className="notice error">Quote: {quoteError}</div>}

        {/* Price & Volume Chart with Dynamic Window Picker */}
        <div
          className="stock-chart-body"
          aria-label="Stock price and volume chart"
        >
          <div className="sectionhead">
            <div>
              <p className="eyebrow">PRICE & VOLUME</p>
              <h2>
                Price chart{" "}
                {windowReturnPct != null && (
                  <span
                    className={`delta-pill ${windowReturnPct >= 0 ? "positive" : "negative"}`}
                    style={{ marginLeft: 8 }}
                  >
                    {fmtDelta(windowReturnPct)}{" "}
                    <span className="stock-window-label">
                      past {rangeLabel}
                    </span>
                  </span>
                )}
              </h2>
            </div>
          </div>
          {chartError && chart.length > 0 && (
            <div className="notice error">
              <span>{chartError}</span>
              <button onClick={() => setRetry((r) => r + 1)}>
                Retry chart
              </button>
            </div>
          )}
          {chartError && !chart.length ? (
            <div className="notice error">
              <span>{chartError}</span>
              <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
            </div>
          ) : chartBusy && !chart.length ? (
            <div
              className="skeleton company-chart-placeholder"
              style={{ width: "100%", marginTop: 16 }}
            />
          ) : chart.length ? (
            <div className="chart">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chart}>
                  <defs>
                    <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor="var(--stock-chart-color)"
                        stopOpacity=".16"
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--stock-chart-color)"
                        stopOpacity="0"
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    stroke="var(--line-subtle)"
                    vertical={false}
                    strokeDasharray="3 6"
                  />
                  <XAxis
                    dataKey="date"
                    minTickGap={65}
                    tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
                    axisLine={{ stroke: "var(--line)" }}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="price"
                    domain={["auto", "auto"]}
                    orientation="right"
                    tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
                    axisLine={{ stroke: "var(--line)" }}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="volume"
                    orientation="right"
                    hide
                    domain={[0, (max) => max * 5]}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--panel-bg)",
                      border: "1px solid var(--line)",
                      borderRadius: 10,
                      color: "var(--text-primary)",
                    }}
                    labelStyle={{ color: "var(--text-secondary)" }}
                    formatter={(v, k) => [fmt(v), k]}
                  />
                  <Bar yAxisId="volume" dataKey="volume" fill="#cbd5e1" />
                  <Area
                    yAxisId="price"
                    dataKey="close"
                    stroke="var(--stock-chart-color)"
                    fill="url(#priceFill)"
                    strokeWidth={2.5}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="price"
                    dataKey="sma20"
                    stroke="#d97706"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="price"
                    dataKey="sma50"
                    stroke="#7c3aed"
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="empty">No historical candles returned.</div>
          )}
          <div
            className="stock-range-controls"
            aria-label="Chart range and interval"
          >
            <div
              className="stock-range-buttons"
              role="group"
              aria-label="Chart date range"
            >
              {CHART_RANGES.map(([v, l]) => (
                <button
                  className={
                    days === v ? "range-button active" : "range-button"
                  }
                  aria-pressed={days === v}
                  key={v}
                  onClick={() => setDays(v)}
                >
                  {l}
                </button>
              ))}
            </div>
            <select
              aria-label="Candle interval"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
            >
              <option value="days">Daily</option>
              <option value="weeks">Weekly</option>
              <option value="months">Monthly</option>
            </select>
          </div>
          <div className="chartfoot" role="status" aria-live="polite">
            <span>
              Close · <b style={{ color: "#d97706" }}>SMA 20</b> ·{" "}
              <b style={{ color: "#7c3aed" }}>SMA 50</b>
            </span>
            <span>
              RSI (14): {fmt(rsi(closes))} · {candles.length} {unit} candles
            </span>
            {candles.length > 0 && (
              <span>
                Available history: {candles[0].timestamp.slice(0, 10)} to{" "}
                {candles[candles.length - 1].timestamp.slice(0, 10)}. Coverage
                depends on the listing date and published data.
              </span>
            )}
          </div>
        </div>
      </section>

      <nav className="stock-section-nav" aria-label="Stock page sections">
        {[
          ["stock-overview", "Overview"],
          ["stock-fundamentals", "Fundamentals"],
          ["stock-analysis", "Analysis"],
          ["stock-financials", "Financials"],
          ...(peers.length > 1 ? [["stock-peers", "Peers"]] : []),
          ["stock-notes", "Notes"],
        ].map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            className={activeSection === id ? "active" : ""}
            aria-current={activeSection === id ? "location" : undefined}
            onClick={() => setActiveSection(id)}
          >
            {label}
          </a>
        ))}
      </nav>

      <section
        id="stock-overview"
        className="panel stock-performance"
        aria-label="Stock performance"
      >
        <div className="sectionhead">
          <h2>Performance</h2>
          <span className="stock-section-hint">Market snapshot</span>
        </div>
        <div className="stock-range-grid">
          {[
            ["Today's range", enrichedStock.low, enrichedStock.high],
            ["52-week range", enrichedStock.low52, enrichedStock.high52],
          ].map(([label, low, high]) => {
            const position = pricePosition(low, high);
            return (
              <div
                className="stock-performance-range"
                data-range={label === "52-week range" ? "year" : "day"}
                key={label}
              >
                <span className="stock-section-hint">{label}</span>
                <div className="stock-range-values">
                  <strong>{fmtCompact(low, "price")}</strong>
                  <strong>{fmtCompact(high, "price")}</strong>
                </div>
                <div
                  className="stock-range-track"
                  role="img"
                  aria-label={`${label}: low ${fmt(low)}, high ${fmt(high)}${position != null ? `, current price ${fmt(enrichedStock.price)}` : ", current position unavailable"}`}
                >
                  {position != null && (
                    <span
                      className="stock-range-marker"
                      style={{ left: `${position}%` }}
                    />
                  )}
                </div>
                <div className="stock-range-captions">
                  <span>Low</span>
                  <span>High</span>
                </div>
              </div>
            );
          })}
        </div>
        <div className="hero-submetrics">
          <div>
            <span>Open</span>
            <strong>{fmtCompact(enrichedStock.open, "price")}</strong>
          </div>
          <div>
            <span>Previous close</span>
            <strong>{fmtCompact(enrichedStock.previousClose, "price")}</strong>
          </div>
          <div>
            <span>Traded volume</span>
            <strong>{fmtCompact(enrichedStock.volume, "volume")}</strong>
          </div>
          <div>
            <span>Valuation & returns</span>
            <strong>
              P/E {fmtCompact(enrichedStock.pe, "pe")} · ROE{" "}
              {fmtCompact(enrichedStock.roe, "roe")}
            </strong>
          </div>
        </div>
      </section>

      {/* Plain-English Fundamental Ratio Translators (Guided View) vs. Comparative Matrix (Pro View) */}
      <section id="stock-fundamentals" className="panel stock-fundamentals">
        <div className="stock-fundamentals-summary">
          <div className="sectionhead">
            <h2>Fundamentals</h2>
            <span className="stock-section-hint">Key company numbers</span>
          </div>
          <div className="stock-fundamental-grid">
            {[
              ["Market cap", "marketCap"],
              ["P/E ratio", "pe"],
              ["P/B ratio", "pb"],
              ["ROE", "roe"],
              ["ROCE", "roce"],
              ["EPS", "eps"],
              ["Dividend yield", "dividendYield"],
              ["Debt to equity", "debtEquity"],
            ].map(([label, key]) => (
              <div
                key={key}
                title={
                  enrichedStock[key + "Source"]
                    ? metricDetails(enrichedStock, key)
                    : FIELDS[key][0]
                }
              >
                <span>{label}</span>
                <strong>{fmtCompact(enrichedStock[key], key)}</strong>
                {key === "eps" && Math.abs(enrichedStock.eps) > 10000 && (
                  <small className="metric-review">
                    Review required · reported EPS
                  </small>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="sectionhead">
          <div>
            <p className="eyebrow">
              Financial ratios explained ·{" "}
              {mode === "guided"
                ? "Metric definitions and source details"
                : "ANALYST RATIO MATRIX"}
            </p>
            <h2>Valuation, Profitability, Leverage & Efficiency</h2>
          </div>
          <div className="actions">
            <span className="signal-pill">
              {availableRatios} / {CORE_RATIO_KEYS.length} ratios available
            </span>
            <button disabled={busy} onClick={() => setRetry((r) => r + 1)}>
              {busy ? "Loading company data…" : "Refresh company data"}
            </button>
            {onToggleMode && (
              <button
                onClick={() =>
                  onToggleMode(mode === "guided" ? "pro" : "guided")
                }
              >
                Switch to{" "}
                {mode === "guided"
                  ? "Pro Analyst Matrix"
                  : "Financial ratios explained"}
              </button>
            )}
          </div>
        </div>

        {busy && <div className="skeleton" style={{ height: 120 }} />}
        {error && (
          <div className="notice error">
            <span>{error}</span>
            <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
          </div>
        )}
        {dataWarning && <p className="notice">{dataWarning}</p>}
        {!busy && availableRatios < CORE_RATIO_KEYS.length && (
          <p className="muted tiny">
            Some ratios are not published for this instrument. Showing available
            company data and statement calculations; coverage can be limited for
            funds and recently listed stocks.
          </p>
        )}

        <p className="muted tiny">{peReconciliation(enrichedStock)}</p>
        {metricReview(enrichedStock, "eps") && (
          <aside className="notice" role="note">
            <div>
              <strong>Reported EPS requires review.</strong>
              <p>{metricReview(enrichedStock, "eps").reason}</p>
              {metricReview(enrichedStock, "eps").evidenceUrl && (
                <a
                  href={metricReview(enrichedStock, "eps").evidenceUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Company filing · notes 3 and 7
                </a>
              )}
            </div>
          </aside>
        )}
        <p className="muted tiny">
          Sector benchmarks are provider-reported. Population, sample size,
          calculation method and observation date are not disclosed; they are
          not independently reproducible peer statistics.
        </p>
        {mode === "guided" ? (
          <div className="ratio-cards-grid">
            {explainedRatios.map((item) => (
              <div className="ratio-card" key={item.key} title={item.tooltip}>
                <div>
                  <div className="ratio-card-top">
                    <span className="signal-pill">{item.category}</span>
                    <span className={`signal-pill ${item.status}`}>
                      {item.statusLabel}
                    </span>
                  </div>
                  <h3 style={{ marginTop: 10 }}>{item.plainLabel}</h3>
                  <div className="ratio-value">
                    {item.value != null
                      ? `${fmt(item.value)}${item.unit}`
                      : "—"}
                  </div>
                </div>
                <p className="ratio-narrative">“{item.narrative}”</p>
                <div className="ratio-meta">
                  <details>
                    <summary>Period, basis and retrieval details</summary>
                    <p>{metricDetails(enrichedStock, item.key)}</p>
                  </details>
                  {item.sectorComparison && (
                    <span>
                      <b>Benchmark:</b> {item.sectorComparison}
                    </span>
                  )}
                  <span>
                    <b>Source:</b>{" "}
                    {item.sourceUrl ? (
                      <a href={item.sourceUrl} target="_blank" rel="noreferrer">
                        {item.source}
                      </a>
                    ) : (
                      item.source
                    )}
                  </span>
                  <span>
                    <b>Formula:</b> {item.formula}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="tablewrap">
            <table className="density-compact">
              <thead>
                <tr>
                  <th>Ratio & Plain-English Meaning</th>
                  <th>Category</th>
                  <th>Company Value</th>
                  <th>Sector Benchmark</th>
                  <th>Status</th>
                  <th>Accounting Formula</th>
                </tr>
              </thead>
              <tbody>
                {explainedRatios.map((item) => (
                  <tr key={item.key}>
                    <td style={{ textAlign: "left" }}>
                      <b>{item.technicalLabel}</b>
                      <small className="muted" style={{ display: "block" }}>
                        {item.plainLabel}
                      </small>
                    </td>
                    <td style={{ textAlign: "left" }}>{item.category}</td>
                    <td className="num-cell" title={`Source: ${item.source}`}>
                      {item.value != null
                        ? `${fmt(item.value)}${item.unit}`
                        : "—"}
                    </td>
                    <td className="num-cell">
                      {item.sectorMedian != null
                        ? `${fmt(item.sectorMedian)}${item.unit}`
                        : "—"}
                    </td>
                    <td style={{ textAlign: "left" }}>
                      <span className={`signal-pill ${item.status}`}>
                        {item.statusLabel}
                      </span>
                    </td>
                    <td style={{ textAlign: "left" }} className="muted tiny">
                      {item.formula}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {peers.length <= 1 && (
        <p>No companies with a matching recorded sector are available.</p>
      )}
      {/* Contextual Peer Comparison Strip */}
      {peers.length > 1 && (
        <section id="stock-peers" aria-label="Sector Peer Comparison">
          <p className="eyebrow">Companies with the same recorded sector</p>
          <p className="muted tiny">
            Catalogue/imported sector: {stock.sector}. Up to four companies;
            this is a sector grouping, not a verified industry classification.
          </p>
          <div className="peer-strip">
            {peers.map((p) => {
              const isCurrent = p.symbol === enrichedStock.symbol;
              return (
                <button
                  key={p.symbol}
                  className={`peer-card ${isCurrent ? "current" : ""}`}
                  onClick={() => !isCurrent && onSelectCompany?.(p.symbol)}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      width: "100%",
                    }}
                  >
                    <b>{p.symbol}</b>
                    {p.change != null ? (
                      <span
                        className={`delta-pill ${p.change >= 0 ? "positive" : "negative"}`}
                      >
                        {fmtDelta(p.change)}
                      </span>
                    ) : (
                      <span className="muted tiny">—</span>
                    )}
                  </div>
                  <span
                    className="muted tiny"
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      maxWidth: "100%",
                    }}
                  >
                    {p.name}
                  </span>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      width: "100%",
                      fontSize: 12,
                      marginTop: 4,
                    }}
                  >
                    <span>₹{fmt(p.price)}</span>
                    <span className="muted">
                      P/E {p.pe != null ? `${fmt(p.pe)}` : "—"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Layer 1: Executive Verdict Card & Multi-Factor Health Scorecard */}
      <section
        id="stock-analysis"
        className="verdict-card"
        aria-label="Executive Verdict Scorecard"
      >
        <div className="verdict-top">
          <div style={{ maxWidth: 720 }}>
            <p className="eyebrow">Research summary</p>
            <h2>
              {enrichedStock.name} ({enrichedStock.symbol}) Conviction Profile
            </h2>
            <p className="muted" style={{ margin: "6px 0 0" }}>
              {verdict.summary}
            </p>
          </div>
          <div className="verdict-score-box">
            <div>
              <span className="eyebrow" style={{ display: "block" }}>
                VERDICT SCORE
              </span>
              <span className="score-number">{verdict.composite ?? "—"}</span>
              <small className="muted"> / 100</small>
            </div>
            <span className={`signal-pill ${verdict.verdictTone}`}>
              ● {verdict.verdictLabel}
            </span>
          </div>
        </div>

        <div className="verdict-pillars">
          <div className="pillar-box">
            <span>Primary Conviction Driver</span>
            <strong>
              <i
                className={`dot ${verdict.composite == null ? "neutral" : "strong"}`}
                aria-hidden="true"
              />{" "}
              {verdict.primaryDriver}
            </strong>
          </div>
          <div className="pillar-box">
            <span>Primary Risk / Watch Flag</span>
            <strong>🟠 {verdict.primaryRisk}</strong>
          </div>
          <div className="pillar-box">
            <span>Input completeness</span>
            <strong>🔵 {verdict.confidence}</strong>
          </div>
        </div>

        {verdict.composite == null && (
          <dl className="input-issues">
            {Object.entries(verdict.inputIssues).map(([category, fields]) => (
              <React.Fragment key={category}>
                <dt>
                  {
                    {
                      missing: "Missing data",
                      invalid: "Invalid data",
                      notApplicable: "Metrics not applicable",
                      review: "Inputs requiring review",
                    }[category]
                  }
                </dt>
                <dd>
                  {fields.length
                    ? fields.map((key) => FIELDS[key]?.[0] || key).join(", ")
                    : "None"}
                </dd>
              </React.Fragment>
            ))}
          </dl>
        )}
        <p className="eyebrow">5-FACTOR WEIGHTED SCORE BREAKDOWN (0 – 100)</p>
        <div className="factor-bars">
          {verdict.factors.map((f) => (
            <div className="factor-row" key={f.label}>
              <span>{f.label}</span>
              <div className="factor-track">
                <div
                  className={`factor-fill ${f.status}`}
                  style={{ width: `${f.score ?? 0}%` }}
                />
              </div>
              <strong style={{ textAlign: "right" }}>
                {f.score ?? "—"} / 100
              </strong>
            </div>
          ))}
        </div>

        <details>
          <summary>Scoring methodology · {verdict.methodologyVersion}</summary>
          <Methodology />
        </details>
        <details>
          <summary>Input checklist and supporting findings</summary>
          <p className="eyebrow">8-POINT DECISION SNAPSHOT CHECKLIST</p>
          <div className="checklist-grid">
            {verdict.checklist.map((item) => (
              <div className="checklist-item" key={item.label}>
                <span>
                  <i className={`dot ${item.status}`} />
                  {item.label}
                </span>
                <strong>{item.detail}</strong>
              </div>
            ))}
          </div>

          <div className="pros-cons-grid">
            <div className="pros-box">
              <h4>✓ Plain-English Strengths (Pros)</h4>
              <ul>
                {verdict.pros.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </div>
            <div className="cons-box">
              <h4>⚠ Watchouts & Risk Factors (Cons)</h4>
              <ul>
                {verdict.cons.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          </div>
        </details>
        <p className="muted tiny" style={{ marginTop: 14, marginBottom: 0 }}>
          Provenance: See each metric’s source, accounting basis and period
          above. Checklist uses loaded ratios & statements (
          {enrichedStock.ratioRetrievedAt || "loaded"}) and imported filings (
          {enrichedStock.source
            ? `${enrichedStock.source}, as of ${enrichedStock.asOf}`
            : "none"}
          ). Checklist items are rule-generated for research orientation, not
          investment advice.
        </p>
      </section>

      {/* Layer 2: On-Demand Expandable Financial Statement Accordions */}
      <section id="stock-financials" aria-label="Financial statements">
        <div className="sectionhead">
          <div>
            <p className="eyebrow">Financial statements</p>
            <h2>Expandable Financial Statements</h2>
          </div>
          <div className="actions">
            <select
              aria-label="Statement basis"
              value={basis}
              onChange={(e) => setBasis(e.target.value)}
            >
              <option value="consolidated">Consolidated Filings</option>
              <option value="standalone">Standalone Filings</option>
            </select>
            <select
              aria-label="Reporting period"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            >
              <option value="yearly">Annual Periods</option>
              <option value="quarterly">Quarterly Periods</option>
            </select>
          </div>
        </div>

        <details
          className="statement-accordion"
          open={mode === "pro"}
          onToggle={(e) => {
            if (e.currentTarget.open && !incomePayload)
              loadStatement("income-statement");
          }}
        >
          <summary>
            <span>
              1. Expand Profit & Loss Statement (Revenue, Operating Profit & Net
              Earnings)
            </span>
            <span className="signal-pill">
              {basis} · {period} ▾
            </span>
          </summary>
          <div className="statement-accordion-body">
            <FinancialTable
              rows={incomeRows}
              {...statementState["income-statement"]}
              onRetry={() => loadStatement("income-statement")}
            />
          </div>
        </details>

        <details
          className="statement-accordion"
          open={mode === "pro"}
          onToggle={(e) => {
            if (e.currentTarget.open && !balancePayload)
              loadStatement("balance-sheet");
          }}
        >
          <summary>
            <span>
              2. Expand Balance Sheet (Assets, Shareholders’ Equity &
              Borrowings)
            </span>
            <span className="signal-pill">{basis} · Annual ▾</span>
          </summary>
          <div className="statement-accordion-body">
            <FinancialTable
              rows={balanceRows}
              {...statementState["balance-sheet"]}
              onRetry={() => loadStatement("balance-sheet")}
            />
          </div>
        </details>

        <details
          className="statement-accordion"
          open={mode === "pro"}
          onToggle={(e) => {
            if (e.currentTarget.open && !cashFlowPayload)
              loadStatement("cash-flow");
          }}
        >
          <summary>
            <span>
              3. Expand Cash Flow Statement (Operating, Investing & Financing
              Cash Flows)
            </span>
            <span className="signal-pill">{basis} · Annual ▾</span>
          </summary>
          <div className="statement-accordion-body">
            <FinancialTable
              rows={cashFlowRows}
              {...statementState["cash-flow"]}
              onRetry={() => loadStatement("cash-flow")}
            />
          </div>
        </details>

        {importedRows.length > 0 && (
          <details className="statement-accordion" open>
            <summary>
              <span>
                4. Imported Supplemental Financial Statements (
                {enrichedStock.source} · {enrichedStock.basis})
              </span>
              <span className="signal-pill strong">Imported History ▾</span>
            </summary>
            <div className="statement-accordion-body">
              <FinancialTable rows={importedRows} />
            </div>
          </details>
        )}
      </section>

      {/* Personal Conviction Notes */}
      <section id="stock-notes" className="panel" style={{ marginTop: 18 }}>
        <div className="sectionhead">
          <div>
            <p className="eyebrow">PERSONAL RESEARCH JOURNAL</p>
            <h2>
              Investment Thesis & Follow-Up Notes for {enrichedStock.symbol}
            </h2>
          </div>
        </div>
        <textarea
          aria-label="Company research notes"
          placeholder="Document your investment thesis, valuation assumptions, management quality notes, or key risks to monitor…"
          value={notes}
          onChange={(e) => onNote(e.target.value)}
          rows={5}
        />
        <p className="muted tiny" style={{ marginBottom: 0 }}>
          Saved automatically in local browser storage. Export a workspace
          backup from Data & setup at any time.
        </p>
      </section>
    </div>
  );
}
