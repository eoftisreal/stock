# StockScope Research 4.0 (Architectural & UX Transformation)

An Indian-equity fundamental screening and single-security conviction workspace built on a progressive disclosure architecture, Plain-English narrative ratio translators, and WCAG 2.2 AA+ ergonomic financial tables.

## Compare companies

Open **Compare** and search by ticker or company name, or select up to four companies from the screener, watchlist or company pages. The first selection is the baseline. Change **Compare against** to move another company into the first column. A direct comparison link loads the selected symbols independently of the screener filters.

Signed figures show the difference from the baseline. For example, an ROE of 18% against 15% shows +3 percentage points (pp). The colors distinguish higher and lower values. **Differences only** hides rows without a measurable gap. Missing, unsuitable and flagged values do not produce a gap. Conflicting recorded reporting periods, bases, units or quote dates also suppress the difference. Undisclosed periods can still differ, so check **Show sources & dates** and expand **Raw source record** to inspect the original inputs.

## Annual ratios

Open **Ratios** on a company page. The table uses closing balances, a 365-day year and unrounded components for the cash conversion cycle. Expand the inputs to check the calculations or supply missing figures in ₹ crore. Saved inputs stay in the browser workspace and are included in its backup. They are scoped to the instrument, reporting basis and fiscal period.

The table shows up to 12 years. The manually maintained archive in `data/annual-filings.json` covers March 2015–2026 for Hindustan Unilever and Reliance Industries, and March 2023–2026 for ITC and TCS. Filing links appear under the inputs. A matching total asset figure in an overlapping year verifies the selected basis before extending the history. Conflicting years are excluded from supplementation. No extra data service is called.

For TCS, trade receivables include billed and unbilled amounts. The consolidated reports give cost of revenue. The standalone statements do not provide that breakdown, so standalone inventory days, payable days and the cash cycle require a separate cost figure. For HUL, FY25 consolidated cost figures follow the FY25 results, while the standalone view uses the FY26 comparative figures to match the basis of the annual revenue series.

When an entire ratio has no inputs, the table lists what is missing and shows available measures such as current ratio, net profit margin, asset turnover and return on assets. The last two use closing total assets. A missing trade balance is never inferred from total assets or liabilities.

Use **Data & setup → Annual figures** to download a template and import multiple companies and years. Each CSV row needs `symbol`, `basis` (consolidated or standalone), `period` (YYYY-MM) and at least one amount in ₹ crore from `receivables`, `inventory`, `payables` and `cogs`. Use plain numbers. Blank cells preserve previous entries. Only matching annual statement periods appear. Changes are local to the browser and included in workspace backups.

An ≈ beside a row identifies estimates using materials, purchases and inventory changes for cost of sales or operating profit for EBIT. Hover over a cell for its basis and value. Open **Inputs & formulas** to see the figures, filing links and year-end ROCE to two decimal places. The main table rounds ROCE to a whole percentage.

## Deploy to Render

