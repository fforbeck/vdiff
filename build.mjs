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
const OUTPUT = "dist/index.cjs";

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  target: "node18",
  format: "cjs",
  outfile: OUTPUT,
  minify: true,
  treeShaking: true,
  external: ["web-tree-sitter", "tree-sitter-wasms"],
  logOverride: { "empty-import-meta": "silent" },
  define: {
    VDIFF_API_BASE_URL: JSON.stringify(process.env.VDIFF_API_BASE_URL || "https://vdiff.app"),
    VDIFF_VERSION: JSON.stringify(pkg.version),
  },
});

chmodSync(OUTPUT, 0o755);

const sizeKB = (readFileSync(OUTPUT).length / 1024).toFixed(0);
console.log(`[build] done → ${OUTPUT} (${sizeKB} KB)`);
