import { FIELDS, compileQuery } from "./screen.js";
import { validateFundamentals } from "./import.js";
export function validateWorkspace(w, defaults = {}) {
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