One [Render Web Service](https://render.com/docs/web-services) serves the React build and the Express API at the same HTTPS address. The included [Blueprint](https://render.com/docs/blueprint-spec) uses the free plan and Node.js 24.

1. If you already use StockScope locally, open **Data & setup** and select **Export Full Workspace Backup**. Keep that file private.
2. Push the project to a private Git repository with `render.yaml`, `package.json` and `package-lock.json` in the repository root. Include `data/instruments.json`. Keep `.env`, backups, ZIPs, logs, `node_modules`, `dist`, and generated caches out of Git.
3. In the [Render dashboard](https://dashboard.render.com/), select **New → Blueprint** and connect the repository. Set `UPSTOX_ACCESS_TOKEN` to your Upstox token when prompted. Leave the port and hostname to Render.
4. Deploy and open the service's HTTPS `.onrender.com` URL. The site opens without a login. Anyone with the URL can request market data and use your Upstox quota. The token stays on the server.
5. In **Data & setup**, select **Test API Access** to check the live feed. Use **Restore Workspace JSON** to bring over your backup. Watchlists, notes and saved screens stay in the browser for each site address.

When the token expires, update `UPSTOX_ACCESS_TOKEN` under **Environment** for the service and redeploy. The public `/healthz` check confirms the app started independently of Upstox access. [Free services](https://render.com/docs/free) sleep when idle and can lose the temporary ratio cache on restart. The app repopulates it on demand.

For manual Web Service setup, use `npm ci --include=dev && npm run build` to build, `npm start` to start, and `/healthz` for health checks. Copy the environment settings from `render.yaml` and enter your Upstox token in Render.

## Key Architectural & UX Enhancements in v4.0

1. **Progressive Disclosure & Two-Layer Information Architecture**:
   - **Layer 1 (Primary Decision Canvas)**: Global Command Palette (`⌘K` / `Ctrl+K`) with 500ms debounced type-ahead search, Recently Inspected Tickers, Watchlist bookmarks, One-Click Strategy Preset chips, and a curated default results table with a dynamic **Signal / Match Driver (`signalValue`)** column and inline **52-Week SVG Sparklines**.
   - **Layer 2 (On-Demand Depth)**: Collapsible slide-over Fundamental Bucket Drawer (`BUCKET_FILTERS` + visual ROE/P/E range sliders), Custom Boolean Formula Builder (`⌘Enter`), and expandable multi-year Profit & Loss, Balance Sheet, and Cash Flow statement accordions.
   - **Staged Disclosure Import Wizard**: 3-step CSV/JSON ingestion workflow with automated header alias mapping, a 5-row schema validation preview table, matched/unmatched NSE catalogue counts, and one-click **Undo Last Import** rollback protection.

2. **Humanized Company Research View (`src/Company.jsx` & `shared/fundamentals.js`)**:
   - **Calm Price Hero & Dynamic Window Picker**: Consolidated price and directional delta badge (`↑ +1.17%`), `"as of HH:mm"` provenance pill, dedicated 4-column secondary metrics sub-row (`Volume`, `Session Range`, `52-Week Range`, `Market Cap & P/E`), and timeframe window picker (`5D · 1M · 3M · 6M · 1Y · 5Y`) with dynamic window return calculation.
   - **Contextual Peer Comparison Strip**: Side-by-side sector/starter peer benchmark strip directly beneath the Price Hero.
   - **Executive Verdict Card & Multi-Factor Scorecard**: Deterministic `0–100` Composite Health Score weighted across Profitability & Returns (30%), Valuation Comfort (25%), Balance Sheet Health (20%), Growth & Efficiency (15%), and Price Trend & Momentum (10%), paired with an 8-point Decision Snapshot Checklist and rule-generated Plain-English Pros & Cons.
   - **Guided View vs. Pro Analyst View Toggle**: Switch seamlessly between Plain-English Narrative Ratio Cards (with formulas and sector comparisons) and a dense multi-column analyst ratio matrix.

3. **Ergonomic Financial Table & WCAG 2.2 AA+ Design System (`src/style.css`)**:
   - Strict `font-variant-numeric: tabular-nums` and right-aligned numerical columns paired with sticky left company identifier columns.
   - **Overview**, **Valuation**, **Quality** and **Trading** show different metrics for the same results. Use **Columns** to customize the table and **My columns** to return to your selection. CSV exports follow the visible metrics.

### Screener signals

Click a signal to see the rule, underlying figures, source and available reporting period. The count shows how many additional rules matched. An active formula takes priority. Otherwise the screener checks capital returns, debt, proximity to the yearly high and the session move first. It then checks profit and sales changes (over 15% and 10% in either direction), negative ROE, operating margin above 20%, dividend yield above 2% with positive P/E, positive P/E below 15, debt to equity below 0.5 and prices within 10% of the yearly low. A neutral summary appears when no rule matches. These thresholds describe the screen and do not constitute a recommendation.

## Quick Start

The running server retrieves market and company data only through Upstox REST. Access is for [private use](https://upstox.com/developer/api-documentation/api-usage-policy/). Limit access to the deployment. The app itself has no login. The browser displays reporting periods and calculation details. Network requests are visible to the browser, and the token stays on the server.

Key ratios, income and balance statements, promoter holdings and corporate actions use the [company fundamentals endpoints](https://upstox.com/developer/api-documentation/announcements/company-fundamentals-api/). The server caches complete records for up to 24 hours and paces requests by endpoint. Annual changes use consecutive reporting years. Debt to equity requires a separate debt figure and same-period equity. Dividend yield uses trailing 12-month payouts and a positive price. Split or bonus events during the period can leave the yield unavailable. Missing fields can be supplied through the existing CSV/JSON import.

The screener ranks companies by estimated market capitalization, largest first. A dated local reference in `data/market-caps.json` provides initial closing estimates and issued share counts by ISIN. REST quotes update estimates using price × issued shares ÷ 10,000,000. Share counts are fixed until this reference is replaced, so corporate actions can cause discrepancies. To rebuild it from local NSE security and closing reports, use `node scripts/build-capital.mjs YYYY-MM-DD security.csv closing.csv` with uncompressed files for the same session.

The market overview checks Upstox every 30 seconds while visible for NIFTY 50, SENSEX, NIFTY BANK and the nearest unexpired standard MCX Crude Oil future. The crude card shows its expiry and price per barrel. The server selects the contract through Upstox instrument search with a local fallback list of unexpired contracts independently of the stock indices. Daily changes use the previous close when available.

Company charts support 5D through 20Y, with daily, weekly and monthly candles. Daily history is fetched in chunks within the provider's per-request limit; the chart shows the actual available dates for newer listings. The ratio matrix shows its coverage count and a refresh action. Missing upstream ratios can load from published company-page ratios and explicit income/balance-sheet rows, with source, reporting period and basis shown on sourced fields. Unpublished metrics remain unavailable.

Install Node.js 22 or newer, extract the archive, and run:

```sh
npm ci
cp .env.example .env
```

Edit `.env` and place your Upstox access token after `UPSTOX_ACCESS_TOKEN=`. Then run:

```sh
npm run dev
```

For single-server production mode locally:

```sh
npm run build
npm start
```

Run automated tests at any time via:

```sh
npm test
```
