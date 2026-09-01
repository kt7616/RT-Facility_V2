#!/usr/bin/env node
"use strict";

import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PAGE_ASSET_LIMIT = 25 * 1024 * 1024;
const CHUNK_SIZE = 20 * 1024 * 1024;
const OVER_LIMIT_BIN = new Set(["rt/indices.bin", "rt/durs.bin"]);

const publishDir = path.dirname(fileURLToPath(import.meta.url));
const locationSrc = path.resolve(publishDir, "..");
const appsRoot = path.resolve(locationSrc, "..");
const trendSrc = path.join(appsRoot, "20260804_RT_Trend_Forecast");
const simulationSrc = path.join(appsRoot, "20260819_最適配置_ver2");
const outDir = parseOutDir();
const siteDir = path.join(outDir, "site");

const locationDataExcludes = new Set([
  "gadm41_JPN_1.json",
  "gadm41_JPN_2.json",
  "ndb_rt_claims_11.json",
]);

const summary = {
  generatedAt: new Date().toISOString(),
  output: path.relative(publishDir, outDir).replace(/\\/g, "/"),
  pagesAssetLimitBytes: PAGE_ASSET_LIMIT,
  chunkSizeBytes: CHUNK_SIZE,
  apps: ["location", "trend", "simulation"],
  splitFiles: [],
};

function parseOutDir() {
  const idx = process.argv.indexOf("--out");
  if (idx >= 0) {
    if (!process.argv[idx + 1]) throw new Error("--out requires a path");
    return path.resolve(process.cwd(), process.argv[idx + 1]);
  }
  return path.join(publishDir, "cloudflare-pages");
}

function toPosix(p) {
  return p.replace(/\\/g, "/");
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

function requireInside(parent, child, label) {
  if (!inside(parent, child)) {
    throw new Error(`${label} is outside the expected root: ${child}`);
  }
}

async function requirePath(p, label) {
  try {
    await access(p);
  } catch {
    throw new Error(`${label} not found: ${p}`);
  }
}

async function copyFileChecked(src, dest) {
  const s = await stat(src);
  if (s.size > PAGE_ASSET_LIMIT) {
    throw new Error(
      `Cloudflare Pages asset limit exceeded (${s.size} bytes): ${src}`
    );
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(src, dest);
}

async function copyTextWithTransform(src, dest, transform) {
  await mkdir(path.dirname(dest), { recursive: true });
  const text = await readFile(src, "utf8");
  await writeFile(dest, transform(text), "utf8");
}

async function copyDir(src, dest, options = {}, rel = "") {
  const entries = await readdir(src, { withFileTypes: true });
  await mkdir(dest, { recursive: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const childRel = toPosix(rel ? path.join(rel, entry.name) : entry.name);
    if (options.exclude && options.exclude(childRel, entry)) continue;
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath, options, childRel);
    } else if (entry.isFile()) {
      if (options.fileHandler) {
        await options.fileHandler(srcPath, destPath, childRel);
      } else {
        await copyFileChecked(srcPath, destPath);
      }
    }
  }
}

async function splitBinary(src, dest, rel) {
  const srcStat = await stat(src);
  const input = await open(src, "r");
  const hash = createHash("sha256");
  const chunks = [];
  let offset = 0;
  let partNo = 1;

  await mkdir(path.dirname(dest), { recursive: true });
  try {
    while (offset < srcStat.size) {
      const len = Math.min(CHUNK_SIZE, srcStat.size - offset);
      const buf = Buffer.allocUnsafe(len);
      const { bytesRead } = await input.read(buf, 0, len, offset);
      if (bytesRead <= 0) throw new Error(`Unexpected EOF while splitting ${src}`);
      const chunk = buf.subarray(0, bytesRead);
      hash.update(chunk);
      const partName = `${path.basename(src)}.part${String(partNo).padStart(3, "0")}`;
      await writeFile(path.join(path.dirname(dest), partName), chunk);
      chunks.push(partName);
      offset += bytesRead;
      partNo += 1;
    }
  } finally {
    await input.close();
  }

  const manifest = {
    original: path.basename(src),
    size: srcStat.size,
    sha256: hash.digest("hex"),
    chunkSize: CHUNK_SIZE,
    chunks,
  };
  await writeFile(`${dest}.chunks.json`, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  summary.splitFiles.push({
    path: `site/simulation/app_data/${rel}`,
    size: srcStat.size,
    chunks,
  });
}

async function copySimulationDataFile(src, dest, rel) {
  const s = await stat(src);
  if (s.size <= PAGE_ASSET_LIMIT) {
    await copyFileChecked(src, dest);
    return;
  }
  if (!OVER_LIMIT_BIN.has(rel)) {
    throw new Error(`Unexpected file over 25 MiB: ${rel} (${s.size} bytes)`);
  }
  await splitBinary(src, dest, rel);
}

async function copySimulationJs() {
  const src = path.join(simulationSrc, "js");
  const dest = path.join(siteDir, "simulation", "js");
  await mkdir(dest, { recursive: true });
  const entries = await readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.name === "20_map_rendering.js") {
      await copyTextWithTransform(srcPath, destPath, (text) =>
        text.replaceAll('"source_data/geo/"', '"app_data/geo/"')
      );
    } else {
      await copyFileChecked(srcPath, destPath);
    }
  }
}

