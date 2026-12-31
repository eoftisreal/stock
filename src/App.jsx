import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
} from "react";
import { readRoute, routeUrl } from "../shared/routes.js";
import { validateWorkspace } from "../shared/workspace.js";
import CompanyLoading from "./CompanyLoading.jsx";
import Compare from "./Compare.jsx";
let companyModule;
const loadCompanyModule = () => (companyModule ??= import("./Company.jsx"));
const Company = lazy(loadCompanyModule);
import {
  FIELDS,
  PRESETS,
  BUCKET_FILTERS,
  compileQuery,
  evaluateScreen,
  computeSignalValue,
  metricState,
  csvExport,
} from "../shared/screen.js";
import { mergeStockData, metricProvenance } from "../shared/fundamentals.js";
import { FUND_FIELDS, stageImportPreview } from "../shared/import.js";
import {
  api,
  download,
  fmt,
  fmtCompact,
  fmtDelta,
  formatAsOfTime,
  buildSparklinePoints,
  readStored,
} from "./utils.js";

const STARTER = [
  "RELIANCE",
  "TCS",
  "INFY",
  "HDFCBANK",
  "ICICIBANK",
  "SBIN",
  "ITC",
  "BHARTIARTL",
  "LT",
  "WIPRO",
];

const MARKET_OVERVIEW = [
  { id: "nifty-50", label: "NIFTY 50", unit: "pts" },
  { id: "sensex", label: "SENSEX", unit: "pts" },
  { id: "nifty-bank", label: "NIFTY BANK", unit: "pts" },
  { id: "crude-oil", label: "CRUDE OIL", unit: "₹/bbl" },
];
const marketNumber = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const contractDate = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "2-digit",
});

const DEFAULT_COLUMNS = ["price", "change", "marketCap", "pe", "roe"];
const COLUMN_VIEWS = [
  { name: "Overview", fields: DEFAULT_COLUMNS },
  {
    name: "Valuation",
    fields: ["marketCap", "pe", "pb", "eps", "dividendYield"],
  },
  {
    name: "Quality",
    fields: ["marketCap", "roe", "roce", "debtEquity", "opm"],
  },
  {
    name: "Trading",
    fields: ["price", "change", "volume", "high52", "low52", "marketCap"],
  },
];
const coreRatios = ["marketCap", "pe", "roe"];
const quoteFields = new Set(["price", "change", "volume", "high52", "low52"]);
const isFund = (row) => /ETF|FUND|INDEX/i.test(row.instrumentType || "");
const needsCoreData = (row) =>
  !isFund(row) && coreRatios.some((k) => row[k] == null);

// 8 One-Click Everyday Goals for non-technical users
const EASY_GOALS = [
  {
    id: "fair_pe",
    title: "💰 P/E below 25",
    desc: "Positive earnings with P/E below the selected threshold",
    clause: "PE > 0 AND PE < 25",
  },
  {
    id: "strong_roe",
    title: "🚀 High Return on Money (ROE > 15%)",
    desc: "Generates ₹15+ profit for every ₹100 of shareholder money",
    clause: "ROE > 15",
  },
  {
    id: "high_roce",
    title: "⚡ Strong Capital Efficiency (ROCE > 15%)",
    desc: "Uses total business capital (debt + equity) efficiently",
    clause: "ROCE > 15",
  },
  {
    id: "low_debt",
    title: "🛡️ Low or Zero Debt (D/E < 0.5)",
    desc: "Meets this debt threshold; debt alone does not establish financial safety",
    clause: "Debt to equity < 0.5",
  },
  {
    id: "pays_div",
    title: "💵 Pays Cash Dividends (> 1.5%)",
    desc: "Shares regular cash profits with stockholders",
    clause: "Dividend yield > 1.5 AND PE > 0",
  },
  {
    id: "up_today",
    title: "🔥 Up Today & Actively Traded",
    desc: "Positive price gain today with healthy trading volume",
    clause: "change > 0 AND volume > 50000",
  },
  {
    id: "under_500",
    title: "🏷️ Share Price Under ₹500",
    desc: "Accessible per-share market price under ₹500",
    clause: "price > 0 AND price < 500",
  },
  {
    id: "near_high",
    title: "🏆 Near 52-Week High",
    desc: "Strong upward trend within 8% of its yearly high",
    clause: "high52 > 0 AND price >= high52 * 0.92",
  },
];

// Friendly Metric Metadata for the Fill-in-the-Blank Sentence Builder
const EASY_METRICS = {
  pe: {
    label: "Price to Earnings — P/E (Lower = Cheaper)",
    unit: "",
    defaultOp: "<",
    defaultVal: "25",
    tip: "Tip: A P/E between 10 and 25 usually means a profitable company at a reasonable price.",
    suggestions: [
      {
        label: "P/E below 15",
        op: "<",
        val: "15",
        extra: "PE > 0 AND ",
      },
      {
        label: "P/E below 25",
        op: "<",
        val: "25",
        extra: "PE > 0 AND ",
      },
      { label: "Under 40 (Growth)", op: "<", val: "40", extra: "PE > 0 AND " },
    ],
  },
  roe: {
    label: "Return on Equity — ROE % ",
    unit: "%",
    defaultOp: ">",
    defaultVal: "15",
    tip: "ROE measures profit relative to equity; leverage and a small equity base can inflate it.",
    suggestions: [
      { label: "Above 12% (Good)", op: ">", val: "12" },
      { label: "Above 15% (Strong)", op: ">", val: "15" },
      { label: "Above 20% (Excellent)", op: ">", val: "20" },
    ],
  },
  roce: {
    label: "Capital Efficiency — ROCE % ",
    unit: "%",
    defaultOp: ">",
    defaultVal: "15",
    tip: "Tip: ROCE above 15% shows management gets high returns from total capital.",
    suggestions: [
      { label: "Above 12% (Solid)", op: ">", val: "12" },
      { label: "Above 16% (High)", op: ">", val: "16" },
      { label: "Above 22% (Elite)", op: ">", val: "22" },
    ],
  },
  price: {
    label: "Current Share Price (₹)",
    unit: "₹",
    defaultOp: "<",
    defaultVal: "500",
    tip: "Tip: Filter by share price if you have a specific per-share budget in mind.",
    suggestions: [
      { label: "Under ₹100", op: "<", val: "100", extra: "price > 0 AND " },
      { label: "Under ₹500", op: "<", val: "500", extra: "price > 0 AND " },
      { label: "Above ₹100", op: ">", val: "100" },
    ],
  },
  change: {
    label: "Today's Price Change (%)",
    unit: "%",
    defaultOp: ">",
    defaultVal: "1",
    tip: "Tip: Positive numbers find today's gainers; negative numbers find pullbacks.",
    suggestions: [
      { label: "Positive Today (> 0%)", op: ">", val: "0" },
      { label: "Strong Gainer (> +2%)", op: ">", val: "2" },
      { label: "Pullback Today (< -1%)", op: "<", val: "-1" },
    ],
  },
  pb: {
    label: "Price to Book Value — P/B (Lower = Cheaper)",
    unit: "",
    defaultOp: "<",
    defaultVal: "3",
    tip: "Tip: P/B under 3 means the stock trades close to its accounting net worth.",
    suggestions: [
      {
        label: "Under 1.5 (Deep Value)",
        op: "<",
        val: "1.5",
        extra: "PB > 0 AND ",
      },
      {
        label: "Under 3 (Reasonable)",
        op: "<",
        val: "3",
        extra: "PB > 0 AND ",
      },
      { label: "Under 5 (Moderate)", op: "<", val: "5", extra: "PB > 0 AND " },
    ],
  },
  debtEquity: {
    label: "Debt to Equity — D/E ",
    unit: "",
    defaultOp: "<",
    defaultVal: "0.5",
    tip: "Tip: Under 0.5 means the company has very little debt compared to its own equity.",
    suggestions: [
      { label: "Near Debt-Free (< 0.1)", op: "<", val: "0.1" },
      { label: "Low Debt (< 0.5)", op: "<", val: "0.5" },
      { label: "Moderate (< 1.0)", op: "<", val: "1" },
    ],
  },
  dividendYield: {
    label: "Annual Dividend Yield (%)",
    unit: "%",
    defaultOp: ">",
    defaultVal: "2",
    tip: "Tip: Dividend yield above 2% is popular for steady cash income investors.",
    suggestions: [
      { label: "Above 1% Yield", op: ">", val: "1" },
      { label: "Above 2% Yield", op: ">", val: "2" },
      { label: "High Yield (> 3.5%)", op: ">", val: "3.5" },
    ],
  },
  salesGrowth: {
    label: "Sales Growth YoY (%)",
    unit: "%",
    defaultOp: ">",
    defaultVal: "12",
    tip: "Tip: Sales growth above 12% shows healthy demand for the company's products.",
    suggestions: [
      { label: "Above 10% Growth", op: ">", val: "10" },
      { label: "Above 15% Fast Growth", op: ">", val: "15" },
      { label: "Above 25% Hyper Growth", op: ">", val: "25" },
    ],
  },
  profitGrowth: {
    label: "Net Profit Growth YoY (%)",
    unit: "%",
    defaultOp: ">",
    defaultVal: "15",
    tip: "Tip: Profit growth above 15% means earnings are expanding rapidly.",
    suggestions: [
      { label: "Above 10% Growth", op: ">", val: "10" },
      { label: "Above 15% Strong", op: ">", val: "15" },
      { label: "Above 25% Surge", op: ">", val: "25" },
    ],
  },
  opm: {
    label: "Operating Profit Margin — OPM (%)",
    unit: "%",
    defaultOp: ">",
    defaultVal: "15",
    tip: "Tip: OPM above 15% indicates strong pricing power and cost control.",
    suggestions: [
      { label: "Above 10% Margin", op: ">", val: "10" },
      { label: "Above 15% Healthy", op: ">", val: "15" },
      { label: "Above 22% High Margin", op: ">", val: "22" },
    ],
  },
};

const INITIAL = {
  watch: [],
  screens: [],
  notes: {},
  fundamentals: [],
  columns: DEFAULT_COLUMNS,
  recentTickers: ["RELIANCE", "TCS", "HDFCBANK", "INFY"],
  comparison: [],
  mode: "guided",
  theme: "light",
};

function validWorkspace(w) {
  return validateWorkspace(w, INITIAL);
}

