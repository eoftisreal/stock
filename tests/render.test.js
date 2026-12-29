import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync } from "node:fs";
import { once } from "node:events";

const host = "stockscope-test.onrender.com";
Object.assign(process.env, {
  NODE_ENV: "test",
  RENDER: "true",
  RENDER_EXTERNAL_HOSTNAME: host,
  UPSTOX_ACCESS_TOKEN: "TEST_PROVIDER_TOKEN",
  APP_PASSWORD: "",
});
await assert.rejects(
  import("../server/index.js?missing-password"),
  /APP_PASSWORD/,
);
process.env.APP_PASSWORD = "test-password";
const { app } = await import("../server/index.js");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
after(() => server.close());

const auth = {
  Authorization:
    "Basic " + Buffer.from("stockscope:test-password").toString("base64"),
};
function request(path, headers = {}) {
  return new Promise((resolve, reject) => {
    http
      .get(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          path,
          headers: { Host: host, ...headers },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode, headers: res.headers, body }),
          );
        },
      )
      .on("error", reject);
  });
}

test("Render exposes only a minimal health probe before sign-in", async () => {
  const probe = await request("/healthz");
  assert.equal(probe.status, 200);
  assert.equal(probe.body, "OK");
  for (const path of ["/", "/company/TCS", "/api/health", "/api/diagnostics"]) {
    const response = await request(path);
    assert.equal(response.status, 401);
    assert.match(response.headers["www-authenticate"], /^Basic /);
  }
  const wrong =
    "Basic " + Buffer.from("stockscope:fake-password").toString("base64");
  assert.equal((await request("/", { Authorization: wrong })).status, 401);
});

test("Render accepts its own host and refuses unrelated sites", async () => {
  const path = "/api/health";
  const ok = await request(path, { ...auth, Origin: "https://" + host });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).tokenConfigured, true);
  assert.doesNotMatch(ok.body, /TEST_PROVIDER_TOKEN|test-password/);
  for (const headers of [
    { Host: "another.onrender.com" },
    { Host: "localhost" },
    { Origin: "https://another.onrender.com" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    assert.equal((await request(path, { ...auth, ...headers })).status, 403);
  }
  assert.equal((await request("/api/unknown", auth)).status, 404);
  const instruments = await request("/api/instruments", auth);
  assert.ok(JSON.parse(instruments.body).some((row) => row.symbol === "TCS"));
});

test(
  "Render serves built routes and assets after sign-in",
  {
    skip: !existsSync("dist/index.html"),
  },
  async () => {
    const home = await request("/", auth);
    assert.equal(home.status, 200);
    assert.equal((await request("/company/TCS", auth)).body, home.body);
    const asset = home.body.match(/src="(\/assets\/[^"]+\.js)"/)[1];
    assert.equal((await request(asset)).status, 401);
    const js = await request(asset, auth);
    assert.equal(js.status, 200);
    assert.match(js.headers["content-type"], /javascript/);
  },
);
