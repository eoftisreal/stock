import { FIELDS, compileQuery } from "./screen.js";
import { validateFundamentals } from "./import.js";
export function validateWorkspace(w, defaults = {}) {
  if (w?.annualFigures !== undefined) {
    const isObject = (x) => x && typeof x === "object" && !Array.isArray(x);
    if (
      !isObject(w.annualFigures) ||
      !Object.entries(w.annualFigures).every(
        ([key, years]) =>
          /^NSE_EQ\|[A-Z0-9]{12}:(consolidated|standalone)$/.test(key) &&
          isObject(years) &&
          Object.entries(years).every(
            ([period, values]) =>
              /^\d{4}-(0[1-9]|1[012])$/.test(period) &&
              isObject(values) &&
              Object.entries(values).every(
                ([field, value]) =>
                  ["receivables", "inventory", "payables", "cogs"].includes(
                    field,
                  ) &&
                  Number.isFinite(value) &&
                  (field === "cogs" ? value > 0 : value >= 0),
              ),
          ),
      )
    )
      throw Error("Invalid annual ratio inputs in backup.");
  }
  const symbols = (v) =>
    Array.isArray(v) &&
    v.every((s) => typeof s === "string" && /^[A-Z0-9&_.-]{1,40}$/.test(s));
  if (
    !w ||
    !symbols(w.watch) ||
    !Array.isArray(w.screens) ||
    !w.screens.every(
      (s) => typeof s.name === "string" && typeof s.query === "string",
    ) ||
    !w.notes ||
    Array.isArray(w.notes) ||
    typeof w.notes !== "object" ||
    !Object.values(w.notes).every((v) => typeof v === "string") ||
    !Array.isArray(w.columns) ||
    !w.columns.every((k) => Object.hasOwn(FIELDS, k)) ||
    !Array.isArray(w.fundamentals) ||
    (w.comparison && (!symbols(w.comparison) || w.comparison.length > 4))
  )
    throw Error("Invalid workspace backup.");
  w.screens.forEach((s) => compileQuery(s.query));
  return {
    ...defaults,
    ...w,
    fundamentals: w.fundamentals.length
      ? validateFundamentals(w.fundamentals)
      : [],
  };
}
