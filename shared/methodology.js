export const METHODOLOGY_VERSION = "2.0.0";
export const METHODOLOGY = `Research score 2.0.0. This is a deterministic absolute-threshold model, not a forecast or peer-relative valuation.
All 12 required inputs must be usable; otherwise the composite is withheld. Missing factor inputs produce no factor score. No missing values are imputed. P/E and P/B must be positive for scoring. ROE/ROCE beyond ±200%, or with known nonpositive equity, are excluded pending denominator review; the raw value remains visible. This is a review threshold, not proof of a data error. ETF/fund/index fundamentals and bank/financial-sector D/E, ROCE and operating margin are not applicable. Unclassified instruments may require manual suitability review.
Let clamp(x,a,b)=max(a,min(b,x)), round=nearest integer. Percentages use percentage points, not fractions.
Profitability (30%): clamp(round(min(100,ROE/22*85)*.45 + min(100,ROCE/22*85)*.35 + min(100,OPM/20*80)*.20),15,98).
Valuation (25%): round(clamp(105-PE*1.8,20,95)*.70 + clamp(100-PB*8,20,95)*.30).
Leverage (20%): D/E=0 → 95; ≤0.3 → 88; ≤0.7 → 75; ≤1.2 → 58; otherwise 35. Negative D/E is excluded.
Growth (15%): round(clamp(50+salesGrowth*2.2,20,96)*.5 + clamp(50+profitGrowth*1.8,20,96)*.5).
Momentum (10%): round(clamp(((price-low52)/(high52-low52)*100)*.85+10+clamp(change*2,-10,10),15,96)). Requires positive price, positive low, and high greater than low.
Composite: round(profitability*.30+valuation*.25+leverage*.20+growth*.15+momentum*.10). ≥72: Strong Alignment; <48: Watch / Elevated Risk; otherwise Balanced Profile. These labels describe this model only.
Factor colors: ≥70 strong, 50–69 neutral, below 50 warning. Checklist thresholds are shown beside each input and do not affect the composite. Provider sector benchmarks do not affect scores. Their population, sample size, method and date are unknown unless supplied by the provider.
Freshness is disclosed by source retrieval time and observation/reporting period. Completeness does not establish independent validation or predictive reliability. Scores are not adjusted for freshness; inspect timestamps before use.`;
