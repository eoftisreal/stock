# P/E and VISL EPS investigation

Checked 22 October 2026. Values were not silently replaced.

## Reliance P/E

The local cache attributes P/E 18.53 to Upstox key ratios, retrieved 21 October 2026 at 22:58:44 UTC. EPS 55.22 comes from Screener’s consolidated TTM income table. Their price and earnings inputs have not been established as compatible.

[Upstox’s key-ratios documentation](https://upstox.com/developer/api-documentation/get-key-ratios/) defines P/E, but the documented response contains ratio name, company value and sector value. It supplies no earnings period, basic/diluted EPS definition, accounting basis or price observation date. Retrieval time cannot substitute for any of those. The app now retains the raw response record and the exact ISIN endpoint, and explicitly describes this as a provider-reported multiple. Obtaining the provider’s calculation inputs remains unresolved.

## VISL identity and source value

- Catalogue identity: `VISL`, Vedanta Iron and Steel, `NSE_EQ|INE1CLE01013`.
- [NSE’s company page](https://www.nseindia.com/get-quote/equity/VISL/Vedanta-Iron-and-Steel-Limited) confirms the symbol and ISIN. The extreme number alone is not evidence of a mapping error.
- The cached EPS is -288200, retrieved from [Screener’s consolidated profit-and-loss table](https://www.screener.in/company/VISL/consolidated/#profit-loss) at 20:38:49 UTC on 21 October 2026. The page also displayed -288,200.00 in its Mar 2026 “EPS in Rs” row during this investigation. The parser reads an explicit per-share row and applies no crore conversion to EPS.
- That page does not establish the exact basic/diluted or weighted-average share denominator used for the historical annual number. Its amount cannot be validated by dividing group net profit by today’s share count.

## Company filing and accounting basis

The company’s [June 2026 consolidated results](https://www.vedantaironandsteel.com/wp-content/uploads/2026/07/Consolidated-financials-Q1-FY-2026-27.pdf), approved 29 July 2026, give relevant context:

- Note 3 (PDF page 9) describes the demerger becoming effective in May 2026, share allotment, and re-presentation of comparative periods. It also discusses the MetCoke transfer and discontinued port business, so earnings scope matters as well as shares.
- Note 7 (PDF page 11) states that basic/diluted EPS retrospectively reflects the shares issued under the scheme from the earliest comparative period.
- These statements establish a later re-presented basis; they do not identify the denominator used by the cached Screener row. We have not reproduced that cached number from a compatible earnings numerator and historical share denominator.

The app therefore preserves the reported value, flags it for review, links the filing and excludes it from ordinary EPS screening. It does not infer a replacement from current capital, price or provider P/E. Applying a replacement requires a separately attributed filing observation with its period, share basis, earnings scope and calculation inputs.
