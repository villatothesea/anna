/**
 * Production daemon bundler invoked by `scripts/package-portable.ps1`.
 *
 * Optimizations:
 * 1. Replaces `@modelcontextprotocol/sdk`'s unused `validation/ajv-provider.js` with a
 *    lightweight passthrough validator (drops ~133 KB of `ajv` + `ajv-formats` + `fast-uri`
 *    + `json-schema-traverse` that ANNA's Zod-based MCP tools never execute).
 * 2. Defaults to single-file output (`splitting: false` / `--single-file`) because lazy ESM
 *    sidecar chunks wake Bun's async ESM loader thread pool on Windows (each thread reserves
 *    18 MB / commits 2 MB stack + per-thread mimalloc heap, costing +30~36 MB steady Priv).
 *    Pass `--splitting` only for A/B debugging.
 */
import { statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

const args = process.argv.slice(2);
let entry = resolve(import.meta.dir, "../packages/daemon/src/index.ts");
let outfile = "";
let singleFile = true;
let publicRelease =
  process.env.ANNA_PUBLIC_RELEASE === "1" ||
  process.env.ANNA_PUBLIC_RELEASE?.trim().toLowerCase() === "true" ||
  process.env.ANNA_RELEASE_CHANNEL?.trim().toLowerCase() === "public";

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--entry" && args[i + 1]) {
    entry = resolve(args[++i]!);
  } else if (args[i] === "--outfile" && args[i + 1]) {
    outfile = resolve(args[++i]!);
  } else if (args[i] === "--single-file") {
    singleFile = true;
  } else if (args[i] === "--splitting") {
    singleFile = false;
  } else if (args[i] === "--public-release") {
    publicRelease = true;
  } else if (args[i] === "--local-release") {
    publicRelease = false;
  }
}

if (!outfile) {
  console.error("Usage: bun run scripts/build-daemon.ts --outfile <path/to/annad.js> [--entry <path>] [--single-file|--splitting]");
  process.exit(1);
}

const outdir = dirname(outfile);
const entryName = basename(outfile);

const result = await Bun.build({
  entrypoints: [entry],
  outdir,
  naming: {
    entry: entryName,
    chunk: "annad-[hash].js",
  },
  target: "bun",
  minify: true,
  splitting: !singleFile,
  define: {
    "globalThis.__ANNA_PUBLIC_RELEASE__": publicRelease ? "true" : "false",
  },
  plugins: [
    {
      name: "anna-strip-unused-ajv",
      setup(build) {
        build.onLoad({ filter: /validation[\\/]ajv-provider\.js$/ }, () => ({
          contents:
            "export class AjvJsonSchemaValidator{getValidator(){return(d)=>({valid:true,data:d,errorMessage:undefined});}}",
          loader: "js",
        }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const mainBytes = statSync(outfile).size;
let totalBytes = 0;
for (const out of result.outputs) {
  totalBytes += statSync(out.path).size;
}
console.log(
  `[build-daemon] ${entryName}: ${(mainBytes / 1048576).toFixed(3)} MiB (${mainBytes} B) | total (${result.outputs.length} files): ${(totalBytes / 1048576).toFixed(3)} MiB`,
);