async function copySimulationGeoBorders() {
  const srcRoot = path.join(simulationSrc, "source_data", "geo");
  const destRoot = path.join(siteDir, "simulation", "app_data", "geo");
  const entries = await readdir(srcRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const srcFile = path.join(srcRoot, entry.name, "border.geojson");
    const destFile = path.join(destRoot, entry.name, "border.geojson");
    try {
      await copyFileChecked(srcFile, destFile);
    } catch (e) {
      throw new Error(`Missing simulation border asset for ${entry.name}: ${e.message}`);
    }
  }
}

async function copyStaticEntrypoints() {
  await copyFileChecked(path.join(publishDir, "register.html"), path.join(siteDir, "register.html"));
  await copyFileChecked(path.join(publishDir, "robots.txt"), path.join(siteDir, "robots.txt"));
  await copyFileChecked(path.join(publishDir, "_redirects"), path.join(siteDir, "_redirects"));
}

async function copyCloudflareProjectFiles() {
  await copyFileChecked(path.join(publishDir, "wrangler.toml"), path.join(outDir, "wrangler.toml"));
  await copyDir(path.join(publishDir, "functions"), path.join(outDir, "functions"));
}

async function copyLocationApp() {
  const dest = path.join(siteDir, "location");
  await copyFileChecked(path.join(locationSrc, "index.html"), path.join(dest, "index.html"));
  await copyFileChecked(path.join(locationSrc, "app.js"), path.join(dest, "app.js"));
  await copyFileChecked(path.join(locationSrc, "style.css"), path.join(dest, "style.css"));
  await copyDir(path.join(locationSrc, "data"), path.join(dest, "data"), {
    exclude(rel, entry) {
      return !rel.includes("/") && entry.isFile() && locationDataExcludes.has(entry.name);
    },
  });
}

async function copyTrendApp() {
  const dest = path.join(siteDir, "trend");
  await copyFileChecked(path.join(trendSrc, "index.html"), path.join(dest, "index.html"));
  await copyFileChecked(path.join(trendSrc, "app.js"), path.join(dest, "app.js"));
  await copyFileChecked(path.join(trendSrc, "style.css"), path.join(dest, "style.css"));
  await copyDir(path.join(trendSrc, "data"), path.join(dest, "data"));
}

async function copySimulationApp() {
  const dest = path.join(siteDir, "simulation");
  for (const name of ["index.html", "app.js", "app_chunks.json", "style.css"]) {
    await copyFileChecked(path.join(simulationSrc, name), path.join(dest, name));
  }
  await copySimulationJs();
  await copyDir(path.join(simulationSrc, "app_data"), path.join(dest, "app_data"), {
    fileHandler: copySimulationDataFile,
  });
  await copySimulationGeoBorders();
}

async function writeModuleReadme() {
  const text = `# Cloudflare Pages 配信モジュール

このディレクトリは \`../build-cloudflare-pages.mjs\` で生成された Cloudflare Pages 用の配信単位です。

- \`wrangler.toml\`: Pages プロジェクト \`rt-facility-map\` の設定
- \`functions/\`: 認証・登録・管理・閲覧ログ用 Pages Functions
- \`site/\`: 静的アセット。Cloudflare Pages の \`pages_build_output_dir\`

デプロイ前に Pages secrets に少なくとも次が入っていることを確認してください。

\`\`\`powershell
npx wrangler pages secret list --project-name rt-facility-map
\`\`\`

必要な secret: \`SESSION_SECRET\`, \`TURNSTILE_SECRET\`, \`RESEND_API_KEY\`, \`ADMIN_HASH\`, \`SIMULATION_PASSWORD_HASH\`

デプロイ:

\`\`\`powershell
cd cloudflare-pages
npx wrangler pages deploy
\`\`\`
`;
  await writeFile(path.join(outDir, "README.md"), text, "utf8");
}

