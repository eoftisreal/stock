import { build } from "esbuild";
import { brotliCompressSync, constants } from "node:zlib";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const fileName = "stockscope.cjs";
export const maxBytes = 990000;

// Only build outputs and the public instrument catalogue belong in the release.
export async function pack() {
  const bundle = await build({
    entryPoints: ["server/index.js"],
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    write: false,
    minify: true,
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  });
  const files = { "server/index.mjs": bundle.outputFiles[0].text };
  files["data/instruments.json"] = readFileSync("data/instruments.json", "utf8");
  for (const entry of readdirSync("dist", { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name).replaceAll("\\", "/");
    if (!entry.isFile() || !/^dist\/(index\.html|assets\/[\w.-]+)$/.test(path) || path.endsWith(".map"))
      throw Error("Unexpected build output: " + path);
    const data = readFileSync(path);
    files[path] = /\.(html|js|css)$/.test(path) ? data.toString("utf8") : [data.toString("base64")];
  }
  if (!files["dist/index.html"]) throw Error("Missing client build.");
  const payload = brotliCompressSync(Buffer.from(JSON.stringify(files)), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
  }).toString("base64");
  const start = `const fs = require("node:fs");
const path = require("node:path");
const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "stockscope-"));
const files = JSON.parse(require("node:zlib").brotliDecompressSync(Buffer.from("${payload}", "base64")));
for (const [file, data] of Object.entries(files)) {
  const dest = path.join(root, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Array.isArray(data) ? Buffer.from(data[0], "base64") : data);
}
process.chdir(root);
import(require("node:url").pathToFileURL(path.join(root, "server/index.mjs")).href);
`;
  const id = createHash("sha256").update(start).digest("hex").slice(0, 20);
  const content = `process.env.STOCKSCOPE_RELEASE = "${id}";\n` + start;
  const size = Buffer.byteLength(content);
  if (size > maxBytes) throw Error(`Release is too large (${size} bytes). No upload.`);
  return { id, content, size };
}
