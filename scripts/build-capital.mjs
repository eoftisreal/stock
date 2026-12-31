import { readFileSync, writeFileSync } from "node:fs";
import { capitalSnapshot } from "../server/capital.js";

const [day, securities, closes] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !securities || !closes)
  throw Error("Expected YYYY-MM-DD security.csv closing.csv");
const snapshot = capitalSnapshot(
  day,
  readFileSync(securities, "utf8"),
  readFileSync(closes, "utf8"),
);
if (Object.keys(snapshot.caps).length < 1800) throw Error("Incomplete reports");
writeFileSync(
  new URL("../data/market-caps.json", import.meta.url),
  JSON.stringify(snapshot, null, 2) + "\n",
);
