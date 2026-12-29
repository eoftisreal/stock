const TABS = [
  "Screener",
  "Watchlist",
  "Saved screens",
  "Compare",
  "Data & setup",
];
export function readRoute(url) {
  const u = new URL(url, "http://localhost");
  const params = u.searchParams;
  let path;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    path = "/";
  }
  const company = /^\/company\/([A-Z0-9&_.-]{1,40})$/.exec(path)?.[1] || null;
  return {
    company,
    tab:
      TABS.find((tab) =>
        company
          ? tab === params.get("from")
          : tab.toLowerCase().replaceAll(" ", "-") === path.slice(1),
      ) || "Screener",
    applied: params.get("q") || "",
    search: params.get("search") || "",
    sector: params.get("sector") || "all",
    scope: ["all", "starter", "imported", "watch"].includes(params.get("scope"))
      ? params.get("scope")
      : "all",
    capBucket: ["large", "mid", "small"].includes(params.get("cap"))
      ? params.get("cap")
      : "all",
    selected: (params.get("symbols") || "")
      .split(",")
      .filter((s) => /^[A-Z0-9&_.-]{1,40}$/.test(s))
      .slice(0, 4),
  };
}
export function routeUrl(state) {
  const params = new URLSearchParams();
  if (state.company) params.set("from", state.tab);
  for (const [key, value] of Object.entries({
    q: state.applied,
    search: state.search,
    sector: state.sector,
    scope: state.scope,
    cap: state.capBucket,
    symbols: state.selected?.join(","),
  }))
    if (value && value !== "all") params.set(key, value);
  const path = state.company
    ? `/company/${encodeURIComponent(state.company)}`
    : `/${state.tab.toLowerCase().replaceAll(" ", "-")}`;
  return path + (params.size ? `?${params}` : "");
}
