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

const SECTION_IDS = [
  "stock-overview",
  "stock-fundamentals",
  "stock-analysis",
  "stock-financials",
  "stock-peers",
  "stock-notes",
];

function ChevronIcon() {
  return (
    <svg
      className="stock-chevron"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function formatRatioValue(item) {
  if (typeof item.value !== "number" || !Number.isFinite(item.value))
    return "—";
  const fixed = ["pe", "pb", "debtEquity", "eps"].includes(item.key) ||
    item.unit === "%";
  return `${item.value.toLocaleString("en-IN", {
    minimumFractionDigits: fixed ? 2 : 0,
    maximumFractionDigits: 2,
  })}${item.unit}`;
}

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
      return SECTION_IDS.includes(hash) ? hash : "stock-overview";
    }),
    [statementState, setStatementState] = useState({}),
    [retry, setRetry] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(69);
  const chartContext = `${stock.symbol}:${days}:${unit}`;
  const activeChartContext = useRef(chartContext);
  activeChartContext.current = chartContext;
  const statementContext = useRef(null);
  const statementRequests = useRef({});
  const lastChart = useRef(null);
  const lastRenderedChart = useRef({ symbol: stock.symbol, chart: [], windowReturnPct: null });
  const infoRef = useRef(null);
  const manualScrollUntil = useRef(0);

  useEffect(() => {
    document.body.classList.add("stock-detail-view");
    return () => document.body.classList.remove("stock-detail-view");
  }, []);

  useEffect(() => {
    const header = document.querySelector("header");
    const syncHeaderHeight = () => {
      if (window.innerWidth <= 700) {
        setHeaderHeight(0);
        return;
      }
      setHeaderHeight(Math.round(header?.getBoundingClientRect().height || 69));
    };
    syncHeaderHeight();
    const observer =
      typeof ResizeObserver === "function" && header
        ? new ResizeObserver(syncHeaderHeight)
        : null;
    observer?.observe(header);
    window.addEventListener("resize", syncHeaderHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncHeaderHeight);
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash.slice(1);
      if (SECTION_IDS.includes(hash)) setActiveSection(hash);
      else if (!hash) setActiveSection("stock-overview");
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const onPointerDown = (event) => {
      const el = infoRef.current;
      if (el?.open && !el.contains(event.target)) el.open = false;
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver !== "function") return;
    const targets = SECTION_IDS.map((id) => document.getElementById(id)).filter(
      Boolean,
    );
    if (!targets.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (Date.now() < manualScrollUntil.current) return;
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) setActiveSection(visible[0].target.id);
      },
      { rootMargin: "-22% 0px -60% 0px", threshold: 0 },
    );
    targets.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [peers.length]);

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

  if (lastRenderedChart.current.symbol !== stock.symbol) {
    lastRenderedChart.current = {
      symbol: stock.symbol,
      chart: [],
      windowReturnPct: null,
    };
  }
  if (chart.length) {
    lastRenderedChart.current = {
      symbol: stock.symbol,
      chart,
      windowReturnPct,
    };
  }
  const showingStalePreview =
    chartBusy && !chart.length && lastRenderedChart.current.chart.length > 0;
  const displayedChart = showingStalePreview
    ? lastRenderedChart.current.chart
    : chart;
  const displayedWindowReturn = showingStalePreview
    ? lastRenderedChart.current.windowReturnPct
    : windowReturnPct;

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
    displayedWindowReturn != null && displayedWindowReturn < 0
      ? "negative"
      : "positive";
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
    <div
      className="stock-page"
      style={{ "--stock-header-h": `${headerHeight}px` }}
    >
      <div className="sectionhead stock-topbar">
        <button className="back" onClick={onBack} style={{ margin: 0 }}>
          ← {backLabel}{" "}
          <span className="stock-breadcrumb">/ {enrichedStock.symbol}</span>
        </button>
        <div className="actions">
          <span className="provenance-pill ok stock-freshness-pill">
            <i />
            {formatAsOfTime(enrichedStock.quoteTime) || "Time unavailable"}
            <span className="stock-freshness-extra">
              {" · "}Updated{" "}
              {formatAsOfTime(enrichedStock.quoteRetrievedAt) || "unavailable"}
            </span>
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
            {watched ? "★ Watching" : "☆ Watch"}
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
                      ref={infoRef}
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
                          width="17"
                          height="17"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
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
                    ? ` · Supplemental: ${enrichedStock.source} (${enrichedStock.asOf})`
                    : ""}
                </p>
              </div>
            </div>
            <div className="stock-price-block">
              <div className="price-hero-line">
                <strong className="bigprice">
                  {enrichedStock.price != null
                    ? fmtCompact(enrichedStock.price, "price")
                    : "₹—"}
                </strong>
                {enrichedStock.change != null && (
                  <span
                    className={`delta-pill ${enrichedStock.change >= 0 ? "positive" : "negative"}`}
                  >
                    {priceDeltaAbs != null
                      ? `${priceDeltaAbs >= 0 ? "+" : ""}${fmtCompact(priceDeltaAbs, "price")} `
                      : ""}
                    ({fmtDelta(enrichedStock.change)})
                  </span>
                )}
              </div>
              <p className="muted tiny stock-price-sub">
                Prev close {fmtCompact(enrichedStock.previousClose, "price")} ·
                Open {fmtCompact(enrichedStock.open, "price")} · Reported
                session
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
          {chartError && chart.length > 0 && (
            <div className="notice error">
              <span>{chartError}</span>
              <button onClick={() => setRetry((r) => r + 1)}>
                Retry chart
              </button>
            </div>
          )}
          {chartError && !displayedChart.length ? (
            <div className="notice error">
              <span>{chartError}</span>
              <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
            </div>
          ) : chartBusy && !displayedChart.length ? (
            <div
              className="skeleton company-chart-placeholder"
              style={{ width: "100%" }}
            />
          ) : displayedChart.length ? (
            <div
              className={`chart stock-chart-stage ${chartBusy ? "is-loading" : ""}`}
            >
              {chartBusy && (
                <div className="stock-chart-progress" aria-hidden="true" />
              )}
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={displayedChart}>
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
                      boxShadow: "0 10px 30px rgba(15, 23, 42, 0.12)",
                    }}
                    labelStyle={{
                      color: "var(--text-secondary)",
                      fontSize: 11,
                      marginBottom: 4,
                    }}
                    formatter={(v, k) => [fmt(v), k]}
                  />
                  <Bar
                    yAxisId="volume"
                    dataKey="volume"
                    fill="var(--stock-volume-color)"
                    isAnimationActive={false}
                  />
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
            <div className="stock-range-right">
              {displayedWindowReturn != null && (
                <span
                  className={`delta-pill ${displayedWindowReturn >= 0 ? "positive" : "negative"}`}
                >
                  {fmtDelta(displayedWindowReturn)}{" "}
                  <span className="stock-window-label">{rangeLabel}</span>
                </span>
              )}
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
          </div>
          <div className="chartfoot" role="status" aria-live="polite">
            <span>
              <i className="legend-swatch close" /> Close ·{" "}
              <i className="legend-swatch sma20" /> SMA 20 ·{" "}
              <i className="legend-swatch sma50" /> SMA 50
            </span>
            <span>
              RSI (14): {fmt(rsi(closes))} · {candles.length} {unit} candles
            </span>
            {candles.length > 0 && (
              <span>
                {candles[0].timestamp.slice(0, 10)} →{" "}
                {candles[candles.length - 1].timestamp.slice(0, 10)}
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
            onClick={() => {
              manualScrollUntil.current = Date.now() + 750;
              setActiveSection(id);
            }}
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
            <span>Market cap</span>
            <strong>{fmtCompact(enrichedStock.marketCap, "marketCap")}</strong>
          </div>
          <div>
            <span>Traded volume</span>
            <strong>{fmtCompact(enrichedStock.volume, "volume")}</strong>
          </div>
          <div>
            <span>52W position</span>
            <strong>
              {pricePosition(enrichedStock.low52, enrichedStock.high52) != null
                ? `${Math.round(pricePosition(enrichedStock.low52, enrichedStock.high52))}% of range`
                : "—"}
            </strong>
          </div>
          <div>
            <span>Valuation &amp; returns</span>
            <strong>
              P/E {fmtCompact(enrichedStock.pe, "pe")} · ROE{" "}
              {fmtCompact(enrichedStock.roe, "roe")}
            </strong>
          </div>
        </div>
      </section>

      {/* Fundamental Summary & Ratio Breakdown */}
      <section id="stock-fundamentals" className="panel stock-fundamentals">
        <div className="stock-fundamentals-summary">
          <div className="sectionhead">
            <div>
              <h2>Fundamentals</h2>
              <span className="stock-section-hint">Key company numbers</span>
            </div>
            <div className="actions">
              <span className="signal-pill">
                {availableRatios} / {CORE_RATIO_KEYS.length} available
              </span>
              <button disabled={busy} onClick={() => setRetry((r) => r + 1)}>
                {busy ? "Refreshing…" : "Refresh data"}
              </button>
              {onToggleMode && (
                <div
                  className="stock-view-switch"
                  role="group"
                  aria-label="Ratio view mode"
                >
                  <button
                    className={mode === "guided" ? "active" : ""}
                    aria-pressed={mode === "guided"}
                    onClick={() => mode !== "guided" && onToggleMode("guided")}
                  >
                    Cards
                  </button>
                  <button
                    className={mode === "pro" ? "active" : ""}
                    aria-pressed={mode === "pro"}
                    onClick={() => mode !== "pro" && onToggleMode("pro")}
                  >
                    Matrix
                  </button>
                </div>
              )}
            </div>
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
                className="stock-fundamental-tile"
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

        <div className="stock-fundamentals-detail">
          <div className="sectionhead stock-detail-head">
            <div>
              <p className="eyebrow">
                {mode === "guided"
                  ? "Ratio breakdown & plain-English context"
                  : "Analyst ratio matrix"}
              </p>
              <h3>Valuation, Profitability, Leverage &amp; Efficiency</h3>
            </div>
          </div>

          {busy && (
            <div className="stock-skeleton-grid" aria-label="Loading ratios">
              {[0, 1, 2].map((i) => (
                <div className="skeleton" key={i} />
              ))}
            </div>
          )}
          {error && (
            <div className="notice error">
              <span>{error}</span>
              <button onClick={() => setRetry((r) => r + 1)}>Retry</button>
            </div>
          )}
          {dataWarning && <p className="notice">{dataWarning}</p>}
          {!busy && availableRatios < CORE_RATIO_KEYS.length && (
            <p className="muted tiny stock-note-line">
              Some ratios are not published for this instrument. Showing
              available company data and statement calculations.
            </p>
          )}

          {metricReview(enrichedStock, "eps") && (
            <aside className="notice stock-review-notice" role="note">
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

          <p className="muted tiny stock-note-line">
            {peReconciliation(enrichedStock)} Sector benchmarks are
            provider-reported without disclosed population or observation date.
          </p>

          {mode === "guided" ? (
            <div className="ratio-cards-grid stock-reveal" key="guided">
              {explainedRatios.map((item) => (
                <div className="ratio-card" key={item.key} title={item.tooltip}>
                  <div className="ratio-card-top">
                    <span className="stock-category-tag">{item.category}</span>
                    <span className={`signal-pill ${item.status}`}>
                      {item.statusLabel}
                    </span>
                  </div>
                  <div className="ratio-head-row">
                    <h3>{item.plainLabel}</h3>
                    <div className="ratio-value">{formatRatioValue(item)}</div>
                  </div>
                  <p className="ratio-narrative">{item.narrative}</p>
                  {item.sectorComparison && (
                    <p className="ratio-benchmark">{item.sectorComparison}</p>
                  )}
                  <details className="ratio-details">
                    <summary>
                      <span>Details, source &amp; formula</span>
                      <ChevronIcon />
                    </summary>
                    <div className="ratio-meta">
                      <p>{metricDetails(enrichedStock, item.key)}</p>
                      <span>
                        <b>Source:</b>{" "}
                        {item.sourceUrl ? (
                          <a
                            href={item.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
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
                  </details>
                </div>
              ))}
            </div>
          ) : (
            <div className="tablewrap stock-reveal" key="pro">
              <table className="density-compact">
                <thead>
                  <tr>
                    <th>Ratio &amp; Meaning</th>
                    <th>Category</th>
                    <th>Company</th>
                    <th>Sector Benchmark</th>
                    <th>Status</th>
                    <th>Formula</th>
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
                        {formatRatioValue(item)}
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
        </div>
      </section>

      {/* Executive Verdict Card & Multi-Factor Health Scorecard */}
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
                Score
              </span>
              <span className="score-number">{verdict.composite ?? "—"}</span>
              <small className="muted"> / 100</small>
            </div>
            <span className={`signal-pill ${verdict.verdictTone}`}>
              <i
                className={`dot ${verdict.composite == null ? "neutral" : verdict.verdictTone}`}
                aria-hidden="true"
                style={{ marginRight: 2 }}
              />
              {verdict.verdictLabel}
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
              />
              {verdict.primaryDriver}
            </strong>
          </div>
          <div className="pillar-box">
            <span>Primary Risk / Watch Flag</span>
            <strong>
              <i className="dot warning" aria-hidden="true" />
              {verdict.primaryRisk}
            </strong>
          </div>
          <div className="pillar-box">
            <span>Input completeness</span>
            <strong>
              <i className="dot info" aria-hidden="true" />
              {verdict.confidence}
            </strong>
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
        <p className="eyebrow">5-factor weighted breakdown</p>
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

        <div className="stock-inline-accordions">
          <details className="stock-inline-accordion">
            <summary>
              <span>Scoring methodology · {verdict.methodologyVersion}</span>
              <ChevronIcon />
            </summary>
            <div className="stock-inline-accordion-body">
              <Methodology />
            </div>
          </details>
          <details className="stock-inline-accordion">
            <summary>
              <span>Input checklist and supporting findings</span>
              <ChevronIcon />
            </summary>
            <div className="stock-inline-accordion-body">
              <p className="eyebrow">8-point decision snapshot checklist</p>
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
                  <h4>Key strengths</h4>
                  <ul>
                    {verdict.pros.length ? (
                      verdict.pros.map((p, i) => <li key={i}>{p}</li>)
                    ) : (
                      <li>No clear quantitative strengths identified yet.</li>
                    )}
                  </ul>
                </div>
                <div className="cons-box">
                  <h4>Watchouts &amp; risks</h4>
                  <ul>
                    {verdict.cons.length ? (
                      verdict.cons.map((c, i) => <li key={i}>{c}</li>)
                    ) : (
                      <li>No major risk flags triggered from loaded inputs.</li>
                    )}
                  </ul>
                </div>
              </div>
            </div>
          </details>
        </div>

        <p className="muted tiny stock-provenance-foot">
          Checklist uses loaded ratios &amp; statements (
          {formatAsOfTime(enrichedStock.ratioRetrievedAt) || "loaded"}) and
          imported filings (
          {enrichedStock.source
            ? `${enrichedStock.source}, as of ${enrichedStock.asOf}`
            : "none"}
          ). Rule-generated for research orientation, not investment advice.
        </p>
      </section>

      {/* Expandable Financial Statement Accordions */}
      <section
        id="stock-financials"
        className="stock-financials-section"
        aria-label="Financial statements"
      >
        <div className="sectionhead">
          <div>
            <p className="eyebrow">Financial statements</p>
            <h2>Statements &amp; Cash Flows</h2>
          </div>
          <div className="actions">
            <select
              aria-label="Statement basis"
              value={basis}
              onChange={(e) => setBasis(e.target.value)}
            >
              <option value="consolidated">Consolidated</option>
              <option value="standalone">Standalone</option>
            </select>
            <select
              aria-label="Reporting period"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            >
              <option value="yearly">Annual</option>
              <option value="quarterly">Quarterly (P&amp;L)</option>
            </select>
          </div>
        </div>

        {period === "quarterly" && (
          <p className="muted tiny stock-note-line">
            Balance Sheet and Cash Flow are reported on an annual basis.
          </p>
        )}

        <details
          className="statement-accordion"
          open={mode === "pro"}
          onToggle={(e) => {
            if (e.currentTarget.open && !incomePayload)
              loadStatement("income-statement");
          }}
        >
          <summary>
            <span className="statement-title-group">
              <strong>Profit &amp; Loss</strong>
              <small>Revenue, operating profit &amp; net earnings</small>
            </span>
            <span className="statement-meta-group">
              <span className="signal-pill">
                {basis} · {period === "yearly" ? "Annual" : "Quarterly"}
              </span>
              <ChevronIcon />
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
            <span className="statement-title-group">
              <strong>Balance Sheet</strong>
              <small>Assets, shareholders’ equity &amp; borrowings</small>
            </span>
            <span className="statement-meta-group">
              <span className="signal-pill">{basis} · Annual</span>
              <ChevronIcon />
            </span>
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
            <span className="statement-title-group">
              <strong>Cash Flow</strong>
              <small>Operating, investing &amp; financing cash flows</small>
            </span>
            <span className="statement-meta-group">
              <span className="signal-pill">{basis} · Annual</span>
              <ChevronIcon />
            </span>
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
              <span className="statement-title-group">
                <strong>Imported Supplemental Statements</strong>
                <small>
                  {enrichedStock.source} · {enrichedStock.basis}
                </small>
              </span>
              <span className="statement-meta-group">
                <span className="signal-pill strong">Imported History</span>
                <ChevronIcon />
              </span>
            </summary>
            <div className="statement-accordion-body">
              <FinancialTable rows={importedRows} />
            </div>
          </details>
        )}
      </section>

      {/* Contextual Peer Comparison Strip (matches nav bar order) */}
      {peers.length > 1 ? (
        <section
          id="stock-peers"
          className="panel stock-peers-panel"
          aria-label="Sector Peer Comparison"
        >
          <div className="sectionhead">
            <div>
              <p className="eyebrow">Sector peers</p>
              <h2>Same Recorded Sector ({stock.sector})</h2>
            </div>
            <span className="stock-section-hint">
              Up to 4 companies · grouping only
            </span>
          </div>
          <div className="peer-strip">
            {peers.map((p) => {
              const isCurrent = p.symbol === enrichedStock.symbol;
              return (
                <button
                  key={p.symbol}
                  className={`peer-card ${isCurrent ? "current" : ""}`}
                  aria-current={isCurrent ? "true" : undefined}
                  onClick={() => !isCurrent && onSelectCompany?.(p.symbol)}
                >
                  <div className="peer-card-head">
                    <b>{p.symbol}</b>
                    {isCurrent ? (
                      <span className="peer-current-badge">Viewing</span>
                    ) : p.change != null ? (
                      <span
                        className={`delta-pill ${p.change >= 0 ? "positive" : "negative"}`}
                      >
                        {fmtDelta(p.change)}
                      </span>
                    ) : (
                      <span className="muted tiny">—</span>
                    )}
                  </div>
                  <span className="peer-card-name">{p.name}</span>
                  <div className="peer-card-foot">
                    <strong>{fmtCompact(p.price, "price")}</strong>
                    <span className="muted">
                      P/E {p.pe != null ? fmtCompact(p.pe, "pe") : "—"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <p className="muted tiny stock-note-line">
          No companies with a matching recorded sector are available.
        </p>
      )}

      {/* Personal Conviction Notes */}
      <section id="stock-notes" className="panel stock-notes-panel">
        <div className="sectionhead">
          <div>
            <p className="eyebrow">Personal research journal</p>
            <h2>Thesis &amp; Follow-Up Notes</h2>
          </div>
          <div className="actions">
            {notes.length > 0 && (
              <span className="stock-section-hint">
                {notes.length.toLocaleString("en-IN")} chars
              </span>
            )}
            <span className="signal-pill">Saved locally</span>
          </div>
        </div>
        <textarea
          aria-label="Company research notes"
          placeholder={`Document your investment thesis, valuation assumptions, or risks to monitor for ${enrichedStock.symbol}…`}
          value={notes}
          onChange={(e) => onNote(e.target.value)}
          rows={4}
        />
        <p className="muted tiny" style={{ marginBottom: 0, marginTop: 8 }}>
          Stored automatically in browser storage. Export a workspace backup
          from Data &amp; setup at any time.
        </p>
      </section>
    </div>
  );
}
