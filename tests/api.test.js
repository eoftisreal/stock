import { crudeContracts, getOverview } from "../server/markets.js";
import { capitalSnapshot } from "../server/capital.js";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
process.env.NODE_ENV = "test";
process.env.UPSTOX_ACCESS_TOKEN = "TEST_FIXTURE_TOKEN";
const { app, historyPath, dateIST, upstoxGet, fetchHistory } =
  await import("../server/index.js");
const originalFetch = globalThis.fetch;
let handler;
const mcxFixture = {
  segment: "MCX_FO",
  instrument_type: "FUT",
  asset_symbol: "CRUDEOIL",
  instrument_key: "MCX_FO|520702",
  expiry: Date.now() + 30 * 86400000,
};
let marketCapHandler = () => new Response("Unavailable", { status: 404 });
globalThis.fetch = (url, options) =>
  String(url).startsWith("https://api.upstox.com")
    ? handler(url, options)
    : String(url).startsWith("https://assets.upstox.com/")
      ? new Response(
          JSON.stringify([
            mcxFixture,
            { ...mcxFixture, instrument_key: "MCX_FO|123", expiry: 1 },
          ]),
        )
      : String(url).startsWith("https://www.screener.in/")
        ? marketCapHandler(url, options)
        : originalFetch(url, options);
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.on("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

test("local API rejects untrusted Host and cross-origin callers", async () => {
  const hostStatus = await new Promise((resolve, reject) => {
    const req = http.get(
      base + "/api/health",
      { headers: { Host: "untrusted.example" } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
  });
  assert.equal(hostStatus, 403);
  assert.equal(
    (
      await fetch(base + "/api/health", {
        headers: { Origin: "https://untrusted.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/api/health", {
        headers: { Origin: "http://localhost:5173" },
      })
    ).status,
    200,
  );
  const health = await (await fetch(base + "/api/health")).text();
  assert.ok(!health.includes("TEST_FIXTURE_TOKEN"));
});
after(() => {
  globalThis.fetch = originalFetch;
  server.close();
});
test("the catalogue identifies fund ISINs even when ETF is absent from the name", async () => {
  const stocks = await (await fetch(base + "/api/instruments")).json();
  for (const symbol of [
    "TATAGOLD",
    "TATSILV",
    "SILVERBEES",
    "GOLDBEES",
    "LIQUIDCASE",
  ])
    assert.match(
      stocks.find((r) => r.symbol === symbol).instrumentType,
      /ETF|FUND/,
    );
  assert.equal(
    stocks.find((r) => r.symbol === "BANDHANBNK").instrumentType,
    "EQ",
  );
});
const response = (data, status = 200) =>
  new Response(JSON.stringify({ status: "success", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
test("health and input validation work without upstream traffic", async () => {
  handler = () => {
    throw Error("Unexpected network call");
  };
  assert.equal(
    (await (await fetch(base + "/api/health")).json()).tokenConfigured,
    true,
  );
  for (const path of [
    "/api/quotes",
    "/api/ratios",
    "/api/quote/UNKNOWN",
    "/api/history/TCS?unit=minutes",
    "/api/history/TCS?days=-1",
    "/api/fundamentals/TCS/not-valid",
    "/api/fundamentals/TCS/key-ratios?basis=wrong",
  ])
    assert.equal((await fetch(base + path)).status, 400, path);
  assert.equal((await fetch(base + "/api/missing")).status, 404);
});
test("batched V3 quotes map by instrument key and identify missing stocks", async () => {
  handler = async (url, opts) => {
    assert.ok(String(url).includes("instrument_key="));
    assert.equal(opts.headers.Authorization, "Bearer TEST_FIXTURE_TOKEN");
    return response({
      "NSE_EQ:INE002A01018": {
        last_price: 120,
        prev_close_price: 100,
      },
    });
  };
  const r = await (
    await fetch(base + "/api/quotes?symbols=RELIANCE,TCS")
  ).json();
  assert.equal(r.rows[0].change, 20);
  assert.deepEqual(r.missing, ["TCS"]);
});
test("market overview returns index quotes and the active near-month crude oil future", async () => {
  handler = async (url) => {
    const requestUrl = new URL(url);
    const keys = requestUrl.searchParams.get("instrument_key").split(",");
    assert.equal(
      keys.includes(mcxFixture.instrument_key)
        ? keys.length === 1
        : keys.length === 3,
      true,
    );
    if (requestUrl.pathname === "/v3/market-quote/ltp")
      return response({ "NSE_INDEX:Nifty 50": { cp: 20000 } });
    assert.equal(requestUrl.pathname, "/v3/market-quote/quotes");
    return response(
      Object.fromEntries(
        [
          ["NSE_INDEX|Nifty 50", 22000, undefined],
          ["BSE_INDEX|SENSEX", 72000, 70000],
          ["NSE_INDEX|Nifty Bank", 48000, 49000],
          ["MCX_FO|520702", 5000, 5100],
        ]
          .filter(([key]) => keys.includes(key))
          .map(([instrument_token, last_price, prev_close_price]) => [
            instrument_token.replace("|", ":"),
            { last_price, prev_close_price },
          ]),
      ),
    );
  };
  const marketResponse = await fetch(base + "/api/market-overview");
  assert.equal(marketResponse.status, 200, await marketResponse.clone().text());
  const result = await marketResponse.json();
  assert.deepEqual(
    result.rows.map(({ id }) => id),
    ["nifty-50", "sensex", "nifty-bank", "crude-oil"],
  );
  assert.equal(result.rows[0].price, 22000);
  assert.equal(result.rows[0].change, 10);
  assert.equal(result.rows[3].expiry, mcxFixture.expiry);
  assert.equal(result.rows[0].difference, 2000);
  assert.equal(result.rows[3].unit, "₹/bbl");
  assert.ok(result.rows[3].change < 0);
});
test("NSE estimates match trading series and date, convert rupees to crore and omit funds", () => {
  const issues =
    "id,TckrSymb,SctySrs,name,ISIN," +
    ",".repeat(10) +
    "IssdCptl\n" +
    [
      "ABC,EQ,test,INE000A01010",
      "XYZ,BE,test,INE000A01011",
      "FUND,EQ,test,INF000A01010",
    ]
      .map((s) => "1," + s + ",".repeat(11) + "2E+07")
      .join("\n");
  const prices =
    "SYMBOL, SERIES, DATE1,x,x,x,x,x,CLOSE_PRICE\nABC, EQ, 30-Dec-2026,0,0,0,0,0,120.25\nXYZ, EQ, 30-Dec-2026,0,0,0,0,0,100\nFUND, EQ, 30-Dec-2026,0,0,0,0,0,100";
  const snapshot = capitalSnapshot("2026-12-30", issues, prices);
  assert.deepEqual({ ...snapshot.caps }, { INE000A01010: 240.5 });
  assert.throws(() => capitalSnapshot("2026-12-29", issues, prices), /date/);
});
test("catalogue includes dated estimates beyond the first screener page", async () => {
  const catalog = await (await fetch(base + "/api/instruments")).json();
  assert.ok(catalog.filter((r) => r.marketCap > 0).length > 2000);
  assert.ok(catalog.find((r) => r.symbol === "RELIANCE").marketCap > 0);
  assert.equal(
    catalog.find((r) => r.symbol === "GOLDBEES").marketCap,
    undefined,
  );
});
test("batched concurrent /api/ratios fetches P/E and ROE for multiple symbols in parallel", async () => {
  marketCapHandler = (url) => {
    const symbol = String(url).includes("RELIANCE") ? "RELIANCE" : "INFY";
    return new Response(
      `<span>NSE: ${symbol}</span><ul><li><span class="name">Market Cap</span><span class="value">₹ <span class="number">12,34,567.89</span> Cr.</span></li></ul>`,
    );
  };
  handler = async (url) => {
    if (String(url).includes("INE002A01018")) {
      return response([
        { name: "P/E", company_value: "22.5" },
        { name: "ROE", company_value: "14.2%" },
      ]);
    }
    return response([
      { name: "P/E", company_value: "28.1" },
      { name: "ROE", company_value: "38.4%" },
    ]);
  };
  const r = await (
    await fetch(base + "/api/ratios?symbols=RELIANCE,INFY")
  ).json();
  assert.equal(r.rows.length, 2);
  const rel = r.rows.find((x) => x.symbol === "RELIANCE");
  assert.equal(rel.ratios.pe, 22.5);
  assert.equal(rel.ratios.roe, 14.2);
  assert.equal(rel.ratios.marketCap, 1234567.89);
  assert.equal(rel.ratios.marketCapSource, "Screener.in");
  assert.ok(rel.ratios.marketCapRetrievedAt);
  marketCapHandler = () => new Response("Unavailable", { status: 404 });
});
test("company ratios automatically load missing dividends and holdings without replacing upstream values", async () => {
  marketCapHandler = () =>
    new Response(
      '<span>NSE: PCJEWELLER</span><li><span class="name">Dividend Yield</span><span class="number">0.00</span>%</li><div id="quarterly-shp"><table><thead><tr><th></th><th>Jun 2026</th><th>Sep 2026</th></tr></thead><tbody><tr><td>Promoters +</td><td>38.50%</td><td>39.11%</td></tr></tbody></table></div>',
    );
  handler = async () =>
    response([
      { name: "P/E", company_value: "22.96" },
      { name: "Promoter holding", company_value: "0%" },
    ]);
  try {
    const r = await fetch(base + "/api/fundamentals/PCJEWELLER/key-ratios");
    assert.equal(r.status, 200);
    const { ratios } = await r.json();
    assert.equal(ratios.pe, 22.96);
    assert.equal(ratios.dividendYield, 0);
    assert.equal(ratios.dividendYieldSource, "Screener.in");
    assert.ok(ratios.dividendYieldRetrievedAt);
    assert.equal(ratios.promoterHolding, 0);
    assert.equal(
      ratios.promoterHoldingSource,
      "Upstox Fundamentals (provider-reported)",
    );
    assert.equal(ratios.supplementalVersion, 3);
  } finally {
    marketCapHandler = () => new Response("Unavailable", { status: 404 });
  }
});

test("cache coalesces requests, errors are never cached", async () => {
  let count = 0;
  handler = async () => {
    count++;
    return response({ a: 1 });
  };
  await Promise.all([upstoxGet("/test/cache"), upstoxGet("/test/cache")]);
  await upstoxGet("/test/cache");
  assert.equal(count, 1);
  handler = async () =>
    new Response(
      JSON.stringify({
        status: "error",
        errors: [{ message: "secret TEST_FIXTURE_TOKEN" }],
      }),
      { status: 400 },
    );
  await assert.rejects(
    upstoxGet("/test/error"),
    (e) => !e.message.includes("TEST_FIXTURE_TOKEN"),
  );
  handler = async () => response({ fixed: true });
  assert.deepEqual(await upstoxGet("/test/error"), { fixed: true });
});
test("auth, throttling and malformed upstream responses stay explicit", async () => {
  for (const status of [401, 403, 429]) {
    handler = async () =>
      new Response(JSON.stringify({ status: "error" }), { status });
    await assert.rejects(
      upstoxGet("/test/" + status),
      (e) => e.status === status,
    );
  }
  handler = async () => new Response("not JSON");
  await assert.rejects(
    upstoxGet("/test/badjson"),
    (e) => e.code === "INVALID_UPSTOX_RESPONSE",
  );
  handler = async () => {
    throw new DOMException("timeout", "TimeoutError");
  };
  await assert.rejects(upstoxGet("/test/timeout"), (e) => e.status === 504);
});
test("long history chunks, sorts and deduplicates inclusive boundaries", async () => {
  let calls = 0;
  handler = async () => {
    calls++;
    return response({
      candles: [
        ["2025-02-02", 2, 3, 1, 2, 100],
        ["2025-02-01", 1, 2, 1, 1, 80],
      ],
    });
  };
  const result = await fetchHistory(
    { symbol: "TEST", key: "NSE_EQ|TEST" },
    "days",
    7305,
  );
  assert.equal(calls, 3);
  assert.equal(result.candles.length, 2);
  assert.equal(result.candles[0].close, 1);
});
test("fundamentals use documented ISIN and statement query parameters", async () => {
  handler = async (url) => {
    assert.ok(String(url).includes("/v2/fundamentals/INE467B01029/key-ratios"));
    return response([{ name: "ROE", company_value: "20%" }]);
  };
  let result = await (
    await fetch(base + "/api/fundamentals/TCS/key-ratios")
  ).json();
  assert.equal(result.ratios.roe, 20);
  handler = async (url) => {
    assert.ok(String(url).includes("type=standalone&fs=true"));
    assert.ok(!String(url).includes("time_period"));
    return response({ history: [] });
  };
  assert.equal(
    (await fetch(base + "/api/fundamentals/TCS/balance-sheet?basis=standalone"))
      .status,
    200,
  );
});
test("IST date boundaries and lookback constraints", () => {
  assert.equal(dateIST(new Date("2025-01-01T20:00:00Z")), "2025-01-02");
  assert.ok(historyPath("NSE_EQ|ABC", "days", 30).includes("NSE_EQ%7CABC"));
  assert.ok(
    historyPath("x", "days", 7305, new Date("2026-10-22T12:00:00Z")).endsWith(
      "/2026-10-22/2006-10-22",
    ),
  );
  assert.throws(() => historyPath("x", "days", 7306));
});

test("twenty-year weekly history uses one upstream request", async () => {
  let calls = 0;
  handler = async (url) => {
    calls++;
    assert.ok(String(url).includes("/weeks/1/"));
    return response({ candles: [] });
  };
  const r = await fetch(base + "/api/history/TCS?unit=weeks&days=7305");
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).candles, []);
  assert.equal(calls, 1);
});

test("missing and empty primary feeds still populate company and batch ratios from the fallback", async () => {
  handler = async (url) =>
    String(url).includes("INE075A01022") ? response([], 404) : response([]);
  marketCapHandler = (url) => {
    const symbol = String(url).includes("WIPRO") ? "WIPRO" : "LT";
    return new Response(
      `<span>NSE: ${symbol}</span><li><span class="name">Stock P/E</span><span class="number">18.5</span></li><li><span class="name">ROE</span><span class="number">16.2</span>%</li>`,
    );
  };
  try {
    const r = await fetch(base + "/api/fundamentals/WIPRO/key-ratios");
    assert.equal(r.status, 200);
    const result = await r.json();
    assert.equal(result.ratios.pe, 18.5);
    assert.equal(result.ratios.roe, 16.2);
    assert.equal(result.ratios.peSource, "Screener.in");
    assert.ok(result.warning);
    assert.deepEqual(result.data, []);
    const batch = await (await fetch(base + "/api/ratios?symbols=LT")).json();
    assert.equal(batch.rows[0].ratios.pe, 18.5);
    assert.deepEqual(batch.missing, []);
  } finally {
    marketCapHandler = () => new Response("Unavailable", { status: 404 });
  }
});

test("overlapping requests await the same supplemental data instead of returning partial ratios", async () => {
  handler = async () => response([{ name: "P/E", company_value: "20" }]);
  let calls = 0;
  marketCapHandler = async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 75));
    return new Response(
      '<span>NSE: ICICIBANK</span><li><span class="name">Market Cap</span><span class="number">1,000</span> Cr.</li>',
    );
  };
  try {
    const results = await Promise.all([
      fetch(base + "/api/ratios?symbols=ICICIBANK"),
      fetch(base + "/api/ratios?symbols=ICICIBANK"),
    ]);
    for (const r of results)
      assert.equal((await r.json()).rows[0].ratios.marketCap, 1000);
    assert.equal(calls, 1);
  } finally {
    marketCapHandler = () => new Response("Unavailable", { status: 404 });
  }
});

test("explicit refresh retries a failed supplement even during failure backoff", async () => {
  handler = async () => response([{ name: "P/E", company_value: "15" }]);
  marketCapHandler = () => new Response("Unavailable", { status: 404 });
  const first = await (await fetch(base + "/api/ratios?symbols=SBIN")).json();
  assert.equal(first.rows[0].ratios.marketCap, undefined);
  marketCapHandler = () =>
    new Response(
      '<span>NSE: SBIN</span><li><span class="name">Market Cap</span><span class="number">2,000</span> Cr.</li>',
    );
  try {
    const retried = await (
      await fetch(base + "/api/ratios?symbols=SBIN&refresh=1")
    ).json();
    assert.equal(retried.rows[0].ratios.marketCap, 2000);
  } finally {
    marketCapHandler = () => new Response("Unavailable", { status: 404 });
  }
});

test("an empty primary company description loads a source-labelled fallback", async () => {
  handler = async () =>
    response({ company_profile: null, sector: "Financial Services" });
  marketCapHandler = () =>
    new Response(
      '<span>NSE: MONEYVIEW</span><div class="sub show-more-box about"><p>A lending marketplace.<sup><a href="https://example.com">[1]</a></sup></p></div>',
    );
  try {
    const r = await fetch(base + "/api/fundamentals/MONEYVIEW/profile");
    assert.equal(r.status, 200);
    const result = await r.json();
    assert.equal(result.data.company_profile, "A lending marketplace.");
    assert.equal(result.data.sector, "Financial Services");
    assert.equal(result.data.company_profile_source, "Screener.in");
    assert.ok(result.data.company_profile_url.includes("/MONEYVIEW/"));
  } finally {
    marketCapHandler = () => new Response("Unavailable", { status: 404 });
  }
});

test("a successful consolidated page without market cap falls back only for that field", async () => {
  handler = async () => response([{ name: "P/E", company_value: "13" }]);
  marketCapHandler = (url) =>
    new Response(
      String(url).includes("/consolidated/")
        ? '<span>NSE: MOTISONS</span><li><span>ROE</span><span class="number">8</span>%</li>'
        : '<span>NSE: MOTISONS</span><li><span>Market Cap</span><span class="number">1,023</span> Cr.</li><li><span>ROE</span><span class="number">9</span>%</li><li><span>ROCE</span><span class="number">18</span>%</li>',
    );
  try {
    const data = await (
      await fetch(base + "/api/ratios?symbols=MOTISONS")
    ).json();
    const { ratios } = data.rows[0];
    assert.equal(ratios.marketCap, 1023);
    assert.equal(ratios.marketCapBasis, "standalone");
    assert.equal(
      ratios.marketCapUrl,
      "https://www.screener.in/company/MOTISONS/#top-ratios",
    );
    assert.equal(ratios.marketCapInputs.symbol, "MOTISONS");
    assert.equal(ratios.roe, 8);
    assert.equal(ratios.roeBasis, "consolidated");
    assert.equal(ratios.pe, 13);
    assert.equal(ratios.roce, undefined);
  } finally {
    marketCapHandler = () => new Response("Unavailable", { status: 404 });
  }
});

test("MCX selection excludes mini and options and orders futures by expiry", () => {
  const list = crudeContracts([
    mcxFixture,
    { ...mcxFixture, asset_symbol: "CRUDEOILM" },
    { ...mcxFixture, instrument_type: "CE" },
    { ...mcxFixture, expiry: mcxFixture.expiry - 100 },
  ]);
  assert.deepEqual(
    list.map((c) => c.expiry),
    [mcxFixture.expiry - 100, mcxFixture.expiry],
  );
});
test("missing crude contract leaves all index prices and changes intact", async () => {
  const { rows } = await getOverview(
    async (items) =>
      items.map(() => ({ last_price: 99, prev_close_price: 100 })),
    async () => undefined,
  );
  assert.deepEqual(
    rows.map((r) => r.difference),
    [-1, -1, -1, undefined],
  );
  assert.match(rows[3].error, /MCX/);
});
