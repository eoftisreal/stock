// Run after npm run build. Uses an isolated Chrome profile and fixture-only API.
import express from "express";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { FIELDS } from "../shared/screen.js";
import { ingestProviderRatios } from "../shared/fundamentals.js";
const browserPath =
  process.env.CHROME_PATH ||
  "C:/Program Files/Google/Chrome/Application/chrome.exe";
const catalog = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    key: "NSE_EQ|INE002A01018",
  },
  {
    symbol: "VISL",
    name: "Vedanta Iron and Steel",
    key: "NSE_EQ|INE1CLE01013",
  },
  {
    symbol: "HDFCBANK",
    name: "HDFC Bank",
    key: "NSE_EQ|INE040A01034",
    marketCap: 60000,
  },
  {
    symbol: "TATAGOLD",
    name: "TATAAML-TATAGOLD",
    key: "NSE_EQ|INF277KA1976",
    instrumentType: "FUND",
  },
];
const ratioRequests = [];
const retrievedAt = "2026-10-22T04:00:00Z";
const ratios = (symbol) => ({
  ...ingestProviderRatios(
    [
      { name: "P/E", company_value: symbol === "HDFCBANK" ? "21.3" : "18.53" },
      { name: "ROE", company_value: symbol === "VISL" ? "12.5" : "15" },
      { name: "ROCE", company_value: "18" },
      { name: "P/B", company_value: "2" },
    ],
    {
      symbol,
      isin: catalog.find((s) => s.symbol === symbol).key.split("|")[1],
      retrievedAt,
    },
  ),
  eps: symbol === "VISL" ? -288200 : 55.22,
  epsSource: "Fixture filing",
  epsAsOf: "Mar 2026",
  epsBasis: "consolidated",
  epsUrl: "https://example.org/company/VISL/filing",
  epsInputs: { row: "EPS in Rs", shareCount: null },
  profitGrowth: 17.77,
  profitGrowthSource: "Fixture growth",
  profitGrowthAsOf: "Mar 2026",
  salesGrowth: 12.2,
});
const app = express();
app.get(/\/assets\/Company-.*\.js$/, async (_req, _res, next) => {
  await delay(700);
  next();
});
app.get("/api/*", async (req, res) => {
  const symbol = req.path.split("/")[3];
  if (req.path === "/api/instruments") {
    await delay(250);
    return res.json(catalog);
  }
  if (req.path === "/api/health") return res.json({ tokenConfigured: true });
  if (req.path === "/api/market-overview")
    return res.json({
      fetchedAt: retrievedAt,
      rows: ["nifty-50", "sensex", "nifty-bank", "crude-oil"].map((id, i) => ({
        id,
        price: 12345.67,
        difference: i === 1 ? -20 : 15,
        change: i === 1 ? -0.2 : 0.15,
        expiry: i === 3 ? Date.parse("2027-01-19T18:29:59Z") : undefined,
      })),
    });
  if (req.path === "/api/quotes")
    return res.json({
      rows: catalog
        .filter((s) => String(req.query.symbols).split(",").includes(s.symbol))
        .map((s) => ({
          ...s,
          price: 1209,
          change: 1,
          volume: 10000,
          high52: 1400,
          low52: 900,
          quoteTime: retrievedAt,
          quoteRetrievedAt: retrievedAt,
        })),
      missing: [],
      fetchedAt: retrievedAt,
    });
  if (req.path === "/api/ratios") {
    ratioRequests.push(req.query);
    return res.json({
      rows: catalog
        .filter((s) => String(req.query.symbols).split(",").includes(s.symbol))
        .map((s) => ({
          symbol: s.symbol,
          ratios: {
            ...ratios(s.symbol),
            marketCap:
              ["VISL", "RELIANCE"].includes(s.symbol) && !req.query.refresh
                ? null
                : s.symbol === "HDFCBANK"
                  ? 60000
                  : 12345,
          },
          partial: s.symbol === "RELIANCE" && !req.query.refresh,
          retrievedAt,
        })),
      missing: [],
    });
  }
  if (req.path.includes("/history/")) {
    await delay(250);
    return res.json({
      candles: [
        { timestamp: "2026-10-20T00:00:00Z", close: 1200, volume: 100 },
        { timestamp: "2026-10-21T00:00:00Z", close: 1209, volume: 110 },
      ],
    });
  }
  if (req.path.endsWith("/key-ratios")) {
    await delay(250);
    return res.json({ data: [], ratios: ratios(symbol), retrievedAt });
  }
  if (req.path.endsWith("/profile"))
    return res.json({ data: { company_profile: "Fixture company profile" } });
  if (
    symbol === "RELIANCE" &&
    /\/(income-statement|balance-sheet)$/.test(req.path)
  ) {
    const type =
      req.query.basis === "standalone" ? "standalone" : "consolidated";
    const rows = req.path.endsWith("/balance-sheet")
      ? { "Total Assets": type === "standalone" ? 1165809 : 2178140 }
      : { Revenue: type === "standalone" ? 505465 : 1057219 };
    return res.json({
      data: {
        type,
        time_period: "yearly",
        units_in: "crore",
        full_statement: Object.entries(rows).map(([particular, value]) => ({
          particular,
          history: [{ period: "Mar 2026", value }],
        })),
      },
    });
  }
  if (req.path.endsWith("/income-statement")) {
    const basis =
      req.query.basis === "standalone" ? "standalone" : "consolidated";
    return res.json({
      data: {
        type: basis,
        time_period: req.query.period === "quarterly" ? "quarterly" : "yearly",
        units_in: "crore",
        full_statement: [
          {
            particular: "Revenue_from_Operations",
            history: [
              { period: "2025", value: basis === "standalone" ? 5000 : 7300 },
              { period: "2026", value: basis === "standalone" ? 5500 : 8030 },
            ],
          },
          {
            particular: "Cost_of_Goods_Sold",
            history: [
              { period: "2025", value: 3650 },
              { period: "2026", value: 4015 },
            ],
          },
          {
            particular: "Operating_Profit_EBIT",
            history: [
              { period: "2025", value: 1120 },
              { period: "2026", value: 1300 },
            ],
          },
        ],
      },
    });
  }
  if (req.path.endsWith("/balance-sheet")) {
    const basis =
      req.query.basis === "standalone" ? "standalone" : "consolidated";
    return res.json({
      data: {
        type: basis,
        units_in: "crore",
        full_statement: [
          {
            particular: "Trade_Receivables",
            history: [
              { period: "2025", value: basis === "standalone" ? 200 : 380 },
              { period: "2026", value: basis === "standalone" ? 240 : 418 },
            ],
          },
          {
            particular: "Inventories",
            history: [
              { period: "2025", value: basis === "standalone" ? null : 610 },
              { period: "2026", value: basis === "standalone" ? null : 671 },
            ],
          },
          {
            particular: "Trade_Payables",
            history: [
              { period: "2025", value: 1690 },
              { period: "2026", value: 1859 },
            ],
          },
          {
            particular: "Current_Assets",
            history: [
              { period: "2025", value: 1800 },
              { period: "2026", value: 2000 },
            ],
          },
          {
            particular: "Current_Liabilities",
            history: [
              { period: "2025", value: 2300 },
              { period: "2026", value: 2500 },
            ],
          },
          {
            particular: "Total_Borrowings",
            history: [
              { period: "2025", value: 1000 },
              { period: "2026", value: 900 },
            ],
          },
          {
            particular: "Shareholders_Equity",
            history: [
              { period: "2025", value: 3000 },
              { period: "2026", value: 3600 },
            ],
          },
        ],
      },
    });
  }
  return res.json({ data: { full_statement: [] } });
});
app.use(express.static(path.resolve("dist")));
app.get("*", (_req, res) => res.sendFile(path.resolve("dist/index.html")));
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.on("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(path.join(process.cwd(), ".ui-check-"));
let browser, socket;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  browser = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-background-networking",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  browser.on("error", (error) => {
    console.error(error.message);
  });
  let port;
  for (let i = 0; i < 120; i++) {
    try {
      port = (
        await readFile(path.join(profile, "DevToolsActivePort"), "utf8")
      ).split("\n")[0];
      break;
    } catch {
      await delay(100);
    }
  }
  if (!port) throw Error("Chrome debugging endpoint did not start");
  const pages = await (
    await fetch(`http://127.0.0.1:${port}/json/list`)
  ).json();
  socket = new WebSocket(
    pages.find((page) => page.type === "page").webSocketDebuggerUrl,
  );
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === "Runtime.exceptionThrown")
      console.log("Browser exception", JSON.stringify(m.params));
    if (m.id) {
      const task = pending.get(m.id);
      if (task) {
        pending.delete(m.id);
        m.error ? task.reject(Error(m.error.message)) : task.resolve(m.result);
      }
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const next = ++id;
      pending.set(next, { resolve, reject });
      socket.send(JSON.stringify({ id: next, method, params }));
    });
  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.text);
    return response.result.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 160; i++) {
      if (await evaluate(expression)) return;
      await delay(50);
    }
    console.log(
      "Timed-out page:",
      await evaluate(
        "({url:location.href,text:document.body.innerText.slice(0,4500),details:[...document.querySelectorAll('summary')].map(el=>el.textContent),method:document.querySelector('.methodology')?.innerHTML})",
      ),
    );
    throw Error(`Timed out: ${expression}`);
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1348,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem('stockscope.v2', JSON.stringify({watch:[],screens:[],notes:{},fundamentals:[],columns:${JSON.stringify(Object.keys(FIELDS))}}))`,
  });
  await send("Page.navigate", { url: base });
  await waitFor(
    "Boolean(document.querySelector('.results tbody tr .companylink'))",
  );
  const checkPresentation = async () => {
    const text = await evaluate(
      `[document.body.textContent,...Array.from(document.querySelectorAll('[title],a[href]'),el=>el.title+' '+(el.href||''))].join(' ')`,
    );
    assert.doesNotMatch(
      text,
      /upstox|screener\.in|\bAPI\b|access_token|configure token|\/api\//i,
    );
  };
  await checkPresentation();
  const measure = () =>
    evaluate(
      `({width:document.documentElement.clientWidth,document:document.documentElement.scrollWidth,overflow:[...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth+1 && !el.closest('.tablewrap')).slice(0,8).map(el=>({tag:el.tagName,class:el.className,right:el.getBoundingClientRect().right}))})`,
    );
  let dimensions = await measure();
  await waitFor(
    "document.querySelectorAll('.market-overview-card strong').length===4 && document.querySelector('.contract-expiry')?.textContent.includes('MCX')",
  );
  assert.ok(
    await evaluate(
      "document.querySelector('.market-overview-card .negative')?.innerText.includes('-20.00')",
    ),
  );
  await waitFor("!!document.querySelector('.page-coverage button')");
  assert.equal(
    await evaluate(
      "document.querySelector('.results tbody .companylink').textContent",
    ),
    "HDFC Bank",
  );
  assert.ok(
    await evaluate(
      "document.querySelector('.results thead [aria-sort=descending]')?.textContent.includes('Market capitalization')",
    ),
  );
  assert.ok(
    ratioRequests.some(
      (req) => req.refresh === "1" && req.symbols === "RELIANCE",
    ),
  );
  assert.ok(
    await evaluate(
      `[...document.querySelectorAll('.results tr')].some(tr=>tr.innerText.includes("TATAGOLD") && tr.innerText.includes("N/A"))`,
    ),
  );
  assert.ok(!ratioRequests.some((req) => req.symbols.includes("TATAGOLD")));
  const openSignals = async () => {
    await waitFor(
      `document.querySelector('.results tbody tr:first-child .signal-count')?.textContent==='+1'`,
    );
    await evaluate(
      "document.querySelector('.results tbody tr:first-child .signal-pill').click()",
    );
    await waitFor(
      "document.querySelector('.signal-details[open]')?.innerText.includes('Profit +17.8%')",
    );
    const content = await evaluate(
      "document.querySelector('.signal-details').innerText",
    );
    assert.match(content, /Sales \+12.2%/);
    assert.match(content, /Fixture growth · Mar 2026/);
    assert.match(content, /more than 15%/);
    assert.ok(
      await evaluate(
        "document.querySelector('.signal-details').scrollWidth <= document.querySelector('.signal-details').clientWidth",
      ),
    );
    await evaluate("document.querySelector('.signal-heading button').click()");
    await waitFor("!document.querySelector('.signal-details')");
  };
  await openSignals();
  await evaluate("document.querySelector('.page-coverage button').click()");
  await waitFor(
    `[...document.querySelectorAll('.results tr')].some(tr=>tr.innerText.includes("VISL") && tr.innerText.includes("12,345"))`,
  );
  assert.ok(
    ratioRequests.some((req) => req.refresh === "1" && req.symbols === "VISL"),
  );
  console.log(
    "Fund classification and retry of only the missing company passed",
  );
  console.log("Screener desktop:", JSON.stringify(dimensions));
  for (const [view, metric, count] of [
    ["Valuation", "Price to book", 5],
    ["Quality", "Debt to equity", 5],
    ["Trading", "Volume", 6],
    ["Overview", "Price to earnings", 5],
    ["My columns", "Promoter holding", 17],
  ]) {
    await evaluate(
      `[...document.querySelectorAll('.column-views button')].find(b=>b.innerText===${JSON.stringify(view)}).click()`,
    );
    await waitFor(
      `document.querySelector('.column-views [aria-pressed=true]')?.innerText===${JSON.stringify(view)}`,
    );
    assert.ok(
      await evaluate(
        `document.querySelector('.results thead').innerText.toLowerCase().includes(${JSON.stringify(metric.toLowerCase())})`,
      ),
    );
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.results tbody tr:first-child .num-cell').length",
      ),
      count,
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.results tbody .companylink').textContent",
      ),
      "HDFC Bank",
    );
  }
  console.log("Column views preserve ranking and restore custom columns");
  assert.ok(
    dimensions.document <= dimensions.width,
    "Document overflows on desktop",
  );
  assert.ok(
    await evaluate(
      "[...document.querySelectorAll('.tablewrap')].some(el=>el.scrollWidth>el.clientWidth)",
    ),
    "Wide table must scroll inside its container",
  );
  await evaluate(
    "[...document.querySelectorAll('.results .companylink')].find(el=>el.textContent.includes('Vedanta')).click()",
  );
  await waitFor("Boolean(document.querySelector('.company-loading'))");
  console.log("Company navigation: visible loading skeleton");
  await waitFor("Boolean(document.querySelector('.metric-review'))");
  await evaluate(
    "[...document.querySelectorAll('details')].find(el=>el.querySelector('summary')?.textContent.includes('Scoring methodology')).open=true",
  );
  dimensions = await measure();
  await checkPresentation();
  console.log("Company desktop:", JSON.stringify(dimensions));
  assert.ok(
    dimensions.document <= dimensions.width,
    "Company document overflows",
  );
  await waitFor(
    "document.querySelectorAll('.methodology tbody tr').length === 5",
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.methodology tbody tr').length"),
    5,
  );
  assert.ok(
    await evaluate(
      "!document.querySelector('.stock-page').innerText.match(/Semantic Fundamental Layer|Narrative Translators|Layer [12]|Analyst ratio matrix|Valuation, Profitability, Leverage/i)",
    ),
  );
  await waitFor(
    "document.querySelectorAll('#stock-ratios [aria-label=\"Annual ratios\"] tbody tr').length === 6",
  );
  const ratioLabels = await evaluate(
    "[...document.querySelectorAll('#stock-ratios [aria-label=\"Annual ratios\"] tbody th')].map(th => th.textContent)",
  );
  assert.deepEqual(ratioLabels, [
    "Debtor Days",
    "Inventory Days",
    "Days Payable",
    "Cash Conversion Cycle",
    "Working Capital Days",
    "ROCE %",
  ]);
  await evaluate(
    "document.querySelector('#stock-ratios .stock-basis-link').click()",
  );
  await waitFor(
    "document.querySelector('#stock-ratios .stock-ratios-basis').textContent.includes('Standalone')",
  );
  console.log(
    "Multi-year Ratios table and Consolidated/Standalone switch passed",
  );
  await waitFor(
    "!!document.querySelector('.annual-inputs input[name=\"2026-03inventory\"]')",
  );
  assert.deepEqual(
    await evaluate(
      "[...document.querySelectorAll('[data-metric=inventoryDays]')].map(el=>el.innerText)",
    ),
    [],
  );
  assert.ok(
    await evaluate(
      "document.querySelector('.stock-ratios-note').innerText.includes('Inventories')",
    ),
  );
  await evaluate(`(()=>{
    const panel=document.querySelector('.annual-inputs');
    panel.open=true;
    panel.querySelector('input[name="2026-03inventory"]').value="671";
    panel.querySelector("form").requestSubmit();
  })()`);
  await waitFor(
    "[...document.querySelectorAll('[data-metric=inventoryDays]')].at(-1)?.innerText==='61'",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('[data-metric=inventoryDays]').innerText",
    ),
    "—",
  );
  await evaluate("document.querySelector('.annual-inputs').open=false");
  console.log(
    "Saved annual figures complete missing ratios in only the selected year",
  );
  for (const id of [
    "stock-fundamentals",
    "stock-ratios",
    "stock-analysis",
    "stock-financials",
    "stock-notes",
  ]) {
    await evaluate(
      `document.querySelector('.stock-section-nav a[href="#${id}"]').click()`,
    );
    await evaluate(`new Promise((resolve) => {
      let last = -1, stable = 0;
      const start = Date.now();
      const tick = () => {
        const y = window.scrollY;
        if (y === last) stable++;
        else { last = y; stable = 0; }
        if ((stable >= 3 && Date.now() - start > 180) || Date.now() - start > 1500) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })`);
    const navState = await evaluate(`(() => {
      const el = document.getElementById(${JSON.stringify(id)});
      const rect = el.getBoundingClientRect();
      return {
        hash: location.hash,
        scrollY: window.scrollY,
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        viewportHeight: window.innerHeight,
        active: document.querySelector('.stock-section-nav a.active')?.getAttribute('href'),
        navTop: Math.round(document.querySelector('.stock-section-nav').getBoundingClientRect().top),
      };
    })()`);
    assert.equal(navState.hash, `#${id}`);
    assert.equal(navState.active, `#${id}`);
    assert.ok(
      navState.scrollY > 200,
      `${id} scrolled back to top (scrollY=${navState.scrollY})`,
    );
    assert.ok(
      navState.top < navState.viewportHeight && navState.bottom > 0,
      `${id} is not visible after clicking its tab (${JSON.stringify(navState)})`,
    );
    assert.ok(
      navState.navTop >= 0 && navState.navTop < 120,
      `sticky section nav disappeared (${JSON.stringify(navState)})`,
    );
  }
  const orderCheck = await evaluate(`({
    nav: [...document.querySelectorAll('.stock-section-nav a')].map(a => a.getAttribute('href').slice(1)),
    dom: [...document.querySelectorAll('.stock-page > section')].filter(s => s.id !== 'stock-chart').map(s => s.id),
  })`);
  assert.deepEqual(orderCheck.nav, orderCheck.dom);
  console.log("Company section tabs keep scroll position on target section");
  async function checkRatiosLink() {
    await send("Page.navigate", { url: base + "/screener" });
    await waitFor(
      "Boolean(document.querySelector('.results tbody tr .companylink'))",
    );
    await send("Page.navigate", {
      url: base + "/company/RELIANCE?from=Screener#stock-ratios",
    });
    await waitFor(`location.pathname === '/company/RELIANCE' &&
      document.querySelector('#stock-fundamentals button')?.disabled === false &&
      document.querySelectorAll('[data-metric=rocePct]').length === 12`);
    await waitFor(`(() => {
      const nav = document.querySelector('.stock-section-nav');
      const top = document.querySelector('#stock-ratios').getBoundingClientRect().top;
      return nav.querySelector('a.active')?.hash === '#stock-ratios' &&
        top >= nav.getBoundingClientRect().bottom && top < 180;
    })()`);
    assert.equal(
      await evaluate(
        "[...document.querySelectorAll('[data-metric=rocePct]')].at(-1).innerText",
      ),
      "9%",
    );
    assert.ok(
      await evaluate(
        `document.querySelector('[data-metric=rocePct]:last-child').title.includes("9.18%")`,
      ),
    );
    assert.deepEqual(
      await evaluate(
        `[...document.querySelectorAll('.annual-history thead th')].slice(1).map(th=>th.textContent)`,
      ),
      Array.from({ length: 12 }, (_, i) => "Mar " + (2015 + i)),
    );
    assert.equal(
      await evaluate(
        `document.querySelectorAll('.annual-history td[data-metric]').length`,
      ),
      72,
    );
    assert.ok(
      await evaluate(
        `document.querySelector('.annual-history td:last-child').getBoundingClientRect().right<=innerWidth`,
      ),
    );
    if (process.env.UI_SCREENSHOTS) {
      const shot = await send("Page.captureScreenshot", { format: "png" });
      await writeFile(
        ".preview/annual-" + (await evaluate("innerWidth")) + ".png",
        Buffer.from(shot.data, "base64"),
      );
    }
  }
  await checkRatiosLink();
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await evaluate(
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  dimensions = await measure();
  console.log("Company narrow:", JSON.stringify(dimensions));
  assert.ok(
    dimensions.document <= dimensions.width,
    "Company document overflows at narrow width",
  );
  await checkRatiosLink();
  console.log(
    "Direct Ratios links open below the sticky navigation on desktop and mobile",
  );
  await send("Page.navigate", { url: base + "/company/HDFCBANK" });
  await waitFor(
    "document.body.innerText.includes('Model not supported for this sector')",
  );
  assert.ok(
    await evaluate(
      "document.querySelector('.verdict-pillars .dot').classList.contains('neutral')",
    ),
  );
  console.log("Bank score: unsupported model, neutral withheld indicator");
  await send("Page.navigate", { url: base + "/data-&-setup" });
  await waitFor(
    `!!document.querySelector('[aria-label="Annual figures"] input:not(:disabled)')`,
  );
  await evaluate(`(()=>{
    const field=document.querySelector('[aria-label="Annual figures"] input');
    const files=new DataTransfer();
    files.items.add(new File(["symbol,basis,period,inventory\\nVISL,standalone,2025-03,345\\nRELIANCE,consolidated,2026-03,987"],"annual.csv"));
    field.files=files.files;
    field.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await waitFor(
    "document.body.innerText.includes('2 annual records across 2 companies')",
  );
  await evaluate(
    `document.querySelector('[aria-label="Annual figures"] button.primary').click()`,
  );
  await waitFor(
    `JSON.parse(localStorage.getItem("stockscope.v2")).annualFigures?.["NSE_EQ|INE1CLE01013:standalone"]?.["2025-03"]?.inventory===345`,
  );
  console.log(
    "Annual CSV import stores multiple companies and reporting bases",
  );
  await send("Page.navigate", { url: base + "/screener" });
  await waitFor(
    "Boolean(document.querySelector('.results tbody tr .companylink'))",
  );
  dimensions = await measure();
  console.log("Screener narrow:", JSON.stringify(dimensions));
  assert.ok(
    dimensions.document <= dimensions.width,
    "Screener document overflows at narrow width",
  );
  await evaluate(
    `document.querySelector('button[aria-label="Toggle color theme"]').click()`,
  );
  await waitFor("document.documentElement.dataset.theme === 'dark'");
  await openSignals();
  await evaluate("document.querySelector('.column-views button').click()");
  await waitFor(
    "document.querySelector('.column-views [aria-pressed=true]').innerText==='Overview'",
  );
  await evaluate("document.querySelector('.columnpicker summary').click()");
  assert.ok(
    await evaluate(`(() => {
    const bounds = document.querySelector('.columnpicker > div').getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth && bounds.width > 0;
  })()`),
  );
  await evaluate("document.querySelector('.columnpicker input').click()");
  await waitFor(
    "document.querySelector('.column-views [aria-pressed=true]').innerText==='My columns' && document.querySelectorAll('.results tbody tr:first-child .num-cell').length===4",
  );
  await evaluate("document.querySelector('.columnpicker summary').click()");
  await evaluate(
    `document.querySelector('button[aria-label="Toggle color theme"]').click()`,
  );
  console.log("Mobile column picker and dark mode passed");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source:
      "localStorage.removeItem('stockscope.ratios.v7');localStorage.removeItem('stockscope.quotes.v5');",
  });
  await send("Page.navigate", {
    url: base + "/compare?symbols=RELIANCE,VISL&scope=watch",
  });
  await waitFor(
    "document.querySelector('[data-field=roe] .below-base')?.textContent === '−2.5 pp'",
  );
  const checkCompare = async (size) => {
    const dim = await measure();
    assert.ok(
      dim.document <= dim.width,
      "Comparison page overflows at " + size,
    );
    if (process.env.UI_SCREENSHOTS) {
      const shot = await send("Page.captureScreenshot", { format: "png" });
      await writeFile(
        ".preview/compare-" + size + ".png",
        Buffer.from(shot.data, "base64"),
      );
    }
  };
  await checkCompare("mobile");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1348,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await evaluate(`(() => {
    const el = document.querySelector(".compare-search input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "hdfc");
    el.dispatchEvent(new Event("input",{bubbles:true}));
  })()`);
  await waitFor("!!document.querySelector('.compare-options [role=option]')");
  await evaluate(
    "document.querySelector('.compare-options [role=option]').click()",
  );
  await waitFor(
    "document.querySelector('[data-field=pe] .above-base')?.textContent==='+2.77'",
  );
  await checkCompare("desktop");
  await evaluate(`(() => {
    const el=document.querySelector(".compare-tools select");
    el.value="VISL"; el.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await waitFor(
    "document.querySelector('[data-field=roe] .above-base')?.textContent==='+2.5 pp'",
  );
  await evaluate("document.querySelector('.compare-tools input').click()");
  await waitFor(
    "!document.querySelector('[data-field=pb]') && !!document.querySelector('[data-field=roe]')",
  );
  await evaluate(
    "document.querySelectorAll('.compare-tools input')[1].click()",
  );
  await waitFor("!!document.querySelector('.compare-source summary')");
  await evaluate("document.querySelector('.compare-source summary').click()");
  await waitFor(
    "document.querySelector('.compare-source details[open] pre')?.textContent.includes('providerRecord')",
  );
  await checkPresentation();
  await evaluate("document.querySelectorAll('.mode-toggle button')[1].click()");
  await waitFor(
    "document.querySelector('.comparison')?.dataset.mode === 'pro'",
  );
  await evaluate(
    "document.querySelector('[aria-label=\"Remove VISL\"]').click()",
  );
  await waitFor(
    "document.querySelectorAll('.compare-name').length===2 && !location.search.includes('VISL')",
  );
  console.log(
    "Comparison: direct link, picker, baseline, differences, sources and removal passed",
  );
  await send("Page.navigate", { url: base + "/screener" });
  await waitFor("!!document.querySelector('.results .companylink')");
  await evaluate(
    `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Data & setup').click()`,
  );
  await waitFor("document.body.innerText.includes('Workspace backup')");
  await checkPresentation();
  console.log("UI checks passed (fixture data; no live provider calls).");
} finally {
  socket?.close();
  browser?.kill();
  server.close();
  await delay(400);
  const resolved = path.resolve(profile),
    root = path.resolve(process.cwd()) + path.sep;
  if (
    resolved.startsWith(root) &&
    path.basename(resolved).startsWith(".ui-check-")
  )
    await rm(resolved, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    }).catch(() => {});
}
