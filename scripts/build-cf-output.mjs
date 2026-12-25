#!/usr/bin/env node
// ============================================================================
// Kandy & Hope's Marvel Card Vault — Cloudflare Build Output v1 Builder (V1.24)
// Zero-dependency Node ESM builder for `cf@1.2.0 deploy --prebuilt`.
// Emits:
//   .cloudflare/output/v1/config.json
//   .cloudflare/output/v1/workers/default/worker.config.json
//   .cloudflare/output/v1/workers/default/bundle/worker.js
//   .cloudflare/output/v1/workers/default/assets/...  (.assetsignore filtered)
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ALWAYS_EXCLUDED = new Set(['.cloudflare', '.git', '.assetsignore']);

const ROOT_CONFIG = {
  producer: { name: 'build-cf-output', version: '1.0.0' },
  buildContext: { isPreview: false }
};

const WORKER_CONFIG = {
  name: 'marvel-vault',
  compatibilityDate: '2026-12-25',
  assets: { runWorkerFirst: ['/api/*'] },
  observability: { enabled: true, traces: { enabled: true } },
  env: {
    ASSETS: { type: 'assets' },
    GEMINI_API_KEY: { type: 'secret' }
  },
  manifest: {
    type: 'partial',
    mainModule: 'worker.js',
    modules: {}
  }
};

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '__GLOBSTAR__')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/__GLOBSTAR__/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function loadAssetsIgnoreMatchers(repoRoot) {
  const ignorePath = path.join(repoRoot, '.assetsignore');
  const matchers = [];

  if (!fs.existsSync(ignorePath)) {
    return matchers;
  }

  const lines = fs.readFileSync(ignorePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const normalized = trimmed.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!normalized) continue;
    const regex = globToRegExp(normalized);
    const hasSlash = normalized.includes('/');
    const hasGlob = /[*?]/.test(normalized);

    matchers.push((relPosix, baseName) => {
      if (regex.test(relPosix)) return true;
      if (!hasSlash && !hasGlob && baseName === normalized) return true;
      if (!hasGlob && relPosix.startsWith(`${normalized}/`)) return true;
      return false;
    });
  }

  return matchers;
}

function isExcluded(relPosix, baseName, matchers) {
  if (ALWAYS_EXCLUDED.has(baseName) || ALWAYS_EXCLUDED.has(relPosix)) return true;
  if (relPosix.startsWith('.cloudflare/') || relPosix.startsWith('.git/')) return true;
  for (const matches of matchers) {
    if (matches(relPosix, baseName)) return true;
  }
  return false;
}

export function buildCloudflareOutput({ repoRoot = process.cwd() } = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const workerSrcPath = path.join(resolvedRoot, 'src', 'worker.js');
  if (!fs.existsSync(workerSrcPath)) {
    throw new Error(`Missing Worker entrypoint: ${workerSrcPath}`);
  }

  const outputRoot = path.join(resolvedRoot, '.cloudflare', 'output', 'v1');
  const workerDir = path.join(outputRoot, 'workers', 'default');
  const bundleDir = path.join(workerDir, 'bundle');
  const assetsDir = path.join(workerDir, 'assets');
  const workerConfigPath = path.join(workerDir, 'worker.config.json');
  const matchers = loadAssetsIgnoreMatchers(resolvedRoot);

  fs.rmSync(outputRoot, { recursive: true, force: true });
  fs.mkdirSync(bundleDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  fs.writeFileSync(path.join(outputRoot, 'config.json'), JSON.stringify(ROOT_CONFIG, null, 2) + '\n', 'utf8');
  fs.writeFileSync(workerConfigPath, JSON.stringify(WORKER_CONFIG, null, 2) + '\n', 'utf8');
  fs.copyFileSync(workerSrcPath, path.join(bundleDir, 'worker.js'));

  let assetCount = 0;
  let skippedCount = 0;

  function copyTree(srcDir, dstDir, relPrefix) {
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (isExcluded(relPosix, entry.name, matchers)) {
        skippedCount++;
        continue;
      }

      const srcPath = path.join(srcDir, entry.name);
      const dstPath = path.join(dstDir, entry.name);

      if (entry.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true });
        copyTree(srcPath, dstPath, relPosix);
      } else if (entry.isFile()) {
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        fs.copyFileSync(srcPath, dstPath);
        assetCount++;
      } else {
        skippedCount++;
      }
    }
  }

  copyTree(resolvedRoot, assetsDir, '');

  return { outputRoot, assetCount, skippedCount, workerConfigPath };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const result = buildCloudflareOutput();
  console.log(`Built Cloudflare Output v1 at ${result.outputRoot} (${result.assetCount} assets copied, ${result.skippedCount} entries skipped).`);
}
