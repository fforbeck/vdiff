import { build } from "esbuild";
import { readFileSync, chmodSync, existsSync } from "fs";

// Load .env if present (no dependency needed)
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq);
    const val = trimmed.slice(eq + 1);
    if (!process.env[key]) process.env[key] = val;
  }
}

const pkg = JSON.parse(readFileSync("package.json", "utf-8"));
const CLI_OUTPUT = "dist/index.cjs";
const CORE_OUTPUT = "dist/core.js";

const commonOptions = {
  bundle: true,
  platform: "node",
  target: "node18",
  minify: true,
  treeShaking: true,
  external: ["web-tree-sitter", "tree-sitter-wasms"],
  logOverride: { "empty-import-meta": "silent" },
  define: {
    VDIFF_API_BASE_URL: JSON.stringify(process.env.VDIFF_API_BASE_URL || "https://vdiff.app"),
    VDIFF_VERSION: JSON.stringify(pkg.version),
  },
};

// Build CLI binary (CJS for hashbang compatibility)
await build({
  ...commonOptions,
  entryPoints: ["src/index.ts"],
  format: "cjs",
  outfile: CLI_OUTPUT,
});

chmodSync(CLI_OUTPUT, 0o755);

// Build core library (ESM for modern imports)
await build({
  ...commonOptions,
  entryPoints: ["src/core/index.ts"],
  format: "esm",
  outfile: CORE_OUTPUT,
});

const cliSizeKB = (readFileSync(CLI_OUTPUT).length / 1024).toFixed(0);
const coreSizeKB = (readFileSync(CORE_OUTPUT).length / 1024).toFixed(0);
console.log(`[build] done → ${CLI_OUTPUT} (${cliSizeKB} KB)`);
console.log(`[build] done → ${CORE_OUTPUT} (${coreSizeKB} KB)`);