function SignalDetails({ stock, signal, onDismiss }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="signal-details"
      aria-labelledby="signal-title"
      onClose={onDismiss}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current.close();
      }}
    >
      <div>
        <div className="signal-heading">
          <div>
            <small className="muted">{stock.symbol} · NSE</small>
            <h2 id="signal-title">{stock.name}</h2>
          </div>
          <button
            aria-label="Close signal details"
            onClick={() => dialog.current.close()}
          >
            ✕
          </button>
        </div>
        {signal.matches.map(({ text, tone, rule, fields }, index) => (
          <section key={index}>
            <span className={`signal-pill ${tone}`}>{text}</span>
            <p>{rule}</p>
            {fields.map((field) => {
              const info = metricProvenance(stock, field);
              const period = /^\d{4}-\d\d-\d\dT/.test(info.period)
                ? formatAsOfTime(info.period)
                : info.period;
              return (
                <div className="signal-metric" key={field}>
                  <span>
                    {FIELDS[field][0]} <b>{fmtCompact(stock[field], field)}</b>
                  </span>
                  <small className="muted">
                    {/^https:\/\//i.test(info.url) ? (
                      <a href={info.url} target="_blank" rel="noreferrer">
                        {info.source}
                      </a>
                    ) : (
                      info.source
                    )}
                    {period && period !== "Unknown" && " · " + period}
                    {info.basis &&
                      info.basis !== "Unknown" &&
                      " · " + info.basis}
                  </small>
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </dialog>
  );
}

function initial() {
  try {
    return validWorkspace(readStored("stockscope.v2", INITIAL));
  } catch {
    return INITIAL;
  }
}

function initialCachedMap(key) {
  try {
    const v = readStored(key, {});
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export default function App() {
  const initialRoute = useRef(readRoute(window.location.href)).current;
  const [workspace, setWorkspace] = useState(initial),
    [storageError, setStorageError] = useState(""),
    [tab, setTab] = useState(initialRoute.tab),
    [catalog, setCatalog] = useState([]),
    [scope, setScope] = useState(initialRoute.scope),
    [quotes, setQuotes] = useState(() =>
      initialCachedMap("stockscope.quotes.v5"),
    ),
    [ratios, setRatios] = useState(() =>
      initialCachedMap("stockscope.ratios.v6"),
    ),
    [lastQuoteFetch, setLastQuoteFetch] = useState(null),
    [health, setHealth] = useState(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(""),
    [progress, setProgress] = useState(""),
    [pendingRatios, setPendingRatios] = useState([]),
    [search, setSearch] = useState(initialRoute.search),
    [debouncedSearch, setDebouncedSearch] = useState(initialRoute.search),
    [sector, setSector] = useState(initialRoute.sector),
    [capBucket, setCapBucket] = useState(initialRoute.capBucket),
    [query, setQuery] = useState(initialRoute.applied),
    [applied, setApplied] = useState(() => {
      try {
        compileQuery(initialRoute.applied);
        return initialRoute.applied;
      } catch {
        return "";
      }
    }),
    [queryError, setQueryError] = useState(""),
    [sort, setSort] = useState({ key: "marketCap", asc: false }),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(
      initialRoute.selected.length
        ? initialRoute.selected
        : workspace.comparison || [],
    ),
    [company, setCompany] = useState(initialRoute.company),
    [screenName, setScreenName] = useState(""),
    [diagnostic, setDiagnostic] = useState(null),
    // Progressive Disclosure UI states
    [cmdOpen, setCmdOpen] = useState(false),
    [cmdInput, setCmdInput] = useState(""),
    [debouncedCmd, setDebouncedCmd] = useState(""),
    [drawerOpen, setDrawerOpen] = useState(false),
    [showStrategies, setShowStrategies] = useState(false),
    [bucketSelections, setBucketSelections] = useState({}),
    [sliderRoe, setSliderRoe] = useState(0),
    [sliderPeMax, setSliderPeMax] = useState(100),
    [customModalOpen, setCustomModalOpen] = useState(false),
    // Easy No-Code Filter Builder states
    [easyRules, setEasyRules] = useState([]),
    [easyJoinMode, setEasyJoinMode] = useState("AND"),
    [builderMetric, setBuilderMetric] = useState("pe"),
    [builderOp, setBuilderOp] = useState("<"),
    [builderVal, setBuilderVal] = useState("25"),
    // Staged Import Wizard states
    [stagedPreview, setStagedPreview] = useState(null),
    [wizardStep, setWizardStep] = useState(1),
    [previousFundamentals, setPreviousFundamentals] = useState(null);
  const [marketOverview, setMarketOverview] = useState([]);
  const [marketOverviewLoading, setMarketOverviewLoading] = useState(false);
  const [marketOverviewError, setMarketOverviewError] = useState("");
  const [marketOverviewRefresh, setMarketOverviewRefresh] = useState(0);
  const [overviewTime, setOverviewTime] = useState("");
  const [signalSymbol, setSignalSymbol] = useState(null);

  const task = useRef(null);
  const cmdInputRef = useRef(null);
  const attemptedRatioSymbols = useRef(new Set());
  const didRouteSync = useRef(false);
  useEffect(() => {
    setWorkspace((previous) =>
      JSON.stringify(previous.comparison) === JSON.stringify(selected)
        ? previous
        : { ...previous, comparison: selected },
    );
  }, [selected]);
  useEffect(() => {
    if (!cmdOpen && !drawerOpen && !customModalOpen) return;
    const previous = document.activeElement;
    const dialogs = document.querySelectorAll('[role="dialog"]');
    const dialog = dialogs[dialogs.length - 1];
    if (!dialog) return;
    const focusable = () =>
      [
        ...dialog.querySelectorAll(
          'button, input, select, textarea, a[href], [tabindex="0"]',
        ),
      ].filter((el) => !el.disabled && el.getClientRects().length);
    focusable()[0]?.focus();
    const trap = (event) => {
      if (event.key !== "Tab") return;
      const items = focusable(),
        first = items[0],
        last = items[items.length - 1];
      if (!items.length) {
        event.preventDefault();
        return;
      }
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      previous?.focus();
    };
  }, [cmdOpen, drawerOpen, customModalOpen]);
  useEffect(() => {
    history.scrollRestoration = "manual";
    const onPop = (event) => {
      const route = readRoute(location.href);
      setCompany(route.company);
      setTab(route.tab);
      setScope(route.scope);
      setSector(route.sector);
      setCapBucket(route.capBucket);
      setSearch(route.search);
      setDebouncedSearch(route.search);
      setSelected(route.selected);
      try {
        compileQuery(route.applied);
        setApplied(route.applied);
        setQuery(route.applied);
      } catch {
        setApplied("");
        setQuery("");
      }
      requestAnimationFrame(() =>
        window.scrollTo(0, event.state?.scrollY || 0),
      );
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    const url = routeUrl({
      company,
      tab,
      applied,
      search: debouncedSearch,
      sector,
      scope,
      capBucket,
      selected,
    });
    if (!didRouteSync.current) {
      didRouteSync.current = true;
      history.replaceState({ ...history.state }, "", url);
      return;
    }
    if (location.pathname + location.search === url) return;
    const previousPath = location.pathname;
    history.replaceState({ ...history.state, scrollY: window.scrollY }, "");
    history.pushState({}, "", url);
    if (previousPath !== location.pathname) window.scrollTo(0, 0);
  }, [
    company,
    tab,
    applied,
    debouncedSearch,
    sector,
    scope,
    capBucket,
    selected,
  ]);

  const update = (key, val) =>
    setWorkspace((w) => ({
      ...w,
      [key]: typeof val === "function" ? val(w[key]) : val,
    }));

  useEffect(() => {
    document.documentElement.setAttribute(
      "data-theme",
      workspace.theme || "light",
    );
  }, [workspace.theme]);

  useEffect(() => {
    try {
      localStorage.setItem("stockscope.v2", JSON.stringify(workspace));
      setStorageError("");
    } catch {
      if (window.location.protocol.startsWith("http")) {
        setStorageError(
          "Browser storage is full or disabled. Changes are in memory only; export a backup.",
        );
      }
    }
  }, [workspace]);

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem("stockscope.ratios.v6", JSON.stringify(ratios));
      } catch {}
    }, 400);
    return () => clearTimeout(t);
  }, [ratios]);

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem("stockscope.quotes.v5", JSON.stringify(quotes));
      } catch {}
    }, 600);
    return () => clearTimeout(t);
  }, [quotes]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedCmd(cmdInput), 300);
    return () => clearTimeout(t);
  }, [cmdInput]);

  useEffect(() => {
    function onKeyDown(e) {
      if (document.querySelector(".signal-details[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((o) => !o);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
        setDrawerOpen(false);
        setCustomModalOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (cmdOpen) {
      setTimeout(() => cmdInputRef.current?.focus(), 40);
    }
  }, [cmdOpen]);

  useEffect(() => {
    const c = new AbortController();
    api("/api/instruments", c.signal)
      .then(setCatalog)
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    api("/api/health", c.signal)
      .then(setHealth)
      .catch(() => {});
    return () => {
      c.abort();
      task.current?.abort();
    };
  }, []);

  const showOverview = !company && ["Screener", "Watchlist"].includes(tab);
  useEffect(() => {
    if (!health?.tokenConfigured || !showOverview) return;
    const refresh = () => {
      if (!document.hidden) setMarketOverviewRefresh((value) => value + 1);
    };
    const timer = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [health?.tokenConfigured, showOverview]);
  useEffect(() => {
    if (!health?.tokenConfigured || !showOverview) return;
    const c = new AbortController();
    setMarketOverviewLoading(true);
    setMarketOverviewError("");
    api("/api/market-overview", c.signal)
      .then((data) => {
        if (!c.signal.aborted && Array.isArray(data.rows)) {
          setMarketOverview(data.rows);
          setOverviewTime(formatAsOfTime(data.fetchedAt));
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setMarketOverviewError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setMarketOverviewLoading(false);
      });
    return () => c.abort();
  }, [health?.tokenConfigured, marketOverviewRefresh, showOverview]);

  const autoLoaded = useRef(false);
  useEffect(() => {
    if (
      tab === "Compare" ||
      autoLoaded.current ||
      !catalog.length ||
      !health?.tokenConfigured
    )
      return;
    autoLoaded.current = true;
    load("quotes");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, health, tab]);

  const imported = useMemo(
    () => new Map(workspace.fundamentals.map((r) => [r.symbol, r])),
    [workspace.fundamentals],
  );

  const universe = useMemo(
    () =>
      catalog.filter(
        (s) =>
          scope === "all" ||
          (scope === "starter" && STARTER.includes(s.symbol)) ||
          (scope === "imported" && imported.has(s.symbol)) ||
          (scope === "watch" && workspace.watch.includes(s.symbol)),
      ),
    [catalog, scope, imported, workspace.watch],
  );

  const rows = useMemo(
    () =>
      universe.map((s) => {
        const merged = mergeStockData(
          s,
          imported.get(s.symbol),
          quotes[s.symbol],
          ratios[s.symbol],
        );
        return merged;
      }),
    [universe, imported, quotes, ratios],
  );

  const allRows = useMemo(
    () =>
      catalog.map((s) => {
        const merged = mergeStockData(
          s,
          imported.get(s.symbol),
          quotes[s.symbol],
          ratios[s.symbol],
        );
        return merged;
      }),
    [catalog, imported, quotes, ratios],
  );

  const sectors = [
    ...new Set(rows.map((s) => s.sector || "Unclassified")),
  ].sort();

  const matchesCapBucket = (s) => {
    if (capBucket === "all") return true;
    const mc = s.marketCap;
    if (mc == null) return false;
    if (capBucket === "large") return mc >= 20000;
    if (capBucket === "mid") return mc >= 5000 && mc < 20000;
    if (capBucket === "small") return mc < 5000;
    return true;
  };

  const screeningPopulation = useMemo(
    () =>
      rows.filter(
        (s) =>
          (tab !== "Watchlist" || workspace.watch.includes(s.symbol)) &&
          (sector === "all" || (s.sector || "Unclassified") === sector) &&
          (!debouncedSearch ||
            `${s.symbol} ${s.name}`
              .toLowerCase()
              .includes(debouncedSearch.toLowerCase())),
      ),
    [rows, tab, workspace.watch, sector, debouncedSearch],
  );
  const screening = useMemo(
    () =>
      evaluateScreen(
        screeningPopulation,
        applied,
        capBucket === "all" ? [] : ["marketCap"],
      ),
    [screeningPopulation, applied, capBucket],
  );
  const result = useMemo(() => {
    let filter;
    try {
      filter = compileQuery(applied);
    } catch {
      return [];
    }
    return screening.matched
      .filter(
        (s) =>
          (tab !== "Watchlist" || workspace.watch.includes(s.symbol)) &&
          (sector === "all" || (s.sector || "Unclassified") === sector) &&
          matchesCapBucket(s) &&
          (!debouncedSearch ||
            `${s.symbol} ${s.name}`
              .toLowerCase()
              .includes(debouncedSearch.toLowerCase())) &&
          filter(s),
      )
      .sort((a, b) => {
        const x = a[sort.key],
          y = b[sort.key];
        if (x == null) return y == null ? 0 : 1;
        if (y == null) return -1;
        const v =
          typeof x === "number" ? x - y : String(x).localeCompare(String(y));
        return sort.asc ? v : -v;
      });
  }, [
    rows,
    screening,
    applied,
    tab,
    workspace.watch,
    sector,
    capBucket,
    debouncedSearch,
    sort,
  ]);

  const pages = Math.max(1, Math.ceil(result.length / 50)),
    currentPage = Math.min(page, pages),
    visible = result.slice((currentPage - 1) * 50, currentPage * 50);

  useEffect(
    () => setPage(1),
    [scope, debouncedSearch, sector, capBucket, applied, tab],
  );

  async function fetchRatioBatch(symbolList, signal, refresh = false) {
    if (!symbolList.length) return { count: 0, missing: 0 };
    try {
      const data = await api(
        "/api/ratios?symbols=" +
          encodeURIComponent(symbolList.join(",")) +
          (refresh ? "&refresh=1" : ""),
        signal,
      );
      if (Array.isArray(data.rows)) {
        setRatios((prev) => {
          const next = { ...prev };
          for (const item of data.rows) {
            next[item.symbol] = {
              ...mergeStockData(prev[item.symbol], item.ratios),
              ratioRetrievedAt: item.retrievedAt,
            };
          }
          return next;
        });
        return {
          count: data.rows.length,
          missing: Array.isArray(data.missing) ? data.missing.length : 0,
          partialError: data.partialError,
          // A valid supplement can legitimately omit fields. Only retry when
          // the supplemental request itself failed to supply a record.
          retryable: data.rows
            .filter(
              ({ ratios }) =>
                ratios?.marketCap == null && !ratios?.supplementalVersion,
            )
            .map(({ symbol }) => symbol),
        };
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      if ([401, 403, 429, 503].includes(e.status)) throw e;
      let count = 0,
        missing = 0;
      const queue = [...symbolList];
      async function clientWorker() {
        while (queue.length > 0 && !signal?.aborted) {
          const sym = queue.shift();
          if (!sym) break;
          try {
            const d = await api(
              `/api/fundamentals/${encodeURIComponent(sym)}/key-ratios${refresh ? "?refresh=1" : ""}`,
              signal,
            );
            setRatios((prev) => ({
              ...prev,
              [sym]: {
                ...mergeStockData(prev[sym], d.ratios),
                ratioRetrievedAt: d.retrievedAt,
              },
            }));
            count++;
          } catch (err) {
            if (signal?.aborted || [401, 403, 429, 503].includes(err.status))
              throw err;
            missing++;
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(6, symbolList.length) }, () =>
          clientWorker(),
        ),
      );
      return { count, missing };
    }
    return { count: 0, missing: 0 };
  }

  const visibleSymbolsKey = visible
    .map((r) => r.symbol)
    .sort()
    .join(",");
  const viewportSyncing = pendingRatios.length > 0;
  const missingPage = visible.filter(needsCoreData);
  const visibleFunds = visible.filter(isFund).length;
  useEffect(() => {
    if (
      !["Screener", "Watchlist"].includes(tab) ||
      !health?.tokenConfigured ||
      !visible.length ||
      company ||
      busy
    )
      return;
    const missingVisible = visible
      .filter(
        (r) =>
          !isFund(r) &&
          (r.supplementalVersion !== 3 ||
            needsCoreData(r) ||
            !(Date.parse(r.ratioRetrievedAt) > Date.now() - 86400000)) &&
          !attemptedRatioSymbols.current.has(r.symbol),
      )
      .map((r) => r.symbol);

    if (!missingVisible.length) return;
    missingVisible.forEach((s) => attemptedRatioSymbols.current.add(s));

    const c = new AbortController();
    setPendingRatios(missingVisible);
    (async () => {
      try {
        const retry = [];
        // Return the first rows quickly while the supplemental source is paced.
        for (let i = 0; i < missingVisible.length; i += 6) {
          if (c.signal.aborted) break;
          const batch = await fetchRatioBatch(
            missingVisible.slice(i, i + 6),
            c.signal,
          );
          if (c.signal.aborted) return;
          if (batch.partialError) throw Error(batch.partialError);
          retry.push(...(batch.retryable || []));
          setPendingRatios(missingVisible.slice(i + 6));
        }
        // A larger failure suggests a provider outage. Leave manual retry available.
        if (retry.length > 0 && retry.length <= 3 && !c.signal.aborted) {
          setPendingRatios(retry);
          const retried = await fetchRatioBatch(retry, c.signal, true);
          if (retried.partialError) throw Error(retried.partialError);
        }
      } catch (e) {
        if (!c.signal.aborted)
          setError("Could not finish loading fundamentals. " + e.message);
      } finally {
        if (!c.signal.aborted) setPendingRatios([]);
      }
    })();

    return () => {
      c.abort();
      // StrictMode replays effects and sorting can change the viewport while a
      // batch is loading. Cancelled requests must remain eligible for retry.
      missingVisible.forEach((s) => attemptedRatioSymbols.current.delete(s));
      setPendingRatios([]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleSymbolsKey, health?.tokenConfigured, company, busy, tab]);

  function run(q = query, clearEasy = false) {
    try {
      compileQuery(q);
      setApplied(q);
      setQuery(q);
      setQueryError("");
      if (clearEasy && !q) setEasyRules([]);
      setPage(1);
    } catch (e) {
      setQueryError(e.message);
    }
  }

  // Synchronize Easy Rules array into the compiled query string automatically
  function syncEasyRules(nextRules, joiner = easyJoinMode) {
    setEasyRules(nextRules);
    setEasyJoinMode(joiner);
    if (!nextRules.length) {
      run("", true);
      return;
    }
    const q = nextRules
      .map((r) =>
        r.clause.includes(" AND ") && joiner === "OR"
          ? `(${r.clause})`
          : r.clause,
      )
      .join(` ${joiner} `);
    run(q);
  }

  function toggleEasyGoal(goal) {
    const exists = easyRules.some((r) => r.id === goal.id);
    const next = exists
      ? easyRules.filter((r) => r.id !== goal.id)
      : [...easyRules, { id: goal.id, label: goal.title, clause: goal.clause }];
    syncEasyRules(next);
  }

  function addSentenceRule(
    customOp = builderOp,
    customVal = builderVal,
    extraPrefix = "",
  ) {
    const num = Number(customVal);
    if (!Number.isFinite(num)) {
      setQueryError("Please enter a valid number (for example, 15 or 25).");
      return;
    }
    const meta = EASY_METRICS[builderMetric] || {
      label: builderMetric,
      unit: "",
    };
    const opWords = {
      ">": "above",
      "<": "under",
      ">=": "at least",
      "<=": "at most",
    };
    const shortName = meta.label.split(" — ")[0];
    const clause = `${extraPrefix}${builderMetric} ${customOp} ${num}`;
    const label = `${shortName} ${opWords[customOp] || customOp} ${num}${meta.unit}`;
    const id = `custom_${builderMetric}_${customOp}_${num}`;
    const next = [
      ...easyRules.filter((r) => r.id !== id),
      { id, label, clause },
    ];
    syncEasyRules(next);
  }

  function removeEasyRule(id) {
    const next = easyRules.filter((r) => r.id !== id);
    syncEasyRules(next);
  }

  function applyTier2Drawer() {
    const clauses = Object.values(bucketSelections).filter(Boolean);
    if (sliderRoe > 0) clauses.push(`ROE >= ${sliderRoe}`);
    if (sliderPeMax < 100) clauses.push(`PE > 0 AND PE <= ${sliderPeMax}`);
    const combined = clauses.join(" AND ");
    run(combined);
    setDrawerOpen(false);
  }

  function resetTier2Drawer() {
    setBucketSelections({});
    setSliderRoe(0);
    setSliderPeMax(100);
    run("", true);
  }

  function watch(symbol) {
    update("watch", (w) =>
      w.includes(symbol) ? w.filter((x) => x !== symbol) : [...w, symbol],
    );
  }

  function compare(symbol) {
    setSelected((s) =>
      s.includes(symbol)
        ? s.filter((x) => x !== symbol)
        : s.length < 4
          ? [...s, symbol]
          : s,
    );
  }

  function sortBy(key) {
    setSort((s) => ({
      key,
      asc: s.key === key ? !s.asc : key !== "marketCap",
    }));
    setPage(1);
  }

  const QUICK = [
    ["Most active", "volume > 0", "volume", false],
    ["Top gainers", "change > 0", "change", false],
    ["Top losers", "change < 0", "change", true],
    [
      "Near 52-week high",
      "high52 > 0 AND price >= high52 * 0.95",
      "volume",
      false,
    ],
    [
      "Near 52-week low",
      "low52 > 0 AND price <= low52 * 1.05",
      "volume",
      false,
    ],
    ["Under ₹100", "price > 0 AND price < 100", "volume", false],
  ];

  function quick([, q, key, asc]) {
    setEasyRules([]);
    run(q);
    setSort({ key, asc });
    setTab("Screener");
  }

  function applyPreset(p) {
    setEasyRules([]);
    run(p.query);
    setTab("Screener");
    setSector(p.sector || "all");
    setCapBucket(p.capBucket || "all");
    setSearch(p.search || "");
    if (p.scope) setScope(p.scope);
    setSort(p.sort || { key: "marketCap", asc: false });
  }

  function openCompany(symbol) {
    loadCompanyModule().catch(() => {});
    setCompany(symbol);
    setCmdOpen(false);
    update("recentTickers", (prev = []) => [
      symbol,
      ...prev.filter((x) => x !== symbol).slice(0, 7),
    ]);
  }

  async function fetchQuotes(symbols, signal) {
    const data = await api(
      "/api/quotes?symbols=" + encodeURIComponent(symbols.join(",")),
      signal,
    );
    if (signal.aborted) throw signal.reason;
    setQuotes((q) => ({
      ...q,
      ...Object.fromEntries(
        data.rows.map((r) => [r.symbol, mergeStockData(q[r.symbol], r)]),
      ),
    }));
    setLastQuoteFetch(data.fetchedAt || new Date().toISOString());
    return data;
  }

  async function load(kind) {
    if (busy || !universe.length) return;
    const c = new AbortController();
    task.current = c;
    setBusy(kind);
    setError("");
    setMessage("");
    let count = 0,
      missing = 0;
    try {
      if (kind === "quotes") {
        const list = [...universe];
        for (let i = 0; i < list.length; i += 300) {
          if (c.signal.aborted) break;
          setProgress(`${Math.min(i + 300, list.length)} / ${list.length}`);
          const requests = [];
          for (
            let start = i;
            start < Math.min(i + 300, list.length);
            start += 100
          ) {
            requests.push(
              fetchQuotes(
                list.slice(start, start + 100).map((s) => s.symbol),
                c.signal,
              ),
            );
          }
          const batches = await Promise.allSettled(requests);
          for (const response of batches) {
            if (response.status !== "fulfilled") continue;
            count += response.value.rows.length;
            missing += response.value.missing.length;
          }
          const failure = batches.find((r) => r.status === "rejected");
          if (failure) throw failure.reason;
        }
      } else {
        const queue =
          kind === "missing"
            ? missingPage.map((r) => r.symbol)
            : [
                ...new Set(
                  [...visible, ...result, ...universe]
                    .filter((r) => !isFund(r))
                    .map((r) => r.symbol),
                ),
              ];
        const BATCH_SIZE = kind === "missing" ? 6 : 25;

        for (let i = 0; i < queue.length; i += BATCH_SIZE) {
          if (c.signal.aborted) break;
          const slice = queue.slice(i, i + BATCH_SIZE);
          slice.forEach((s) => attemptedRatioSymbols.current.add(s));
          setProgress(
            `${Math.min(i + slice.length, queue.length)} / ${queue.length}`,
          );
          const batchRes = await fetchRatioBatch(slice, c.signal, true);
          count += batchRes.count;
          missing += batchRes.missing;
          if (batchRes.partialError) throw Error(batchRes.partialError);
        }
      }
      setMessage(
        `${c.signal.aborted ? "Stopped. " : ""}${count} ${kind === "quotes" ? "quotes" : "fundamental records (market cap where available, P/E, ROE, P/B, ROCE)"} updated${missing ? `; ${missing} unavailable` : ""}.`,
      );
    } catch (e) {
      if (c.signal.aborted) setMessage(`Stopped. ${count} records loaded.`);
      else
        setError(`${e.message} ${count} records loaded before interruption.`);
    } finally {
      setBusy("");
      setProgress("");
      task.current = null;
    }
  }

  function saveScreen() {
    const name = screenName.trim();
    if (!name) {
      setQueryError(
        "Give your filter a short name first (e.g., My Growth filters).",
      );
      return;
    }
    try {
      compileQuery(query);
      update("screens", (s) => [
        ...s.filter((x) => x.name !== name),
        {
          name,
          query,
          methodologyVersion: "2.0.0",
          scope,
          sector,
          capBucket,
          search,
          sort,
        },
      ]);
      setScreenName("");
      setMessage(`Saved “${name}” in your Saved screens.`);
    } catch (e) {
      setQueryError(e.message);
    }
  }

  async function importFile(e, backup = false) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw Error("File exceeds 5 MB.");
      const text = await file.text();
      if (backup) {
        const restored = validWorkspace(JSON.parse(text));
        setWorkspace(restored);
        setSelected(restored.comparison || []);
        setMessage("Workspace restored.");
        return;
      }
      const preview = stageImportPreview(text, file.name, catalog);
      setStagedPreview(preview);
      setWizardStep(2);
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }

  function commitStagedImport() {
    if (!stagedPreview) return;
    setPreviousFundamentals(workspace.fundamentals);
    const records = stagedPreview.records;
    update("fundamentals", (old) => [
      ...new Map([...old, ...records].map((r) => [r.symbol, r])).values(),
    ]);
    setWizardStep(3);
    setMessage(
      `Imported ${records.length} records${stagedPreview.unmatchedCount ? `; ${stagedPreview.unmatchedCount} symbols are outside the catalogue` : ""}. Existing records with matching symbols were updated.`,
    );
  }

  function undoLastImport() {
    if (!previousFundamentals) return;
    update("fundamentals", previousFundamentals);
    setPreviousFundamentals(null);
    setStagedPreview(null);
    setWizardStep(1);
    setMessage("Reverted to previous fundamentals dataset.");
  }

  async function diagnose() {
    setDiagnostic({ message: "Checking quote and candle access…" });
    try {
      const r = await fetch("/api/diagnostics");
      setDiagnostic(await r.json());
    } catch {
      setDiagnostic({ error: "Could not contact the StockScope API." });
    }
  }

  const coverage = screening.evaluated,
    priced = rows.filter((r) => r.price != null).length;

  const selectedRows = [...new Set(selected)]
      .map((s) => allRows.find((r) => r.symbol === s))
      .filter(Boolean),
    stock = allRows.find((s) => s.symbol === company);

  const [compareRefresh, setCompareRefresh] = useState(0);
  const lastCompareRefresh = useRef(0);
  const [compareStatus, setCompareStatus] = useState("");
  const [compareBusy, setCompareBusy] = useState(false);
  const compareKey =
    tab === "Compare" && !company && health?.tokenConfigured
      ? selectedRows
          .map((s) => s.symbol)
          .sort()
          .join(",")
      : "";
  useEffect(() => {
    if (!compareKey) {
      setCompareStatus("");
      setCompareBusy(false);
      return;
    }
    const controller = new AbortController();
    const symbols = compareKey.split(",");
    const refresh = lastCompareRefresh.current !== compareRefresh;
    lastCompareRefresh.current = compareRefresh;
    setCompareBusy(true);
    setCompareStatus("Updating selected companies…");
    Promise.allSettled([
      fetchQuotes(symbols, controller.signal),
      fetchRatioBatch(symbols, controller.signal, refresh),
    ]).then((results) => {
      if (controller.signal.aborted) return;
      setCompareBusy(false);
      const failed = results.find((r) => r.status === "rejected");
      const partial = results.some(
        (r) => (r.value?.rows?.length ?? r.value?.count ?? 0) < symbols.length,
      );
      setCompareStatus(
        failed
          ? failed.reason.message
          : partial
            ? "Some data could not be refreshed. Earlier values may still be shown."
            : "",
      );
    });
    return () => controller.abort();
  }, [compareKey, compareRefresh]);

  const companyPeers = useMemo(() => {
    if (!stock) return [];
    const sameSector = allRows.filter(
      (r) =>
        r.symbol !== stock.symbol &&
        r.sector &&
        stock.sector &&
        r.sector === stock.sector,
    );
    const pool = sameSector;
    return [stock, ...pool.slice(0, 4)];
  }, [stock, allRows]);

  const cmdMatches = useMemo(() => {
    const q = debouncedCmd.trim().toLowerCase();
    if (!q) return [];
    return allRows
      .filter(
        (s) =>
          s.symbol.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          (s.sector || "").toLowerCase().includes(q),
      )
      .slice(0, 12);
  }, [debouncedCmd, allRows]);

  const activePresetObj = PRESETS.find((p) => p.query === applied && applied);
  const signalStock =
    signalSymbol && rows.find((row) => row.symbol === signalSymbol);
  const asOfStamp = formatAsOfTime(lastQuoteFetch);
  // Keep the user's own selection available while browsing other views.
  const matchingView = COLUMN_VIEWS.find(
    ({ fields }) => fields.join() === workspace.columns.join(),
  );
  const views = matchingView
    ? COLUMN_VIEWS
    : [...COLUMN_VIEWS, { name: "My columns", fields: workspace.columns }];
  const activeView =
    views.find((v) => v.name === workspace.columnView) ??
    matchingView ??
    views.at(-1);
  const columns = activeView.fields;
  const customizeColumns = (fields) =>
    setWorkspace((w) => ({ ...w, columns: fields, columnView: undefined }));
  const mode = workspace.mode || "guided";
  const currentMetricMeta = EASY_METRICS[builderMetric] || EASY_METRICS.pe;

  return (
    <div className="app">
      {signalStock && (
        <SignalDetails
          stock={signalStock}
          signal={computeSignalValue(signalStock, applied, screening.fields)}
          onDismiss={() => setSignalSymbol(null)}
        />
      )}
      <header
        className={
          tab === "Compare" && !company ? "comparison-header" : undefined
        }
      >
        <div className="headerinner">
          <button
            className="brand"
            onClick={() => {
              setCompany(null);
              setTab("Screener");
            }}
          >
            <span className="brandmark">▥</span> StockScope
            <span className="edition">RESEARCH v4</span>
          </button>
          <nav aria-label="Main navigation">
            {[
              "Screener",
              "Saved screens",
              "Watchlist",
              "Compare",
              "Data & setup",
            ].map((t) => (
              <button
                key={t}
                className={!company && tab === t ? "active" : ""}
                onClick={() => {
                  setCompany(null);
                  setTab(t);
                  if (t === "Watchlist") {
                    setScope("watch");
                    run("", true);
                    setSearch("");
                    setSector("all");
                  }
                }}
              >
                {t}
                {t === "Watchlist" && <small>{workspace.watch.length}</small>}
                {t === "Compare" && selected.length > 0 && (
                  <small>{selected.length}</small>
                )}
              </button>
            ))}
          </nav>
          <div className="header-controls">
            <div
              className="mode-toggle"
              role="group"
              aria-label="Workspace experience mode"
            >
              <button
                className={mode === "guided" ? "active" : ""}
                onClick={() => update("mode", "guided")}
                title="Plain-English labels, narrative metrics, and progressive accordions"
              >
                Guided View
              </button>
              <button
                className={mode === "pro" ? "active" : ""}
                onClick={() => update("mode", "pro")}
                title="Dense multi-column tables, inline query builder, and expanded statements"
              >
                Pro Analyst
              </button>
            </div>
            <button
              aria-label="Toggle color theme"
              onClick={() =>
                update("theme", workspace.theme === "dark" ? "light" : "dark")
              }
              title="Switch between high-contrast Light and calm Dark slate theme"
            >
              {workspace.theme === "dark" ? "☀ Light" : "☾ Calm Dark"}
            </button>
            {(tab !== "Compare" || company) && (
              <button
                className={`provenance-pill ${health?.tokenConfigured && priced > 0 ? "ok" : ""}`}
                onClick={() =>
                  health?.tokenConfigured
                    ? load("quotes")
                    : setTab("Data & setup")
                }
                title={`Quotes retrieved: ${asOfStamp || "time unknown"}. Active-rule coverage: ${screening.evaluated} evaluated, ${screening.notEvaluated.length} not evaluated. Click to refresh quotes.`}
              >
                <i />
                {health?.tokenConfigured
                  ? viewportSyncing
                    ? "Syncing Visible P/E & ROE…"
                    : priced > 0
                      ? "Quotes loaded · see data coverage"
                      : "Token Ready · Click to Fetch Quotes"
                  : "Setup Needed · Configure Token"}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Command Palette Modal (Cmd+K / Ctrl+K) */}
      {cmdOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setCmdOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Global Command Palette"
        >
          <div className="cmd-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cmd-modal-header">
              <span>⌕</span>
              <input
                ref={cmdInputRef}
                value={cmdInput}
                onChange={(e) => setCmdInput(e.target.value)}
                placeholder="Find any company or strategy (e.g. TCS, Quality, ROCE)..."
                aria-label="Command palette search"
              />
              <button onClick={() => setCmdOpen(false)}>Esc</button>
            </div>
            <div className="cmd-modal-body">
              {!cmdInput.trim() ? (
                <>
                  <p className="cmd-section-title">
                    Recently Inspected Tickers
                  </p>
                  <div className="starter-group">
                    {(workspace.recentTickers || STARTER.slice(0, 5)).map(
                      (sym) => (
                        <button
                          key={sym}
                          className="chip ticker-chip"
                          onClick={() => openCompany(sym)}
                        >
                          {sym} →
                        </button>
                      ),
                    )}
                  </div>
                  {workspace.watch.length > 0 && (
                    <>
                      <p className="cmd-section-title">
                        Your Watchlist Bookmarks ({workspace.watch.length})
                      </p>
                      <div className="starter-group">
                        {workspace.watch.map((sym) => (
                          <button
                            key={sym}
                            className="chip ticker-chip"
                            onClick={() => openCompany(sym)}
                          >
                            ★ {sym}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <p className="cmd-section-title">
                    One-Click Strategy Screens
                  </p>
                  {PRESETS.slice(1, 7).map((p) => (
                    <button
                      key={p.name}
                      className="cmd-item"
                      onClick={() => {
                        applyPreset(p);
                        setCmdOpen(false);
                      }}
                    >
                      <span>
                        <b>{p.name}</b> —{" "}
                        <small className="muted">{p.description}</small>
                      </span>
                      <span className="signal-pill strong">{p.badge}</span>
                    </button>
                  ))}
                </>
              ) : (
                <>
                  <p className="cmd-section-title">
                    Matching Instruments ({cmdMatches.length} shown)
                  </p>
                  {PRESETS.filter((p) =>
                    `${p.name} ${p.description} ${p.query}`
                      .toLowerCase()
                      .includes(debouncedCmd.toLowerCase()),
                  ).map((p) => (
                    <button
                      className="cmd-item"
                      key={p.name}
                      onClick={() => {
                        applyPreset(p);
                        setCmdOpen(false);
                      }}
                    >
                      Strategy: {p.name}
                    </button>
                  ))}
                  {cmdMatches.length ? (
                    cmdMatches.map((item) => (
                      <button
                        key={item.symbol}
                        className="cmd-item"
                        onClick={() => openCompany(item.symbol)}
                      >
                        <span>
                          <b>{item.name}</b>{" "}
                          <small className="muted">
                            ({item.symbol} · NSE · {item.sector || "Equity"})
                          </small>
                        </span>
                        <span>
                          {item.price != null
                            ? `₹${fmt(item.price)}`
                            : "Inspect →"}
                        </span>
                      </button>
                    ))
                  ) : (
                    <p className="muted tiny">
                      No matching NSE symbols for “{cmdInput}”. Try searching by
                      prefix or apply as a table filter.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tier 2 Collapsible Side Filter Drawer */}
      {drawerOpen && (
        <div
          className="drawer-backdrop"
          onClick={() => setDrawerOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Fundamental Filter Drawer"
        >
          <div className="filter-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="sectionhead">
              <div>
                <p className="eyebrow">FILTERS</p>
                <h2>Customize Fundamental Buckets</h2>
              </div>
              <button onClick={() => setDrawerOpen(false)}>Close ×</button>
            </div>
            <p className="muted tiny" style={{ margin: 0 }}>
              Select plain-English fundamental buckets or adjust threshold
              sliders. StockScope automatically compiles boolean query rules.
            </p>
            {BUCKET_FILTERS.map((b) => (
              <div className="bucket-card" key={b.id}>
                <p className="eyebrow">{b.category}</p>
                <h4>{b.label}</h4>
                <div className="bucket-options">
                  {b.options.map((opt) => {
                    const active = (bucketSelections[b.id] || "") === opt.query;
                    return (
                      <button
                        key={opt.label}
                        className={active ? "chip active" : "chip"}
                        onClick={() =>
                          setBucketSelections((prev) => ({
                            ...prev,
                            [b.id]: opt.query,
                          }))
                        }
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="bucket-card">
              <p className="eyebrow">VISUAL RANGE SLIDERS</p>
              <h4>Minimum Return on Equity (ROE ≥ {sliderRoe}%)</h4>
              <input
                type="range"
                min="0"
                max="30"
                step="1"
                value={sliderRoe}
                onChange={(e) => setSliderRoe(Number(e.target.value))}
                style={{ width: "100%" }}
              />
              <h4 style={{ marginTop: 12 }}>
                Maximum P/E Ceiling (
                {sliderPeMax >= 100 ? "No Ceiling" : `P/E ≤ ${sliderPeMax}`})
              </h4>
              <input
                type="range"
                min="8"
                max="100"
                step="2"
                value={sliderPeMax}
                onChange={(e) => setSliderPeMax(Number(e.target.value))}
                style={{ width: "100%" }}
              />
            </div>
            <div className="actions" style={{ marginTop: "auto" }}>
              <button className="primary" onClick={applyTier2Drawer}>
                Apply Selected Filters →
              </button>
              <button onClick={resetTier2Drawer}>Reset All</button>
            </div>
          </div>
        </div>
      )}

      <main>
        {storageError && (
          <div role="alert" className="notice error">
            {storageError}
          </div>
        )}
        {error && (
          <div role="alert" className="notice error">
            <span>{error}</span>
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              ×
            </button>
          </div>
        )}
        {message && (
          <div role="status" className="notice success">
            <span>{message}</span>
            <div className="actions">
              {previousFundamentals && (
                <button onClick={undoLastImport}>Undo Last Import ↺</button>
              )}
              <button
                aria-label="Dismiss notification"
                onClick={() => setMessage("")}
              >
                ×
              </button>
            </div>
          </div>
        )}

        {company && !stock ? (
          !catalog.length && !error ? (
            <CompanyLoading
              symbol={company}
              message="Loading company catalogue…"
            />
          ) : (
            <section className="panel" role="status">
              <h2>{company}</h2>
              <p>
                {error
                  ? "Company catalogue could not be loaded."
                  : "This company is not in the loaded catalogue."}
              </p>
              <button onClick={() => setCompany(null)}>Open screener</button>
            </section>
          )
        ) : stock ? (
          <Suspense
            key={stock.symbol}
            fallback={
              <CompanyLoading symbol={stock.symbol} name={stock.name} />
            }
          >
            <Company
              key={stock.symbol}
              stock={stock}
              peers={companyPeers}
              mode={mode}
              onToggleMode={(m) => update("mode", m)}
              onSelectCompany={openCompany}
              onBack={() => setCompany(null)}
              watched={workspace.watch.includes(stock.symbol)}
              onWatch={() => watch(stock.symbol)}
              compared={selected.includes(stock.symbol)}
              comparisonFull={selected.length >= 4}
              onCompare={() => compare(stock.symbol)}
              backLabel={tab === "Compare" ? "Compare" : "Stocks"}
              notes={workspace.notes[stock.symbol] || ""}
              onNote={(v) =>
                update("notes", (n) => ({ ...n, [stock.symbol]: v }))
              }
              onQuote={(s, q) =>
                setQuotes((old) => ({ ...old, [s]: mergeStockData(old[s], q) }))
              }
              onRatios={(s, r) =>
                setRatios((old) => ({
                  ...old,
                  [s]: mergeStockData(old[s], r),
                }))
              }
            />
          </Suspense>
        ) : (
          <>
            {["Screener", "Watchlist"].includes(tab) && (
              <>
                {/* Layer 1: Command Search & Cold-Start Starter Strip */}
                <section
                  className="command-hero"
                  aria-label="Command Search and Quick Starters"
                >
                  <div className="command-row">
                    <div className="cmd-search-box">
                      <span className="cmd-icon">⌕</span>
                      <input
                        aria-label="Search companies or open Command Palette"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search these results by company or ticker"
                      />
                      <button
                        className="cmd-kbd"
                        onClick={() => setCmdOpen(true)}
                        title="Open Command Palette (⌘K / Ctrl+K)"
                      >
                        ⌘K Palette
                      </button>
                    </div>
                    <div className="actions">
                      <button
                        disabled={!!busy || !universe.length}
                        onClick={() => load("quotes")}
                        className="primary"
                      >
                        {busy === "quotes"
                          ? `Refreshing (${progress})…`
                          : "↻ Refresh Prices"}
                      </button>
                      <button
                        disabled={!!busy || !universe.length}
                        onClick={() => load("ratios")}
                        title="Attempts fundamentals for every instrument in the selected universe; unavailable inputs remain not evaluated"
                      >
                        {busy === "ratios"
                          ? `Batching Ratios (${progress})…`
                          : "Complete this screen’s data"}
                      </button>
                      {busy && (
                        <button onClick={() => task.current?.abort()}>
                          Stop
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="starter-strip">
                    <div className="starter-group">
                      <span className="starter-label">Trending NSE:</span>
                      {STARTER.slice(0, 6).map((sym) => (
                        <button
                          key={sym}
                          className="chip ticker-chip"
                          onClick={() => openCompany(sym)}
                          title={`Open ${sym} conviction scorecard`}
                        >
                          {sym}
                        </button>
                      ))}
                    </div>
                  </div>
                  <section
                    className="market-overview"
                    aria-label="Market indices and commodities"
                  >
                    <div className="market-overview-heading">
                      <span className="starter-label">Market overview</span>
                      {overviewTime && (
                        <small className="muted">Checked {overviewTime}</small>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setMarketOverviewRefresh((refresh) => refresh + 1)
                        }
                        disabled={
                          marketOverviewLoading || !health?.tokenConfigured
                        }
                        aria-label="Refresh market overview"
                      >
                        {marketOverviewLoading ? "Loading…" : "↻ Refresh"}
                      </button>
                    </div>
                    <div className="market-overview-cards">
                      {MARKET_OVERVIEW.map((instrument) => {
                        const quote = marketOverview.find(
                          (row) => row.id === instrument.id,
                        );
                        const unavailable =
                          quote?.error ||
                          (marketOverviewLoading
                            ? "Loading live quote…"
                            : !health?.tokenConfigured
                              ? "Configure Upstox access to load quotes"
                              : marketOverviewError || "Quote unavailable");
                        return (
                          <div
                            className="market-overview-card"
                            key={instrument.id}
                          >
                            <span>
                              {instrument.label}
                              {quote?.expiry && (
                                <small className="contract-expiry">
                                  MCX · {contractDate.format(quote.expiry)}
                                </small>
                              )}
                            </span>
                            <strong>
                              {typeof quote?.price === "number"
                                ? instrument.unit === "₹/bbl"
                                  ? `₹${marketNumber.format(quote.price)}/bbl`
                                  : marketNumber.format(quote.price)
                                : "—"}
                            </strong>
                            <small>
                              {typeof quote?.change === "number" ? (
                                <span
                                  className={
                                    quote.change > 0
                                      ? "positive"
                                      : quote.change < 0
                                        ? "negative"
                                        : ""
                                  }
                                >
                                  {quote.difference > 0
                                    ? "▲ +"
                                    : quote.difference < 0
                                      ? "▼ "
                                      : ""}
                                  {marketNumber.format(quote.difference)}
                                  {" ("}
                                  {quote.change > 0 ? "+" : ""}
                                  {marketNumber.format(quote.change)}%)
                                </span>
                              ) : quote?.price != null ? (
                                "Previous close unavailable"
                              ) : (
                                unavailable
                              )}
                            </small>
                          </div>
                        );
                      })}
                    </div>
                    {marketOverviewError && marketOverview.length > 0 && (
                      <p className="market-overview-error" role="alert">
                        Refresh failed: {marketOverviewError}
                      </p>
                    )}
                  </section>
                </section>

                {/* Top-Level 4-Card KPI Summary */}
                <section className="stats">
                  <div>
                    <span>Active Universe Scope</span>
                    <strong>{rows.length.toLocaleString("en-IN")}</strong>
                    <small>
                      {" "}
                      / {catalog.length.toLocaleString("en-IN")} NSE
                    </small>
                  </div>
                  <div>
                    <span>Quote snapshots</span>
                    <strong>
                      {priced}
                      <small> / {rows.length}</small>
                    </strong>
                  </div>
                  <div>
                    <span>Evaluated against every active rule</span>
                    <strong>
                      {coverage}
                      <small>
                        {" "}
                        / {rows.length}
                        {viewportSyncing ? " (syncing page…)" : ""}
                      </small>
                    </strong>
                  </div>
                  <div>
                    <span>Matching Screen Criteria</span>
                    <strong className="positive">{result.length}</strong>
                  </div>
                </section>

                <div className="workspace">
                  <aside>
                    <p className="eyebrow">CURATED STRATEGY TEMPLATES</p>
                    {PRESETS.slice(0, showStrategies ? PRESETS.length : 4).map(
                      (p, i) => (
                        <button
                          className={
                            applied === p.query ? "preset active" : "preset"
                          }
                          key={p.name}
                          onClick={() => applyPreset(p)}
                        >
                          <span className="preseticon">
                            {
                              [
                                "▦",
                                "◇",
                                "↗",
                                "◉",
                                "⌁",
                                "+",
                                "★",
                                "🛡",
                                "▲",
                                "◈",
                                "❖",
                                "↺",
                              ][i % 12]
                            }
                          </span>
                          <span>
                            <b>{p.name}</b>
                            <small>{p.description}</small>
                          </span>
                        </button>
                      ),
                    )}
                    <button
                      onClick={() => setShowStrategies((value) => !value)}
                    >
                      {showStrategies ? "Fewer strategies" : "More strategies"}
                    </button>
                    <div className="asidefoot">
                      <span className="eyebrow">IMPORT DATA</span>
                      <p className="muted tiny">
                        Import custom CSV/JSON ratios or back up your browser
                        workspace.
                      </p>
                      <button
                        className="textbutton"
                        onClick={() => setTab("Data & setup")}
                      >
                        Open 3-Step Import Wizard →
                      </button>
                    </div>
                  </aside>

                  <div className="content">
                    {/* EASY NO-CODE FILTER BUILDER (Replaces intimidating raw Boolean Formula Engine) */}
                    {customModalOpen && (
                      <section
                        className="panel easy-builder-panel"
                        aria-label="Easy Filter Builder"
                      >
                        <div className="sectionhead">
                          <div>
                            <h2>
                              Build Your Own Stock Filter in Plain English
                            </h2>
                            <p className="muted tiny" style={{ marginTop: 4 }}>
                              Tap any everyday goal below to mix and match, or
                              pick a metric in the sentence bar — we handle the
                              math automatically.
                            </p>
                          </div>
                          <div className="actions">
                            <span className="match-count-badge">
                              ✓ Matches {result.length} stocks right now
                            </span>
                            {customModalOpen && (
                              <button onClick={() => setCustomModalOpen(false)}>
                                Minimize Builder −
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Step 1: 1-Click Everyday Goal Cards */}
                        <span className="starter-label">
                          1. Pick What Matters to You (Click to Toggle On or
                          Off):
                        </span>
                        <div className="goal-cards-grid">
                          {EASY_GOALS.map((g) => {
                            const isSelected = easyRules.some(
                              (r) => r.id === g.id,
                            );
                            return (
                              <button
                                key={g.id}
                                className={`goal-card ${isSelected ? "active" : ""}`}
                                onClick={() => toggleEasyGoal(g)}
                                aria-pressed={isSelected}
                              >
                                <span className="goal-card-title">
                                  <span>{g.title}</span>
                                  <span>{isSelected ? "✓ Added" : "+"}</span>
                                </span>
                                <span className="goal-card-desc">{g.desc}</span>
                              </button>
                            );
                          })}
                        </div>

                        {/* Step 2: Fill-in-the-Blank Sentence Rule Composer */}
                        <div className="sentence-builder">
                          <div className="sentence-row">
                            <span className="sentence-label">
                              2. Or add a custom rule: Show stocks where
                            </span>
                            <select
                              aria-label="Choose financial metric"
                              value={builderMetric}
                              onChange={(e) => {
                                const mKey = e.target.value;
                                setBuilderMetric(mKey);
                                const m = EASY_METRICS[mKey];
                                if (m) {
                                  setBuilderOp(m.defaultOp);
                                  setBuilderVal(m.defaultVal);
                                }
                              }}
                            >
                              {Object.entries(EASY_METRICS).map(([k, meta]) => (
                                <option key={k} value={k}>
                                  {meta.label}
                                </option>
                              ))}
                            </select>

                            <select
                              aria-label="Choose comparison condition"
                              value={builderOp}
                              onChange={(e) => setBuilderOp(e.target.value)}
                            >
                              <option value=">">is greater than (&gt;)</option>
                              <option value="<">is less than (&lt;)</option>
                              <option value=">=">is at least (≥)</option>
                              <option value="<=">is at most (≤)</option>
                            </select>

                            <input
                              type="number"
                              aria-label="Rule threshold value"
                              value={builderVal}
                              onChange={(e) => setBuilderVal(e.target.value)}
                              style={{ width: 96 }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") addSentenceRule();
                              }}
                            />
                            <span className="muted tiny">
                              {currentMetricMeta.unit}
                            </span>

                            <button
                              className="primary"
                              onClick={() => addSentenceRule()}
                            >
                              + Add Rule
                            </button>
                          </div>

                          <div className="sentence-hint-bar">
                            <span className="muted tiny">
                              💡 {currentMetricMeta.tip}
                            </span>
                            <div className="starter-group">
                              <span className="starter-label">
                                Quick Values:
                              </span>
                              {currentMetricMeta.suggestions.map((sug) => (
                                <button
                                  key={sug.label}
                                  className="chip"
                                  onClick={() => {
                                    setBuilderOp(sug.op);
                                    setBuilderVal(sug.val);
                                    addSentenceRule(
                                      sug.op,
                                      sug.val,
                                      sug.extra || "",
                                    );
                                  }}
                                >
                                  {sug.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Active Plain-English Rule Summary & Save Bar */}
                        {(easyRules.length > 0 || applied) && (
                          <div className="active-rules-box">
                            <div
                              className="sectionhead"
                              style={{ marginBottom: 6 }}
                            >
                              <div className="actions">
                                <span className="starter-label">
                                  Your Active Rules:
                                </span>
                                {easyRules.length > 1 && (
                                  <div
                                    className="mode-toggle"
                                    role="group"
                                    aria-label="How to combine rules"
                                  >
                                    <button
                                      className={
                                        easyJoinMode === "AND" ? "active" : ""
                                      }
                                      onClick={() =>
                                        syncEasyRules(easyRules, "AND")
                                      }
                                    >
                                      Match ALL Rules (Strict)
                                    </button>
                                    <button
                                      className={
                                        easyJoinMode === "OR" ? "active" : ""
                                      }
                                      onClick={() =>
                                        syncEasyRules(easyRules, "OR")
                                      }
                                    >
                                      Match ANY Rule (Flexible)
                                    </button>
                                  </div>
                                )}
                              </div>
                              <div className="actions">
                                <input
                                  aria-label="Screen name"
                                  value={screenName}
                                  onChange={(e) =>
                                    setScreenName(e.target.value)
                                  }
                                  placeholder="Name this filter to save…"
                                  maxLength={80}
                                />
                                <button onClick={saveScreen}>
                                  ★ Save Filter
                                </button>
                                <button onClick={() => syncEasyRules([])}>
                                  Clear All ×
                                </button>
                              </div>
                            </div>

                            {easyRules.length > 0 ? (
                              <div className="rule-chip-list">
                                {easyRules.map((r, idx) => (
                                  <React.Fragment key={r.id}>
                                    {idx > 0 && (
                                      <span
                                        className="muted tiny"
                                        style={{ alignSelf: "center" }}
                                      >
                                        {easyJoinMode}
                                      </span>
                                    )}
                                    <span className="easy-rule-chip">
                                      {r.label}
                                      <button
                                        aria-label={`Remove ${r.label}`}
                                        onClick={() => removeEasyRule(r.id)}
                                      >
                                        ×
                                      </button>
                                    </span>
                                  </React.Fragment>
                                ))}
                              </div>
                            ) : (
                              <p
                                className="muted tiny"
                                style={{ margin: "4px 0 0" }}
                              >
                                Active filter: <b>{applied}</b>
                              </p>
                            )}
                          </div>
                        )}

                        {queryError && (
                          <p className="negative" role="alert">
                            {queryError}
                          </p>
                        )}

                        {/* Optional collapsed raw formula editor for power users */}
                        <details style={{ marginTop: 8 }}>
                          <summary className="muted tiny">
                            ⚙️ Power User: View or edit raw formula text (
                            {applied || "no formula active"})
                          </summary>
                          <div style={{ marginTop: 10 }}>
                            <textarea
                              id="query"
                              spellCheck={false}
                              value={query}
                              onChange={(e) => setQuery(e.target.value)}
                              placeholder="Example: ROCE > 15 AND PE > 0 AND PE < 25"
                              rows={2}
                              onKeyDown={(e) => {
                                if (
                                  (e.ctrlKey || e.metaKey) &&
                                  e.key === "Enter"
                                )
                                  run();
                              }}
                            />
                            <div className="actions" style={{ marginTop: 8 }}>
                              <button className="primary" onClick={() => run()}>
                                Run Custom Formula →
                              </button>
                              <button onClick={() => run("", true)}>
                                Clear Formula
                              </button>
                            </div>
                          </div>
                        </details>
                      </section>
                    )}

                    {/* Primary Results Panel with Tier 1 Bar */}
                    <section className="panel resultpanel">
                      <div className="tier1-bar">
                        <div className="tier1-controls">
                          <select
                            aria-label="Universe"
                            value={scope}
                            onChange={(e) => {
                              setScope(e.target.value);
                              setSector("all");
                            }}
                          >
                            <option value="all">
                              Universe: All NSE ({catalog.length})
                            </option>
                            <option value="starter">
                              Universe: Top 10 Large Caps
                            </option>
                            <option value="watch">
                              Universe: My Watchlist ({workspace.watch.length})
                            </option>
                            <option value="imported">
                              Universe: Imported (
                              {workspace.fundamentals.length})
                            </option>
                          </select>

                          {sectors.length > 1 && (
                            <select
                              aria-label="Sector"
                              value={sector}
                              onChange={(e) => setSector(e.target.value)}
                            >
                              <option value="all">All Sectors</option>
                              {sectors.map((s) => (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              ))}
                            </select>
                          )}

                          <div
                            className="cap-buckets"
                            role="group"
                            aria-label="Market Cap Bucket"
                          >
                            {[
                              ["all", "All Caps"],
                              ["large", "Large Cap"],
                              ["mid", "Mid Cap"],
                              ["small", "Small Cap"],
                            ].map(([id, label]) => (
                              <button
                                key={id}
                                className={capBucket === id ? "active" : ""}
                                onClick={() => setCapBucket(id)}
                              >
                                {label}
                              </button>
                            ))}
                          </div>

                          <button onClick={() => setDrawerOpen(true)}>
                            ⚙ Quick Sliders Drawer
                          </button>

                          <button
                            className={customModalOpen ? "primary" : ""}
                            onClick={() => setCustomModalOpen((prev) => !prev)}
                          >
                            Custom filter
                          </button>
                        </div>

                        <div className="view-bar">
                          <div
                            className="column-views"
                            role="group"
                            aria-label="Column views"
                          >
                            {views.map(({ name, fields }) => (
                              <button
                                key={name}
                                aria-pressed={activeView.name === name}
                                onClick={() => update("columnView", name)}
                                title={fields
                                  .map((k) => FIELDS[k][0])
                                  .join(", ")}
                              >
                                {name}
                              </button>
                            ))}
                          </div>
                          <div className="actions">
                            <details className="columnpicker">
                              <summary>
                                Columns ({columns.length}/
                                {Object.keys(FIELDS).length})
                              </summary>
                              <div>
                                <div
                                  className="actions"
                                  style={{ marginBottom: 8 }}
                                >
                                  <button
                                    onClick={() =>
                                      update("columnView", "Overview")
                                    }
                                  >
                                    Core 5
                                  </button>
                                  <button
                                    onClick={() =>
                                      customizeColumns(Object.keys(FIELDS))
                                    }
                                  >
                                    All 17
                                  </button>
                                </div>
                                {Object.entries(FIELDS).map(
                                  ([k, [name, u]]) => (
                                    <label key={k}>
                                      <input
                                        type="checkbox"
                                        checked={columns.includes(k)}
                                        disabled={
                                          columns.length === 1 &&
                                          columns.includes(k)
                                        }
                                        onChange={() =>
                                          customizeColumns(
                                            columns.includes(k)
                                              ? columns.filter((x) => x !== k)
                                              : [...columns, k],
                                          )
                                        }
                                      />
                                      <span>
                                        {name}{" "}
                                        <small className="muted">({u})</small>
                                      </span>
                                    </label>
                                  ),
                                )}
                              </div>
                            </details>

                            <button
                              onClick={() =>
                                download(
                                  "stockscope-results.csv",
                                  csvExport(result, [
                                    "symbol",
                                    "name",
                                    ...columns,
                                    "source",
                                    "asOf",
                                    "ratioRetrievedAt",
                                    "quoteTime",
                                  ]),
                                  "text/csv;charset=utf-8",
                                )
                              }
                              disabled={!result.length}
                            >
                              Export CSV ↓
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Removable Active Filter Pills */}
                      {(applied ||
                        sector !== "all" ||
                        capBucket !== "all" ||
                        search) && (
                        <div className="active-pills-bar">
                          <span className="starter-label">Active Filters:</span>
                          {applied && (
                            <span className="active-pill">
                              {activePresetObj
                                ? `Preset: ${activePresetObj.name}`
                                : easyRules.length
                                  ? `${easyRules.length} Easy Rule${easyRules.length > 1 ? "s" : ""} Active`
                                  : `Rule: ${applied}`}
                              <button
                                aria-label="Clear query filter"
                                onClick={() => run("", true)}
                              >
                                ×
                              </button>
                            </span>
                          )}
                          {sector !== "all" && (
                            <span className="active-pill">
                              Sector: {sector}
                              <button
                                aria-label="Clear sector filter"
                                onClick={() => setSector("all")}
                              >
                                ×
                              </button>
                            </span>
                          )}
                          {capBucket !== "all" && (
                            <span className="active-pill">
                              Cap: {capBucket.toUpperCase()}
                              <button
                                aria-label="Clear market cap filter"
                                onClick={() => setCapBucket("all")}
                              >
                                ×
                              </button>
                            </span>
                          )}
                          {search && (
                            <span className="active-pill">
                              Search: “{search}”
                              <button
                                aria-label="Clear search"
                                onClick={() => setSearch("")}
                              >
                                ×
                              </button>
                            </span>
                          )}
                          <button
                            className="chip"
                            onClick={() => {
                              run("", true);
                              setSector("all");
                              setCapBucket("all");
                              setSearch("");
                            }}
                          >
                            Clear All ×
                          </button>
                        </div>
                      )}

                      {/* Quick Session Chips */}
                      <div className="datarow">
                        <div className="starter-group">
                          <button
                            className={
                              sort.key === "marketCap" && !sort.asc
                                ? "chip active"
                                : "chip"
                            }
                            aria-pressed={sort.key === "marketCap" && !sort.asc}
                            onClick={() => {
                              setSort({ key: "marketCap", asc: false });
                              setPage(1);
                            }}
                          >
                            Market cap ↓
                          </button>
                          {QUICK.map((c) => (
                            <button
                              key={c[0]}
                              className={
                                applied === c[1] ? "chip active" : "chip"
                              }
                              onClick={() => quick(c)}
                            >
                              {c[0]}
                            </button>
                          ))}
                        </div>
                        <span role="status" className="muted tiny">
                          {busy
                            ? `Batch-loading ${busy}: ${progress}`
                            : viewportSyncing
                              ? `Loading fundamentals · ${pendingRatios.length} companies remaining`
                              : `${result.length} matches; ${screening.evaluated - result.length} failed; ${screening.notEvaluated.length} not evaluated across all active conditions`}
                        </span>
                      </div>

                      {(visibleFunds > 0 ||
                        (!busy && !viewportSyncing && missingPage.length > 0) ||
                        busy === "missing") && (
                        <div className="page-coverage actions">
                          {visibleFunds > 0 && (
                            <span>
                              N/A · Company ratios do not apply to{" "}
                              {visibleFunds}{" "}
                              {visibleFunds === 1 ? "fund" : "funds"} on this
                              page.
                            </span>
                          )}
                          {!busy &&
                            !viewportSyncing &&
                            missingPage.length > 0 && (
                              <>
                                <span>
                                  {missingPage.length}{" "}
                                  {missingPage.length === 1
                                    ? "company is"
                                    : "companies are"}{" "}
                                  missing market cap, P/E or ROE.
                                </span>
                                {health?.tokenConfigured && (
                                  <button onClick={() => load("missing")}>
                                    Retry missing data
                                  </button>
                                )}
                              </>
                            )}
                          {busy === "missing" && (
                            <span>Retrying missing data · {progress}</span>
                          )}
                        </div>
                      )}
                      <details className="coverage-details">
                        <summary>
                          Data coverage: {screening.evaluated} /{" "}
                          {screeningPopulation.length} fully evaluated
                        </summary>
                        {catalog.some((r) => r.marketCapAsOf) && (
                          <p>
                            {rows
                              .filter((r) => !isFund(r) && r.marketCap > 0)
                              .length.toLocaleString("en-IN")}{" "}
                            companies in this universe have market cap data. NSE
                            closing estimates from{" "}
                            {catalog.find((r) => r.marketCapAsOf).marketCapAsOf}{" "}
                            fill gaps until company figures load. Unavailable
                            values sort last.
                          </p>
                        )}
                        <p>
                          {screening.fields.length
                            ? "Missing, invalid and unsuitable inputs prevent evaluation. Scrolling can load data, so matches remain provisional until coverage is complete."
                            : "No metric conditions are active. This count describes eligibility with no rules; it does not measure fundamental completeness."}
                        </p>
                        {Object.entries(screening.missing).map(
                          ([key, count]) => (
                            <p key={key}>
                              {FIELDS[key]?.[0]}: {count} instruments lack a
                              usable input
                            </p>
                          ),
                        )}
                      </details>
                      {debouncedSearch &&
                        allRows.some(
                          (r) =>
                            r.symbol.toLowerCase() ===
                            debouncedSearch.toLowerCase(),
                        ) && (
                          <button
                            onClick={() =>
                              openCompany(debouncedSearch.toUpperCase())
                            }
                          >
                            Open {debouncedSearch.toUpperCase()} research across
                            all companies
                          </button>
                        )}
                      <p className="muted tiny">
                        Scroll horizontally for more metrics. Company identity
                        stays visible.
                      </p>
                      <div
                        className="tablewrap"
                        tabIndex={0}
                        aria-label="Screen results, scroll horizontally"
                      >
                        <table className="results">
                          <thead>
                            <tr>
                              <th aria-label="Compare selection" />
                              <th
                                aria-sort={
                                  sort.key === "name"
                                    ? sort.asc
                                      ? "ascending"
                                      : "descending"
                                    : "none"
                                }
                              >
                                <button onClick={() => sortBy("name")}>
                                  <span>
                                    Company{" "}
                                    {sort.key === "name"
                                      ? sort.asc
                                        ? "↑"
                                        : "↓"
                                      : ""}
                                  </span>
                                  <small>Ticker · Sector</small>
                                </button>
                              </th>
                              <th className="signal-cell">
                                <span>Signal / Match Driver</span>
                                <small>Click for rules &amp; sources</small>
                              </th>
                              {columns.map((k) => (
                                <th
                                  key={k}
                                  aria-sort={
                                    sort.key === k
                                      ? sort.asc
                                        ? "ascending"
                                        : "descending"
                                      : "none"
                                  }
                                >
                                  <button onClick={() => sortBy(k)}>
                                    <span>
                                      {FIELDS[k][0]}{" "}
                                      {sort.key === k
                                        ? sort.asc
                                          ? "↑"
                                          : "↓"
                                        : ""}
                                    </span>
                                    <small>{FIELDS[k][1]}</small>
                                  </button>
                                </th>
                              ))}
                              <th>
                                <span>52W Trajectory</span>
                                <small>Range & Sparkline</small>
                              </th>
                              <th>Watch</th>
                            </tr>
                          </thead>
                          <tbody>
                            {busy === "quotes" && !priced
                              ? Array.from({ length: 6 }).map((_, idx) => (
                                  <tr key={idx}>
                                    <td colSpan={columns.length + 5}>
                                      <div className="skeleton" />
                                    </td>
                                  </tr>
                                ))
                              : visible.map((r) => {
                                  const signal = computeSignalValue(
                                    r,
                                    applied,
                                    screening.fields,
                                  );
                                  const spark = buildSparklinePoints(r);
                                  const isRatioPending =
                                    pendingRatios.includes(r.symbol) ||
                                    (busy === "quotes" && !isFund(r)) ||
                                    (busy === "missing" && needsCoreData(r));
                                  return (
                                    <tr key={r.symbol}>
                                      <td>
                                        <input
                                          type="checkbox"
                                          aria-label={"Compare " + r.symbol}
                                          checked={selected.includes(r.symbol)}
                                          disabled={
                                            selected.length >= 4 &&
                                            !selected.includes(r.symbol)
                                          }
                                          onChange={() => compare(r.symbol)}
                                        />
                                      </td>
                                      <td>
                                        <button
                                          className="companylink"
                                          onClick={() => openCompany(r.symbol)}
                                        >
                                          {r.name}
                                        </button>
                                        <small>
                                          {r.symbol}{" "}
                                          <span>
                                            ·{" "}
                                            {isFund(r)
                                              ? r.instrumentType
                                              : r.sector || "NSE"}
                                          </span>
                                        </small>
                                      </td>
                                      <td className="signal-cell">
                                        <button
                                          type="button"
                                          aria-haspopup="dialog"
                                          aria-label={`${r.symbol} · ${signal.text} · Show signal details`}
                                          title={signal.rule}
                                          onClick={() =>
                                            setSignalSymbol(r.symbol)
                                          }
                                          className={`signal-pill ${signal.tone}`}
                                        >
                                          {signal.text}
                                          {signal.matches.length > 1 && (
                                            <span className="signal-count">
                                              +{signal.matches.length - 1}
                                            </span>
                                          )}
                                        </button>
                                      </td>
                                      {columns.map((k) => (
                                        <td
                                          className="num-cell"
                                          key={k}
                                          title={
                                            isFund(r) && !quoteFields.has(k)
                                              ? "Company fundamentals do not apply to funds."
                                              : k === "marketCap"
                                                ? r.marketCapSource
                                                  ? `Company market cap in ₹ crore · ${r.marketCapSource}${r.marketCapAsOf ? " · as of " + r.marketCapAsOf : ""}${r.marketCapRetrievedAt ? " · retrieved " + formatAsOfTime(r.marketCapRetrievedAt) : ""}`
                                                  : r.marketCap != null
                                                    ? "Company market cap in ₹ crore"
                                                    : "Company market cap unavailable. Retry loading ratios or import marketCap in ₹ crore."
                                                : JSON.stringify(
                                                    metricProvenance(r, k),
                                                  )
                                          }
                                        >
                                          {isFund(r) && !quoteFields.has(k) ? (
                                            <span className="muted tiny">
                                              N/A
                                            </span>
                                          ) : k === "change" && r[k] != null ? (
                                            <span
                                              className={`delta-pill ${r[k] >= 0 ? "positive" : "negative"}`}
                                            >
                                              {fmtDelta(r[k])}
                                            </span>
                                          ) : r[k] == null &&
                                            isRatioPending &&
                                            !quoteFields.has(k) &&
                                            metricState(r, k) !==
                                              "not-applicable" ? (
                                            <div
                                              className="skeleton"
                                              aria-label="Loading fundamentals"
                                              style={{
                                                width: 48,
                                                height: 14,
                                                marginLeft: "auto",
                                              }}
                                            />
                                          ) : (
                                            fmtCompact(r[k], k)
                                          )}
                                        </td>
                                      ))}
                                      <td>
                                        {spark ? (
                                          <div
                                            className="sparkline-wrap"
                                            title={
                                              spark.rangePct != null
                                                ? `At ${spark.rangePct.toFixed(0)}% of 52-week range`
                                                : "Session trajectory"
                                            }
                                          >
                                            <svg
                                              width="76"
                                              height="22"
                                              viewBox="0 0 76 22"
                                              aria-hidden="true"
                                            >
                                              <polyline
                                                fill="none"
                                                stroke={
                                                  spark.positive
                                                    ? "#166534"
                                                    : "#991b1b"
                                                }
                                                strokeWidth="1.8"
                                                points={spark.points}
                                              />
                                            </svg>
                                          </div>
                                        ) : (
                                          <span className="muted tiny">—</span>
                                        )}
                                      </td>
                                      <td>
                                        <button
                                          className={
                                            workspace.watch.includes(r.symbol)
                                              ? "star watched"
                                              : "star"
                                          }
                                          aria-label={"Watch " + r.symbol}
                                          aria-pressed={workspace.watch.includes(
                                            r.symbol,
                                          )}
                                          onClick={() => watch(r.symbol)}
                                        >
                                          {workspace.watch.includes(r.symbol)
                                            ? "★"
                                            : "☆"}
                                        </button>
                                      </td>
                                    </tr>
                                  );
                                })}
                          </tbody>
                        </table>
                      </div>

                      {!result.length && (
                        <div className="empty">
                          <h3>
                            {!catalog.length
                              ? error
                                ? "Catalogue could not be loaded"
                                : "Loading company catalogue…"
                              : screening.notEvaluated.length
                                ? "No matches in the evaluated portion"
                                : "No companies matched all active filters"}
                          </h3>
                          <p>
                            {screening.notEvaluated.length > 0 && applied
                              ? "Your screen filters on financial ratios that haven't been loaded across the full universe yet. Click below to batch-load ratios."
                              : easyRules.length > 1 && easyJoinMode === "AND"
                                ? "Combining multiple strict rules narrowed the list to 0. Try switching to 'Match ANY Rule (Flexible)' or removing one rule."
                                : "Try relaxing the strictest threshold, switching to the Top 10 Large Caps starter universe, or clearing filters."}
                          </p>
                          <div
                            className="actions"
                            style={{ justifyContent: "center", marginTop: 14 }}
                          >
                            {easyRules.length > 1 && easyJoinMode === "AND" && (
                              <button
                                className="primary"
                                onClick={() => syncEasyRules(easyRules, "OR")}
                              >
                                Switch to Match ANY Rule (Flexible)
                              </button>
                            )}
                            <button
                              className="primary"
                              onClick={() => load("ratios")}
                            >
                              Complete this screen’s data
                            </button>
                            <button
                              onClick={() => {
                                run("", true);
                                setSearch("");
                                setSector("all");
                                setCapBucket("all");
                              }}
                            >
                              Reset All Filters
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="pagination">
                        <span>
                          Showing{" "}
                          {result.length
                            ? `${(currentPage - 1) * 50 + 1}–${Math.min(currentPage * 50, result.length)}`
                            : "0"}{" "}
                          of {result.length} instruments
                        </span>
                        <div className="actions">
                          <button
                            disabled={currentPage === 1}
                            onClick={() => setPage(currentPage - 1)}
                          >
                            ← Previous
                          </button>
                          <span>
                            Page {currentPage} of {pages}
                          </span>
                          <button
                            disabled={currentPage === pages}
                            onClick={() => setPage(currentPage + 1)}
                          >
                            Next →
                          </button>
                        </div>
                      </div>
                    </section>
                  </div>
                </div>
              </>
            )}

            {tab === "Saved screens" && (
              <div className="cardgrid">
                {workspace.screens.length ? (
                  workspace.screens.map((p) => (
                    <section className="panel" key={p.name}>
                      <p className="eyebrow">SAVED CUSTOM STRATEGY</p>
                      <h2>{p.name}</h2>
                      <pre>{p.query || "All companies"}</pre>
                      <div className="actions">
                        <button
                          className="primary"
                          onClick={() => applyPreset(p)}
                        >
                          Run Strategy →
                        </button>
                        <button
                          onClick={() =>
                            update("screens", (s) =>
                              s.filter((x) => x.name !== p.name),
                            )
                          }
                        >
                          Delete
                        </button>
                      </div>
                    </section>
                  ))
                ) : (
                  <div className="empty panel">
                    <h2>Save your favorite filters here</h2>
                    <p>
                      Open Custom filter to combine metrics and click “Save
                      Filter” for one-click access anytime.
                    </p>
                    <button
                      className="primary"
                      onClick={() => setTab("Screener")}
                    >
                      Open Screener →
                    </button>
                  </div>
                )}
              </div>
            )}

            {tab === "Compare" && (
              <Compare
                rows={selectedRows}
                catalog={catalog}
                selected={selected}
                onSelect={setSelected}
                onToggle={compare}
                onOpen={openCompany}
                watch={workspace.watch}
                recent={workspace.recentTickers}
                status={compareStatus}
                busy={compareBusy}
                mode={mode}
                onRefresh={
                  health?.tokenConfigured
                    ? () => setCompareRefresh((n) => n + 1)
                    : null
                }
              />
            )}

            {tab === "Data & setup" && (
              <div className="cardgrid">
                {/* 3-Step Staged Disclosure Import Wizard */}
                <section className="panel" style={{ gridColumn: "1 / -1" }}>
                  <p className="eyebrow">IMPORT DATA</p>
                  <h2>Import & Validate Fundamental Datasets</h2>
                  <p className="muted tiny">
                    Upload supplemental CSV or JSON fundamentals with automatic
                    column mapping, 5-row schema validation preview, and instant
                    one-click rollback protection.
                  </p>
                  <p className="muted tiny">
                    Units: market cap in ₹ crore; EPS in ₹; growth, returns and
                    yield in percentage points (15 means 15%); P/E, P/B and D/E
                    are ratios. Preview replaces existing imported records for
                    matching symbols. Provider values take precedence where
                    available. Undo restores the entire prior imported dataset.
                    Workspace storage is local to this browser; export backups
                    before clearing browser data.
                  </p>
                  <div className="wizard-steps">
                    <div
                      className={`wizard-step ${wizardStep === 1 ? "active" : ""}`}
                    >
                      Step 1: Select CSV / JSON Source
                    </div>
                    <div
                      className={`wizard-step ${wizardStep === 2 ? "active" : ""}`}
                    >
                      Step 2: Review imported values
                    </div>
                    <div
                      className={`wizard-step ${wizardStep === 3 ? "active" : ""}`}
                    >
                      Step 3: Confirm & Undo Protection
                    </div>
                  </div>

                  <div className="actions" style={{ marginBottom: 14 }}>
                    <label className="button primary">
                      1. Choose CSV or JSON File…
                      <input
                        type="file"
                        accept=".csv,.json"
                        onChange={(e) => importFile(e)}
                        hidden
                      />
                    </label>
                    <button
                      onClick={() =>
                        download(
                          "fundamentals-template.csv",
                          [
                            "symbol",
                            "source",
                            "asOf",
                            "basis",
                            "sector",
                            ...FUND_FIELDS,
                          ].join(",") + "\n",
                          "text/csv",
                        )
                      }
                    >
                      Download CSV Template ↓
                    </button>
                    <button
                      disabled={!workspace.fundamentals.length}
                      onClick={() =>
                        download(
                          "fundamentals-backup.json",
                          JSON.stringify(workspace.fundamentals, null, 2),
                        )
                      }
                    >
                      Export Loaded Fundamentals (
                      {workspace.fundamentals.length})
                    </button>
                    {previousFundamentals && (
                      <button onClick={undoLastImport}>
                        Undo Last Import ↺
                      </button>
                    )}
                  </div>

                  {stagedPreview && wizardStep === 2 && (
                    <div
                      className="bucket-card"
                      style={{ marginTop: 12, marginBottom: 12 }}
                    >
                      <h4>
                        Step 2 Preview: {stagedPreview.fileName} (
                        {stagedPreview.totalRecords} valid rows parsed)
                      </h4>
                      <p className="muted tiny">
                        Catalogue match:{" "}
                        <b>{stagedPreview.matchedCount} matched NSE symbols</b>{" "}
                        · {stagedPreview.unmatchedCount} outside catalogue ·
                        Detected metrics:{" "}
                        {stagedPreview.detectedFields.join(", ") || "metadata"}
                      </p>
                      {stagedPreview.mappedNotes.length > 0 && (
                        <p className="positive tiny">
                          ✓ Automated schema mapping:{" "}
                          {stagedPreview.mappedNotes.join(" · ")}
                        </p>
                      )}
                      <div className="tablewrap" style={{ margin: "10px 0" }}>
                        <table className="density-compact">
                          <thead>
                            <tr>
                              <th>Symbol</th>
                              <th>Source</th>
                              <th>As Of</th>
                              <th>Sector</th>
                              <th>P/E</th>
                              <th>ROE (%)</th>
                              <th>ROCE (%)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {stagedPreview.previewRows.map((r) => (
                              <tr key={r.symbol}>
                                <td>
                                  <b>{r.symbol}</b>
                                </td>
                                <td>{r.source}</td>
                                <td>{r.asOf}</td>
                                <td>{r.sector}</td>
                                <td className="num-cell">{fmt(r.pe)}</td>
                                <td className="num-cell">{fmt(r.roe)}</td>
                                <td className="num-cell">{fmt(r.roce)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="actions">
                        <button
                          className="primary"
                          onClick={commitStagedImport}
                        >
                          ✓ Confirm & Merge {stagedPreview.totalRecords} Records
                        </button>
                        <button
                          onClick={() => {
                            setStagedPreview(null);
                            setWizardStep(1);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                <section className="panel">
                  <p className="eyebrow">01 / UPSTOX API CONNECTION</p>
                  <h2>Broker & Market Feed Diagnostics</h2>
                  <p className="muted tiny">
                    Set the token in your Render service’s Environment settings
                    or in the local <code>.env</code> file. Redeploy on Render
                    or restart the local server after changing it.
                  </p>
                  <pre>UPSTOX_ACCESS_TOKEN=your_token_here</pre>
                  <p>
                    Status:{" "}
                    <b>
                      {health?.tokenConfigured
                        ? "Token configured in backend"
                        : "Missing or placeholder token"}
                    </b>
                  </p>
                  <button className="primary" onClick={diagnose}>
                    Test API Access
                  </button>
                  {diagnostic && (
                    <pre className="diagnostic">
                      {JSON.stringify(diagnostic, null, 2)}
                    </pre>
                  )}
                </section>

                <section className="panel">
                  <p className="eyebrow">02 / CATALOGUE & WORKSPACE BACKUP</p>
                  <h2>Instrument Sync & Browser Snapshots</h2>
                  <p className="muted tiny">
                    {catalog.length.toLocaleString("en-IN")} NSE EQ instruments
                    currently active. Run the sync command locally, then deploy
                    the updated <code>data/instruments.json</code> to Render or
                    restart your local server.
                  </p>
                  <pre>npm run sync:instruments</pre>
                  <div className="actions" style={{ marginTop: 14 }}>
                    <button
                      className="primary"
                      onClick={() =>
                        download(
                          "stockscope-workspace.json",
                          JSON.stringify(workspace, null, 2),
                        )
                      }
                    >
                      Export Full Workspace Backup ↓
                    </button>
                    <label className="button">
                      Restore Workspace JSON
                      <input
                        type="file"
                        accept=".json"
                        hidden
                        onChange={(e) => importFile(e, true)}
                      />
                    </label>
                    <button
                      onClick={() => {
                        setRatios({});
                        attemptedRatioSymbols.current.clear();
                        try {
                          localStorage.removeItem("stockscope.ratios.v6");
                        } catch {}
                        setMessage("Cleared cached browser ratios.");
                      }}
                    >
                      Clear Ratio Cache
                    </button>
                  </div>
                </section>
              </div>
            )}
          </>
        )}

        {selected.length > 0 && !company && tab !== "Compare" && (
          <div className="comparebar">
            <div className="actions">
              {selected.map((symbol) => (
                <button
                  key={symbol}
                  aria-label={"Remove " + symbol + " from comparison"}
                  onClick={() => compare(symbol)}
                >
                  {symbol} ×
                </button>
              ))}
            </div>
            <div className="actions">
              <button onClick={() => setSelected([])}>Clear all</button>
              <button className="primary" onClick={() => setTab("Compare")}>
                Compare ({selected.length}/4)
              </button>
            </div>
          </div>
        )}

        <footer>
          <span>
            <b>StockScope Research v4</b> · Company screening and research
          </span>
          <span>
            Company research · Data coverage and sources shown with results
          </span>
        </footer>
      </main>
    </div>
  );
}