async function writeModulePackageJson() {
  const pkg = {
    private: true,
    scripts: {
      deploy: "npx wrangler pages deploy",
      dev: "npx wrangler pages dev site",
      "secret:list": "npx wrangler pages secret list --project-name rt-facility-map",
    },
    devDependencies: {
      wrangler: "^4.0.0",
    },
  };
  await writeFile(path.join(outDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n", "utf8");
}

async function collectFiles(dir, rel = "") {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const childRel = toPosix(rel ? path.join(rel, entry.name) : entry.name);
    if (entry.isDirectory()) {
      out.push(...await collectFiles(abs, childRel));
    } else if (entry.isFile()) {
      const s = await stat(abs);
      out.push({ rel: childRel, size: s.size });
    }
  }
  return out;
}

async function verifyOutput() {
  const required = [
    "wrangler.toml",
    "functions/_middleware.js",
    "functions/_lib.js",
    "functions/api/register.js",
    "functions/api/beacon.js",
    "site/_redirects",
    "site/register.html",
    "site/robots.txt",
    "site/location/index.html",
    "site/location/app.js",
    "site/location/style.css",
    "site/trend/index.html",
    "site/trend/app.js",
    "site/trend/style.css",
    "site/simulation/index.html",
    "site/simulation/app.js",
    "site/simulation/app_chunks.json",
    "site/simulation/js/10_data_models.js",
    "site/simulation/app_data/rt/indices.bin.chunks.json",
    "site/simulation/app_data/rt/durs.bin.chunks.json",
    "site/simulation/app_data/geo/01_hokkaido/border.geojson",
  ];
  for (const rel of required) {
    await requirePath(path.join(outDir, ...rel.split("/")), rel);
  }

  const files = await collectFiles(outDir);
  const tooLarge = files.filter((f) => f.size > PAGE_ASSET_LIMIT);
  if (tooLarge.length) {
    throw new Error(
      "Cloudflare Pages asset limit violations:\n" +
        tooLarge.map((f) => `  ${f.size} ${f.rel}`).join("\n")
    );
  }

  const renderer = await readFile(
    path.join(siteDir, "simulation", "js", "20_map_rendering.js"),
    "utf8"
  );
  if (renderer.includes("source_data/geo/")) {
    throw new Error("simulation runtime still references source_data/geo/");
  }

  const siteFiles = files.filter((f) => f.rel.startsWith("site/"));
  const siteBytes = siteFiles.reduce((sum, f) => sum + f.size, 0);
  summary.fileCount = files.length + 1; // Include BUILD_MANIFEST.json itself.
  summary.siteFileCount = siteFiles.length;
  summary.siteBytes = siteBytes;
  await writeFile(
    path.join(outDir, "BUILD_MANIFEST.json"),
    JSON.stringify(summary, null, 2) + "\n",
    "utf8"
  );

  console.log(`Cloudflare Pages module ready: ${outDir}`);
  console.log(`Files: ${summary.fileCount} (site: ${siteFiles.length})`);
  console.log(`Site bytes: ${siteBytes.toLocaleString("en-US")}`);
  if (summary.splitFiles.length) {
    console.log("Split assets:");
    for (const f of summary.splitFiles) {
      console.log(`  ${f.path} -> ${f.chunks.length} chunks`);
    }
  }
}

async function main() {
  requireInside(publishDir, outDir, "output directory");
  requireInside(outDir, siteDir, "site directory");
  for (const [p, label] of [
    [path.join(publishDir, "wrangler.toml"), "wrangler.toml"],
    [path.join(publishDir, "functions"), "functions"],
    [locationSrc, "location app"],
    [trendSrc, "trend app"],
    [simulationSrc, "simulation app"],
  ]) {
    await requirePath(p, label);
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(siteDir, { recursive: true });

  await copyCloudflareProjectFiles();
  await copyStaticEntrypoints();
  await copyLocationApp();
  await copyTrendApp();
  await copySimulationApp();
  await writeModuleReadme();
  await writeModulePackageJson();
  await verifyOutput();
}

main().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
