# Reliability changes and verification

Updated 22 October 2026. Replaces earlier unsupported browser and WCAG verification claims.

## Implemented

- Screening counts matched, failed and not evaluated instruments against every referenced field, including OR branches and market-cap filters. Missing counts are available per metric. Missing, invalid, pending, unsuitable and not-applicable values cannot qualify as zero. Unavailable refresh values can retain historical values while remaining ineligible.
- Full selected-universe fundamentals loading is explicit, cancellable and reports progress. Every selected instrument is attempted; unavailable provider inputs can still leave coverage incomplete. Partial matches are provisional. No-rules eligibility is distinguished from fundamental completeness.
- Removed EPS inferred from price / provider P/E. Provider P/E and displayed price / EPS are disclosed separately, with a 0.02 ratio-point rounding tolerance and an explanation when provider inputs are unknown.
- Statement derivation requires explicit compatible basis and INR-crore units. Growth requires annual intervals; cross-row calculations require matching periods. Total liabilities, partial debt, PBT and PBDT are not substituted for borrowings or EBIT. Unqualified statements remain viewable without generating ratios.
- Quote observation and retrieval times are separate, dated and displayed in IST. Quotes are snapshots without an unverified live/closed-market claim. Older observations cannot replace newer quotes. Browser caches use v5 to avoid reusing previously inferred EPS.
- Metric attribution travels through research, comparison details and CSV exports: source, period, basis, units, retrieval and state. Unknown provider inputs and benchmark population/method/date are disclosed.
- Extreme return ratios remain visible but are excluded from ordinary signals and scoring. The disclosed ±200% review threshold is not a diagnosis of a parsing error or denominator defect.
- Scoring methodology 2.0.0 is visible in the report, including formulas, weights, thresholds, clamps and exclusions. Missing inputs are not imputed; incomplete composites are withheld. Completeness does not establish validation. Saved screens record methodology version and filter context.
- Peer shortcuts use matching recorded sectors only, with an honest empty state. Sector labels are catalogue/imported classifications, not a verified industry taxonomy. Provider benchmarks are not represented as calculated from the shortcut strip.
- Explicit ETF names are flagged and catalogue instrument types preserved when present. Inapplicable company metrics cannot score these funds. Identified banks/financial businesses do not receive ordinary D/E, ROCE or OPM scores. Other unclassified instruments may require manual classification.
- Global company/strategy search and result filtering have distinct labels. Palette examples match supported searches. Exact tickers can be opened outside active results.
- Comparisons contain curated metric rows and separate source details. Empty unit parentheses were removed.
- Company, screen and comparison URLs preserve filters and selections. New destinations start at the top; Back restores stored scroll position. Chart series, returns and indicators use one request context; superseded responses cannot populate a newer range.
- Guided strategies start with four choices, with more on demand. Supporting report findings/checklists are expandable. Tables retain company identity during horizontal scrolling. Modal focus trapping/restoration, focus outlines, touch-target CSS and dynamic announcements were added.
- Imports validate provenance, basis, explicit unit conflicts, numeric types, duplicates and malformed input before commit. Preview explains units/replacement. Undo restores the prior imported dataset. Backups retain screens, notes, watchlists, comparison selections and imported attribution. Browser-local storage limitations are explained.
- Backend remains bound to loopback. Host/Origin checks reject remote browser callers; per-IP requests are bounded to 600/minute; JSON bodies are bounded. Credentials remain server-side. This is a local application boundary, not public multi-user authentication.

## Automated verification

Run `npm.cmd run build`, then `npm.cmd test` on Windows. Fixtures cover formulas, missing/zero inputs, active-rule coverage, negative/outlier values, P/E disclosure, timestamp age, stale quote/chart responses, CSV attribution, backup round trips, Host/Origin checks, rate limits, cache coalescing and upstream failures. A security check scans built assets for the configured backend token without printing it.

## Pending before wider release

- Real touch-device tasks, keyboard overlap and narrow-screen chart/table interaction.
- Screen-reader testing, measured contrast, modal behavior and complete keyboard research/comparison tasks.
- Browser Back/Forward, reload and scroll restoration; automated coverage validates serialization rather than browser rendering.
- File-picker, preview/commit/undo interaction and storage-quota failures; automated tests cover validators and serialized round trips.
- Cold/warm time to first useful results and responsiveness under real provider latency. No performance targets have been invented.
- Independent exchange-filing reconciliation, verified industry taxonomy, complete fund classification and provider benchmark methodology.
- Deployment configuration and authentication if hosted beyond loopback. Local safeguards do not constitute a public-deployment security audit.

The initial pass did not include browser or filing checks. The follow-up below adds targeted checks; it is not a full accessibility, financial-data or real-device audit.

## Follow-up: remaining review items

- P/E narratives and reference formulas explicitly describe a provider-reported multiple; unknown earnings basis and observation date are not represented as established inputs. The documented Upstox response does not provide either field. See [DATA_INVESTIGATION.md](DATA_INVESTIGATION.md).
- Unchanged partial values retain their original attribution. Changed values clear the previous observation’s metadata before applying new metadata, independently of JSON property order. Null updates cannot reattribute retained historical values.
- Provider ingestion preserves the exact ISIN-specific dataset URL and raw ratio record. Supplemental ingestion records the company-page section, row/period where applicable and calculation inputs. Old disk caches without this provenance schema are not reused; browser ratio cache is v6. Unrecoverable attribution is refreshed rather than invented.
- Extreme EPS is retained and marked for review in the snapshot, metric cards and source details, and excluded from EPS screening. The VISL investigation links the company’s demerger/comparative reporting notes without substituting an inferred EPS.
- Unsupported bank/instrument models are distinguished from missing data, invalid data, not-applicable metrics and review-required inputs. A withheld driver has a gray indicator.
- Methodology is split into eligibility rules, a factor/formula table and interpretation/freshness sections. Old company-page implementation headings are replaced with task-oriented wording.
- Headers wrap and use concise status text. Grid/flex children can shrink; result tables retain their own horizontal scrolling. No global overflow hiding was added.
- Company catalogue and lazy-module navigation use named loading skeletons. Quote responses are selected by requested symbol.
- `node scripts/check-ui.mjs` runs headless Chrome with isolated fixture data and delayed catalogue/module responses. It checks desktop width 1,348, narrow width 390, internal table scrolling, visible company-loading state, the five-row methodology table, retired wording and the neutral unsupported-bank state. It makes no live provider calls. Chrome path can be set with `CHROME_PATH`.

Real touch, screen-reader and live-provider performance checks listed above remain pending.

Latest follow-up result: production build passed; 51 automated tests passed. Fixture-based headless Chrome at a 1,348 px desktop viewport measured client/document widths of 1,333/1,333 px (scrollbar excluded); both company and screener measured 390/390 px at the narrow viewport. Wide tables scrolled internally. Company loading, methodology rows, retired wording and unsupported-bank indicators passed their browser assertions. Narrow chart-range and section navigation retain local horizontal scrolling; this is not real-touch verification.
