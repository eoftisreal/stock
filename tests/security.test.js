import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import dotenv from "dotenv";
process.env.NODE_ENV = "test";
process.env.UPSTOX_ACCESS_TOKEN = "SECURITY_FIXTURE_TOKEN";
const { app } = await import("../server/index.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.on("listening", resolve));
after(() => server.close());
test("local request limit returns a bounded retry response", async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  let limited;
  for (let i = 0; i < 601; i++) {
    const response = await fetch(base + "/api/health");
    await response.text();
    if (response.status === 429) {
      limited = response;
      break;
    }
    assert.equal(response.status, 200);
  }
  assert.equal(limited?.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
});
test(
  "built client assets contain no configured backend token",
  { skip: !existsSync("dist/assets") },
  () => {
    const environment = existsSync(".env")
      ? dotenv.parse(readFileSync(".env"))
      : {};
    const tokens = [
      environment.UPSTOX_ACCESS_TOKEN,
      "SECURITY_FIXTURE_TOKEN",
    ].filter(
      (value) =>
        value &&
        value.length > 12 &&
        !/placeholder|your_|replace_/i.test(value),
    );
    for (const file of readdirSync("dist/assets")) {
      if (!/\.(js|css)$/.test(file)) continue;
      const contents = readFileSync(`dist/assets/${file}`, "utf8");
      for (const token of tokens)
        assert.ok(
          !contents.includes(token),
          "Backend credential found in a built asset",
        );
    }
  },
);
