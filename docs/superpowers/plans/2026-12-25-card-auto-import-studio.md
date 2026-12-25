# Batch Card Auto-Import, Crop, Enhance & Identification Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an owner-only (`.gh-only`) in-app Batch Card Auto-Import Studio (`V1.24`) that scans a local folder, skips duplicates across directories, identifies 2026 Topps Chrome/Neon/Sapphire cards via a GitHub-PAT-authenticated Cloudflare Worker proxy to Gemini Vision, auto-crops/deskews/enhances each card (including feathered serial-stamp readability boost) in-browser with lazy-loaded OpenCV.js + pure-JS fallback, presents a fast keyboard-driven Review Queue, commits approved cards atomically via the GitHub Git Data API, and exports a standardized UTF-8 XML manifest.

**Architecture:** Zero-build static SPA preserved — all browser importer logic lives in lazy-loaded ES modules under `js/importer/` loaded only when the owner opens **📸 Import Cards**. A single self-contained Cloudflare Worker (`src/worker.js`) handles `POST /api/identify-card` using `assets: { runWorkerFirst: ["/api/*"] }` so public static traffic never invokes the Worker; a zero-dependency Node 24 builder (`scripts/build-cf-output.mjs`) writes Cloudflare Build Output v1 for `cf@1.2.0 deploy --prebuilt` across both GitHub Actions workflows.

**Tech Stack:** Vanilla ES Modules (browser + Node 24 `node:test`), Cloudflare Workers + Static Assets (`cf@1.2.0 --prebuilt`), Gemini Vision (`gemini-3.8-flash`), OpenCV.js WASM (lazy CDN + pure-JS homography fallback), GitHub REST & Git Data API (Blobs → Trees → Commits → Refs), Web Crypto SHA-256, File System Access API.

**Spec:** [docs/superpowers/specs/2026-12-23-card-auto-import-studio-design.md](file:///c:/KandyCode/web/kandy-and-hope-marvel-vault/docs/superpowers/specs/2026-12-23-card-auto-import-studio-design.md)

## Global Constraints

- Target release: `V1.24` across all 9 version spots (`index.html` × 7, `js/app.js` `APP_VERSION` + header comment, `DESIGN.md`).
- Zero-build SPA: no React/Vite bundler rewrite; `index.html` stays directly runnable; public visitors receive zero importer bytes and zero Worker invocations (`runWorkerFirst: ["/api/*"]`).
- Strict money-free separation: zero `£` GBP values or valuation badges anywhere inside `#import-studio-modal` or non-Values tabs (only optional post-commit `revalue-vault.yml` dispatch button).
- Top-level folder scanning only: never traverse subfolders in either `showDirectoryPicker()` (`entry.kind === 'file'`) or `<input webkitdirectory>` (`webkitRelativePath.split('/').length === 2`).
- Secrets hygiene: `GEMINI_API_KEY` lives exclusively in Cloudflare Worker secrets (`npx wrangler secret put GEMINI_API_KEY --name marvel-vault`); never log or commit `GEMINI_API_KEY` or GitHub PATs.
- Asset hygiene: `src/` and `scripts/` must be excluded from Cloudflare static assets via `.assetsignore`; `/js/import-manifest.json` must have `Cache-Control: no-store` in `_headers`.
- Backward compatibility: never modify `js/data.js`; existing 464 `.jpg` card photos keep loading `.jpg` with zero extra 404s; newly imported full cards save as WebP (`1000×1400` portrait / `1400×1000` landscape, `q=0.90`) + 400px WebP thumbnails (`q=0.80`).
- Atomic GitHub commits: chunk at ≤40 cards/commit using GitHub Git Data API (concurrency 4 blobs, backoff retries, `422` rebase retry reusing uploaded blob SHAs).
- Windows PowerShell 5.1 local environment: use `cf.cmd` and `;` with `$LASTEXITCODE` checks instead of `&&`/`||`.

## Review Focus

1. **Re-importing a previously deleted card:** `js/import-manifest.json` may still contain an old `sourceHashes` / `cropDHashes` entry for a card later deleted via `deletedIds`; Layer 1 (`SHA-256`) and Layer 2 (`dHash`) must dynamically ignore manifest entries whose `cardId` is in `deletedIds` or no longer owned in `CARDS` (pinned in Task 3).
2. **Rotated source photos (`90°` / `180°` / `270°`):** Transforming normalized `cardBox` / `serialBox` (`0–1000`) through `rotationDegrees` must map accurately across all four angles without clipping the card or placing the serial CLAHE boost on the wrong corner (pinned in Task 5).
3. **Concurrent remote push during chunked GitHub Tree commit (`HTTP 422` non-fast-forward):** `commitImportBatch()` must re-fetch `HEAD` and the 3 JSON overlays, re-merge, rebuild the tree reusing already-uploaded image blob SHAs without re-uploading images, and succeed cleanly (pinned in Task 6).
4. **Swapping a photo on a `data.js` slot previously filled with `.webp` (`photoExt: "webp"`):** `getCardFullImagePath(card)` must be shared by `attachSmartImage()`, `clearFailedImageCacheForCard()`, Photo Swap, Copy Filename, and `deleteCustomCard()` so single-card photo swaps never upload `.jpg` while continuing to serve a stale `.webp` (pinned in Task 6).
5. **Unauthenticated, read-only, oversized, or non-POST requests to `/api/identify-card`:** Worker must reject missing/invalid PAT (`401`), read-only PAT (`403`), >2 MB body (`413`), and non-POST methods (`405`) before calling Gemini, and must never reflect PAT or `GEMINI_API_KEY` in error responses (pinned in Task 1).

---

## File Structure

| File | Responsibility |
| :--- | :--- |
| `src/worker.js` *(new)* | Cloudflare Worker serving `POST /api/identify-card` (in-isolate 10-min TTL GitHub PAT push-permission cache, 2 MB limit, Gemini `gemini-3.8-flash` Vision prompt with §7.2 Field Guide + strict §7.3 schema) and falling through to `env.ASSETS.fetch(request)`. |
| `scripts/build-cf-output.mjs` *(new)* | Zero-dependency Node 24 Build Output v1 builder writing `.cloudflare/output/v1/{config.json,workers/default/{worker.config.json,bundle/worker.js,assets/}}` honoring `.assetsignore`. |
| `cloudflare.config.ts`, `.assetsignore`, `_headers`, `.github/workflows/deploy-cloudflare.yml`, `.github/workflows/revalue-vault.yml` *(modify)* | Wire `runWorkerFirst: ["/api/*"]`, exclude `src`, add `no-store` for `/js/import-manifest.json`, switch both workflows to `node scripts/build-cf-output.mjs` + `npx -y cf@1.2.0 deploy --prebuilt`. |
| `js/import-manifest.json` *(new)* | Bootstrap empty dedupe overlay (`{"version":1,"updatedAt":0,"sourceHashes":{},"cropDHashes":{}}`). |
| `js/importer/catalog-matcher.js` *(new)* | Deterministic `(setName, displayId)` checklist resolution, fuzzy character/artist lookup, print-run parallel narrowing, Hope Rainbow routing (`D1`/`D2`/`D6`), Kandy `(Numbered Only)` soft review gate (`D3`/`D5`/`D7`), and filename cross-check conflict detection. |
| `js/importer/dedupe.js` *(new)* | Top-level folder filter + 4-layer deduplication (Layer 0 prefix/extension/Ace artifacts, Layer 1 SHA-256, Layer 2 64-bit `dHash` Hamming ≤6, Layer 3 canonical Vault Tiers A–E, Layer 4 within-batch) with deleted-card bypass and manifest pruning. |
| `js/importer/xml-export.js` *(new)* | Standardized `<ExportFilename>` builder (`<Set>_<ID>_<Char>[_<Serial>].webp` + tie-breaker), strict XML-escaped UTF-8 manifest generator (`VaultCardImport` v1.0 for approved + compact `skip-*` audit rows), and browser/FSAPI save helpers. |
| `js/importer/vision-crop.js` *(new)* | Rotation coordinate transforms, already-cropped detector, lazy OpenCV.js CDN loader + pure-JS 3×3 homography & unsharp fallback, ±6% ROI inner edge snapping, warp (`1000×1400` / `1400×1000`), global Lab CLAHE + unsharp, feathered 10px local serial CLAHE boost, `dHash` computation, WebP encoding, and interactive 4-corner canvas + 3× Serial Loupe editor. |
| `js/importer/github-batch.js` *(new)* | Chunked (≤40 cards) GitHub Git Data API committer (concurrency-4 blob uploads, backoff retry, `422` rebase retry reusing blob SHAs, per-chunk overlay merging). |
| `js/importer/studio.js` *(new)* | Lazy-loaded Import Studio modal orchestrator: folder selection, concurrency-3 scan/identify/crop/dedupe pipeline with Pause/Cancel, 3-tab Review Queue, Split Editor keyboard workflow, atomic Commit, XML export, optional local FSAPI write-back, and optional post-commit `revalue-vault.yml` trigger. |
| `js/app.js`, `index.html`, `css/styles.css`, `DESIGN.md` *(modify)* | Shared `getCardFullImagePath(card)` `.webp`/`.jpg` support, `window.VAULT_IMPORT_BRIDGE`, `.gh-only` **📸 Import Cards** button + `#import-studio-modal` shell, WCAG AA Light/Dark + mobile CSS, and `V1.24` version markers. |
| `scripts/importer.test.mjs` *(new)* & `scripts/frontend-valuations.test.mjs` *(modify)* | Automated `node --test` suites covering Worker auth/schema, Build Output builder, catalog matcher, all 4 dedupe layers, XML/filename export, vision math/homography/rotations, GitHub Tree batch commit/422 retry, and `app.js` `.webp` path helper. |

---

### Task 1: Cloudflare Worker Gemini Proxy (`src/worker.js`) & Build Output Builder (`scripts/build-cf-output.mjs`)

**Files:**
- Create: `src/worker.js`
- Create: `scripts/build-cf-output.mjs`
- Create: `js/import-manifest.json`
- Modify: `cloudflare.config.ts`, `.assetsignore`, `_headers`, `.github/workflows/deploy-cloudflare.yml`, `.github/workflows/revalue-vault.yml`
- Test: `scripts/importer.test.mjs`

**Interfaces:**
- Produces `src/worker.js`:
  - `export default { async fetch(request, env, ctx) }` (also exports `createWorkerHandler({ fetchImpl, nowFn })` for deterministic Node unit testing without live network).
  - `POST /api/identify-card` accepts `{ imageBase64: string, mimeType: 'image/webp' | 'image/jpeg', sourceFilename?: string, folderHint?: string, forceSet?: string }` with `Authorization: Bearer <github_pat>`, returns HTTP `200` with JSON matching §7.3 schema (`setName`, `displayId`, `subsetName`, `character`, `artist`, `parallelGuess`, `serialText`, `printRun`, `orientation`, `rotationDegrees`, `caseType`, `cardBox`, `cardQuad`, `serialBox`, `confidence`, `notes`).
  - Rejects non-POST (`405`), missing/invalid PAT (`401`), non-push PAT (`403`), body > 2 MB (`413`), missing `GEMINI_API_KEY` (`503`).
- Produces `scripts/build-cf-output.mjs`:
  - `export function buildCloudflareOutput({ repoRoot = process.cwd() } = {})` → `{ outputRoot, assetCount, skippedCount, workerConfigPath }`.

- [ ] **Step 1: Write failing tests in `scripts/importer.test.mjs` for Worker auth/limits/schema and Build Output asset hygiene**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkerHandler } from '../src/worker.js';
import { buildCloudflareOutput } from './build-cf-output.mjs';

test('worker /api/identify-card enforces 405, 401, 403, 413, caches PAT push auth for 10m, and proxies Gemini JSON', async () => {
  let ghCalls = 0;
  let geminiCalls = 0;
  let now = 1_000_000;
  const handler = createWorkerHandler({
    nowFn: () => now,
    fetchImpl: async (url, opts) => {
      const u = String(url);
      if (u.startsWith('https://api.github.com/repos/')) {
        ghCalls++;
        const auth = opts?.headers?.Authorization || '';
        if (auth === 'Bearer pat_readonly') return new Response(JSON.stringify({ permissions: { push: false } }), { status: 200 });
        if (auth === 'Bearer pat_owner') return new Response(JSON.stringify({ permissions: { push: true } }), { status: 200 });
        return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        geminiCalls++;
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            setName: '2026 Topps Chrome Marvel', displayId: 101, subsetName: 'Fanfare',
            character: 'Wolverine', artist: null, parallelGuess: 'Fanfare — Gold Speckle Refractor',
            serialText: '40/50', printRun: 50, orientation: 'portrait', rotationDegrees: 0,
            caseType: 'penny-sleeve', cardBox: [100, 200, 900, 700], cardQuad: null,
            serialBox: [160, 240, 210, 340],
            confidence: { set: 0.99, subset: 0.98, character: 0.99, parallel: 0.94, serial: 0.97 },
            notes: 'Gold speckle border'
          }) }] } }]
        }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    }
  });
  const env = { GEMINI_API_KEY: 'secret-key', ALLOWED_REPO: 'devkss/kandy-and-hope-marvel-vault', ASSETS: { fetch: async () => new Response('asset-ok') } };
  const makeReq = (body, headers = {}, method = 'POST') => new Request('https://marvel.biddyboo.co.uk/api/identify-card', { method, headers: { 'Content-Type': 'application/json', ...headers }, body: method === 'POST' ? body : undefined });

  assert.equal((await handler.fetch(makeReq(null, {}, 'GET'), env)).status, 405);
  assert.equal((await handler.fetch(makeReq(JSON.stringify({ imageBase64: 'AA==' })), env)).status, 401);
  assert.equal((await handler.fetch(makeReq(JSON.stringify({ imageBase64: 'AA==' }), { Authorization: 'Bearer pat_readonly' }), env)).status, 403);
  assert.equal((await handler.fetch(makeReq('x'.repeat(2 * 1024 * 1024 + 50), { Authorization: 'Bearer pat_owner' }), env)).status, 413);
  assert.equal(geminiCalls, 0);

  const ok1 = await handler.fetch(makeReq(JSON.stringify({ imageBase64: 'AA==', mimeType: 'image/webp', folderHint: 'Chrome' }), { Authorization: 'Bearer pat_owner' }), env);
  assert.equal(ok1.status, 200);
  const parsed = await ok1.json();
  assert.equal(parsed.character, 'Wolverine');
  assert.equal(ghCalls, 1);

  // Second call within 10m hits in-isolate PAT cache (ghCalls stays 1)
  now += 60_000;
  const ok2 = await handler.fetch(makeReq(JSON.stringify({ imageBase64: 'AA==', mimeType: 'image/webp' }), { Authorization: 'Bearer pat_owner' }), env);
  assert.equal(ok2.status, 200);
  assert.equal(ghCalls, 1);

  // Non-API path falls through to ASSETS
  const assetRes = await handler.fetch(new Request('https://marvel.biddyboo.co.uk/index.html'), env);
  assert.equal(await assetRes.text(), 'asset-ok');
});

test('buildCloudflareOutput writes Build Output v1 with worker bundle and excludes src/ and scripts/ from assets', () => {
  const res = buildCloudflareOutput({ repoRoot: process.cwd() });
  const workerCfg = JSON.parse(fs.readFileSync(res.workerConfigPath, 'utf8'));
  assert.equal(workerCfg.name, 'marvel-vault');
  assert.deepEqual(workerCfg.assets.runWorkerFirst, ['/api/*']);
  assert.equal(workerCfg.manifest.mainModule, 'worker.js');
  assert.equal(workerCfg.env.GEMINI_API_KEY.type, 'secret');
  assert.equal(fs.existsSync(path.join(res.outputRoot, 'v1', 'workers', 'default', 'bundle', 'worker.js')), true);
  assert.equal(fs.existsSync(path.join(res.outputRoot, 'v1', 'workers', 'default', 'assets', 'src')), false);
  assert.equal(fs.existsSync(path.join(res.outputRoot, 'v1', 'workers', 'default', 'assets', 'scripts')), false);
  assert.equal(fs.existsSync(path.join(res.outputRoot, 'v1', 'workers', 'default', 'assets', 'index.html')), true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/importer.test.mjs`
Expected: FAIL (`Cannot find module '../src/worker.js'`).

- [ ] **Step 3: Implement `src/worker.js`, `scripts/build-cf-output.mjs`, `js/import-manifest.json`, and config/workflow updates**

- `src/worker.js`: implement `createWorkerHandler({ fetchImpl = globalThis.fetch, nowFn = Date.now } = {})` + default export.
  - Route `/api/identify-card`: enforce `POST` (`405`), Bearer token (`401`), raw body byte size ≤ `2 * 1024 * 1024` (`413`), `env.GEMINI_API_KEY` present (`503`), GitHub push permission check against `env.ALLOWED_REPO || 'devkss/kandy-and-hope-marvel-vault'` cached in an in-isolate `Map` keyed by SHA-256 hex of token (`10 * 60 * 1000` ms TTL, max 50 entries; evict oldest when full).
  - Embed the §7.2 Visual Field Guide (Chrome `TCM26`, Neon `TNM26`, Sapphire `TCS26` landmarks & display IDs) + strict §7.3 `responseSchema` in the Gemini `generateContent` request (`env.GEMINI_MODEL || 'gemini-3.8-flash'`, `temperature: 0.1`, `AbortSignal.timeout(45000)`, polite 1-retry on `429`/`503`). Never echo PAT or `GEMINI_API_KEY` in errors.
  - Any other path: `env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not Found', { status: 404 })`.
- `scripts/build-cf-output.mjs`: write `.cloudflare/output/v1/config.json`, `.cloudflare/output/v1/workers/default/worker.config.json`, copy `src/worker.js` → `bundle/worker.js`, and copy repo root files → `assets/` filtering out `.cloudflare`, `.git`, and all patterns in `.assetsignore`.
- Create `js/import-manifest.json`: `{"version":1,"updatedAt":0,"sourceHashes":{},"cropDHashes":{}}`.
- Update `.assetsignore` (add `src`), `_headers` (add `/js/import-manifest.json` `Cache-Control: no-store`), `cloudflare.config.ts` (update `compatibilityDate: "2026-12-25"` and `assets: { runWorkerFirst: ["/api/*"] }`), `.github/workflows/deploy-cloudflare.yml` (allow `!scripts/build-cf-output.mjs` in `paths-ignore`, run `node scripts/build-cf-output.mjs` then `npx -y cf@1.2.0 deploy --prebuilt`), and `.github/workflows/revalue-vault.yml` (run `node scripts/build-cf-output.mjs` then `npx -y cf@1.2.0 deploy --prebuilt`).

- [ ] **Step 4: Run tests and Cloudflare prebuilt dry-run**

Run: `node --check src/worker.js; node --check scripts/build-cf-output.mjs; node --test scripts/importer.test.mjs; cf.cmd deploy --prebuilt --dry-run`
Expected: All tests PASS; `cf deploy --prebuilt --dry-run` succeeds cleanly showing `worker.js` + static assets (without `src/` or `scripts/`).

- [ ] **Step 5: Commit**

```powershell
git add src/worker.js scripts/build-cf-output.mjs scripts/importer.test.mjs js/import-manifest.json cloudflare.config.ts .assetsignore _headers .github/workflows/deploy-cloudflare.yml .github/workflows/revalue-vault.yml
git commit -m "feat(import): add Cloudflare Worker Gemini proxy and Build Output v1 pipeline"
```

---

### Task 2: Deterministic Checklist & Routing Matcher (`js/importer/catalog-matcher.js`)

**Files:**
- Create: `js/importer/catalog-matcher.js`
- Test: `scripts/importer.test.mjs`

**Interfaces:**
- Consumes: `VAULT_CHECKLIST_REF` (`js/checklist-ref.json`), `VAULT_DISPLAYS`, `BASE_CARDS`, raw Gemini response object (§7.3).
- Produces:
  - `export function normalizeNameKey(str)` → `string`
  - `export function parseSerialText(serialText)` → `{ serial: string, numerator: number | null, printRun: number | null }`
  - `export function extractFilenameHints(filename)` → `{ serial: string | null, printRun: number | null, cardNumHint: string | null, subsetHint: string | null }`
  - `export function resolveCardMatch(aiResult, catalog, options = {})` → `{ setName, displayId, owner, folder, subset, cardNum, character, artist, parallel, serial, printRun, orientation, format, odds, tags, parallelCandidates, flags: string[], needsReview: boolean, defaultAction: 'add-custom' | 'skip-unnumbered-base', checklistMatch: boolean, filenameConflict: string | null }`

- [ ] **Step 1: Write failing tests in `scripts/importer.test.mjs` covering collisions, narrowing, Hope routing, numbered-only gate, and filename conflicts**

```js
import { resolveCardMatch } from '../js/importer/catalog-matcher.js';

test('resolveCardMatch disambiguates (setName, displayId), narrows parallels by printRun, routes Hope Rainbows, gates unnumbered Kandy base cards, and flags filename conflicts', () => {
  // Load real js/checklist-ref.json + window.VAULT_CARDS + window.VAULT_DISPLAYS
  // 1. #MM-1 Manga Madness (D204) vs Marquee Motion (D211) — keyed strictly by (setName, displayId)
  // 2. #TO-01 Topps Originals (D110) vs The One and Only (D121)
  // 3. Unique printRun (/89 in Neon -> Jubilee's Fireworks Foil; /399 in Chrome -> Spider-Web Refractor) resolves 100% deterministically
  // 4. Shared printRun (/75 in Chrome) narrows parallelCandidates strictly to /75 variants and flags needsReview if confidence.parallel < 0.85
  // 5. Hope routing: Chrome #138 Moon Girl -> display 1 (Hope); Chrome #110 Devil Dinosaur -> display 2 (Hope); Neon Moon Girl -> display 6 (Hope)
  // 6. Kandy (Numbered Only) soft review gate: unnumbered Base/Refractor targeting D3/D5/D7 sets needsReview: true, defaultAction: 'skip-unnumbered-base', flags includes 'unnumbered-kandy-base'
  // 7. Artist Autograph (D125 Whilce Portacio) resolves #AA-WP + character 'Daredevil & Bullseye'
  // 8. Unidentified character -> character: 'NotKnown', needsReview: true
  // 9. Filename hint 'Fanfare Wolverine 40_50.JPG' vs visual serial '48/50' -> sets filenameConflict non-null & needsReview: true without blindly overwriting visual read
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/importer.test.mjs`
Expected: FAIL (`Cannot find module '../js/importer/catalog-matcher.js'`).

- [ ] **Step 3: Implement `js/importer/catalog-matcher.js`**

- Build lookup indexes strictly keyed by `(setName, displayId)` so prefix collisions (`#MM-1`, `#TO-01`, `#1–#200`) never cross-contaminate.
- Fuzzy-normalize character/artist strings (handles `Doc Octopus` → `Doctor Octopus`, `SPDR` → `SP//dr`, `US Agent` → `U.S. Agent`, punctuation/spacing).
- Narrow official parallel options using `checklistRef.baseParallels[setName]` / `checklistRef.insertParallels[String(displayId)]` filtered by `printRun` when present.
- Route Moon Girl (`#138`/`#177`) & Devil Dinosaur (`#110`) to Hope (`D1`/`D2`/`D6`); route unnumbered non-Hope base/base-parallel cards targeting `D3`/`D5`/`D7` to `needsReview: true` with `defaultAction: 'skip-unnumbered-base'`.
- Auto-populate `format`, `odds`, `tags`, and `orientation` (`landscape` for `D206` 1-UP / `D214` Booklets or when AI returns `landscape`).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test scripts/importer.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add js/importer/catalog-matcher.js scripts/importer.test.mjs
git commit -m "feat(import): add deterministic checklist matcher, print-run narrowing & Hope routing"
```

---

### Task 3: 4-Layer Cross-Directory Deduplication Engine (`js/importer/dedupe.js`)

**Files:**
- Create: `js/importer/dedupe.js`
- Test: `scripts/importer.test.mjs`

**Interfaces:**
- Consumes: `js/import-manifest.json`, live vault cards (`CARDS` + `statusOverrides` + `deletedIds`), resolved card objects from Task 2, 64-bit hex `dHash` from Task 5.
- Produces:
  - `export function isTopLevelFileEntry(fileOrPath)` → `boolean` (enforces flat top-level scan: rejects nested `webkitRelativePath.split('/').length !== 2` and skips subdirectories).
  - `export function checkLayer0Skip(filename)` → `{ skip: boolean, action?: 'skip-prefix' | 'skip-back-artifact', reason?: string }`
  - `export async function computeSha256Hex(arrayBuffer)` → `Promise<string>`
  - `export function hammingDistanceHex64(a, b)` → `number`
  - `export function buildVaultDedupeIndex({ cards, statusOverrides, deletedIds, manifest })` → `VaultDedupeIndex` (filters out manifest hashes whose `cardId` is in `deletedIds` or not currently owned!)
  - `export function checkLayer1Sha256(sha256, index, batchShaSet)` → `{ matched: boolean, duplicateStatus, action, matchedCardId, matchedCard, reason }`
  - `export function checkLayer2DHash(dHash, index, batchDHashes, maxHamming = 6)` → `{ matched: boolean, distance, duplicateStatus, matchedCardId, matchedCard, reason }`
  - `export function checkLayer3And4Canonical(resolvedCard, index, batchRecords)` → `{ tier: 'none' | 'A' | 'B' | 'C' | 'D' | 'E' | 'within-batch', duplicateStatus, defaultAction, needsReview, matchedCard, infoPill, reason }`
  - `export function pruneImportManifest(manifest, ownedCardIds, deletedIds)` → `ImportManifest`

- [ ] **Step 1: Write failing tests in `scripts/importer.test.mjs` covering all 4 layers, flat-folder filtering, Tiers A–E, and deleted-card re-import bypass**

```js
import {
  isTopLevelFileEntry, checkLayer0Skip, computeSha256Hex, hammingDistanceHex64,
  buildVaultDedupeIndex, checkLayer1Sha256, checkLayer2DHash, checkLayer3And4Canonical, pruneImportManifest
} from '../js/importer/dedupe.js';

test('dedupe enforces flat top-level scan, Layer 0-4 rules, Tiers A-E, and ignores deletedIds in import-manifest', async () => {
  // Flat folder filter: 'Chrome/card.jpg' -> true; 'Chrome/Ace/1353881_front.webp' -> false
  // Layer 0: 'TCM26_13_BlackCat_72_75.webp' -> skip-prefix; 'TNM26-foo.jpg' -> skip-prefix; '135_back.webp' & 'card_background.png' -> skip-back-artifact; 'notes.xml' -> non-image skip
  // Layer 1 SHA-256: matches active owned card -> skip-sha256; entry pointing to deletedIds card -> NOT skipped (allows re-import!)
  // Layer 2 dHash: Hamming <= 6 flags perceptual-dhash; Hamming 7 does not; deleted cardId ignored
  // Layer 3 Tiers:
  //   Tier A (owned numbered exact/alias parallel + same serial across any display in set) -> skip-duplicate
  //   Tier B (owned numbered same serial, different parallel) -> needsReview + skip default
  //   Tier C (owned unnumbered same display/cardNum/parallel) -> needsReview + skip default
  //   Tier D (missing: true slot match) -> fill-slot + Ready
  //   Tier E (owned same parallel, different serial e.g. 088/275 vs 271/275) -> add-custom + infoPill
  // Layer 4 within-batch duplicate caught cleanly
  // pruneImportManifest removes deleted/unowned entries from sourceHashes and cropDHashes
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/importer.test.mjs`
Expected: FAIL (`Cannot find module '../js/importer/dedupe.js'`).

- [ ] **Step 3: Implement `js/importer/dedupe.js`**

Normalize serials (`072/75` → `72/75`), card numbers (`#FF-01` → `ff-1` / exact normalized key), and parallel aliases (`Pink` ≈ `Pink Foil`). Use `globalThis.crypto.subtle.digest('SHA-256', buf)` (native in both Node 24 and browsers). Ensure `buildVaultDedupeIndex` computes the active owned card ID set (`!isMissing && !deletedIds.has(id)`) and ignores any stale `manifest.sourceHashes` / `manifest.cropDHashes` pointing to deleted or missing cards.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test scripts/importer.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add js/importer/dedupe.js scripts/importer.test.mjs
git commit -m "feat(import): add 4-layer cross-directory deduplication and manifest pruning"
```

---

### Task 4: Standardized Filename Builder & XML Manifest Exporter (`js/importer/xml-export.js`)

**Files:**
- Create: `js/importer/xml-export.js`
- Test: `scripts/importer.test.mjs`

**Interfaces:**
- Consumes: Finalized import records (approved/committed cards + compact `skip-*` audit rows).
- Produces:
  - `export function sanitizeCharacterForFilename(character)` → `string`
  - `export function buildStandardExportFilename(record, usedFilenamesSet)` → `string`
  - `export function escapeXml(value)` → `string`
  - `export function buildImportXmlManifest(records, { sourceFolder, generatedAt } = {})` → `string` (UTF-8 XML matching §10.2 schema)
  - `export function downloadXmlManifest(xmlString, filename)` → `void` (browser download)
  - `export async function writeApprovedOutputsToFolder(dirHandle, approvedRecords, xmlString, xmlFilename)` → `{ writtenFiles: number, xmlWritten: boolean }`

- [ ] **Step 1: Write failing tests in `scripts/importer.test.mjs` for filename sanitization, tie-breaking, XML schema, and escaping**

```js
import { sanitizeCharacterForFilename, buildStandardExportFilename, buildImportXmlManifest } from '../js/importer/xml-export.js';

test('xml-export sanitizes filenames, handles collisions, and serializes committed + compact skip-* XML safely', () => {
  assert.equal(sanitizeCharacterForFilename('Black Cat'), 'BlackCat');
  assert.equal(sanitizeCharacterForFilename('Ghost-Spider'), 'Ghost-Spider');
  assert.equal(sanitizeCharacterForFilename('Thor & Nova'), 'Thor-Nova');
  assert.equal(sanitizeCharacterForFilename('SP//dr'), 'SPdr');
  assert.equal(sanitizeCharacterForFilename('U.S. Agent'), 'USAgent');
  assert.equal(sanitizeCharacterForFilename("Hallows' Eve"), 'HallowsEve');
  assert.equal(sanitizeCharacterForFilename(''), 'NotKnown');

  const used = new Set();
  assert.equal(buildStandardExportFilename({ setName: '2026 Topps Chrome Marvel', cardNum: '#FF-50', character: 'Wolverine', serial: '40/50', parallel: 'Fanfare — Gold Speckle' }, used), 'TCM26_FF-50_Wolverine_40_50.webp');
  assert.equal(buildStandardExportFilename({ setName: '2026 Topps Neon Marvel', cardNum: '#1UP-9', character: 'Thor & Nova', serial: 'Unnumbered', parallel: '1-UP' }, used), 'TNM26_1UP-9_Thor-Nova.webp');
  // Collision tie-breaker for two unnumbered variants of same character
  const f1 = buildStandardExportFilename({ setName: '2026 Topps Neon Marvel', cardNum: '#19', character: 'Daredevil', serial: 'Unnumbered', parallel: 'Base Card' }, used);
  const f2 = buildStandardExportFilename({ setName: '2026 Topps Neon Marvel', cardNum: '#19', character: 'Daredevil', serial: 'Unnumbered', parallel: 'Chrome Neon Etch' }, used);
  assert.notEqual(f1, f2);
  assert.match(f2, /^TNM26_19_Daredevil_chrome-neon-etch\.webp$/i);

  // XML escaping for & < > " ' and exact compact skip-sha256 row fields
  const xml = buildImportXmlManifest([approvedRecord, skippedRecord], { sourceFolder: 'Chrome', generatedAt: '2026-12-25T10:00:00Z' });
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<VaultCardImport version="1\.0".*totalProcessed="2" committed="1" skipped="1">/);
  assert.match(xml, /Daredevil &amp; Bullseye/);
  assert.match(xml, /<Action>skip-sha256<\/Action>/);
  assert.match(xml, /<MatchedVaultId>d3-r5c5<\/MatchedVaultId>/);
  assert.match(xml, /<ExportFilename><\/ExportFilename>/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/importer.test.mjs`
Expected: FAIL (`Cannot find module '../js/importer/xml-export.js'`).

- [ ] **Step 3: Implement `js/importer/xml-export.js`**

Follow §10.2 exact sanitizer rules, allowed `<Action>` and `<DuplicateStatus>` enums, strict XML escaping (`&`, `<`, `>`, `"`, `'`), and File System Access API write-back strictly for approved/committed records (`add-custom`, `fill-slot`, `replace-photo`) plus the XML manifest.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test scripts/importer.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add js/importer/xml-export.js scripts/importer.test.mjs
git commit -m "feat(import): add standardized filename builder and UTF-8 XML manifest exporter"
```

---

### Task 5: Vision Crop, 4-Point Homography Deskew, Serial Enhancement & 4-Corner Editor (`js/importer/vision-crop.js`)

**Files:**
- Create: `js/importer/vision-crop.js`
- Test: `scripts/importer.test.mjs`

**Interfaces:**
- Consumes: Image `File`/`Blob`, Gemini `cardBox`/`cardQuad`/`serialBox`/`rotationDegrees`/`caseType`/`orientation`.
- Produces:
  - Pure math & pixel exports (Node-testable):
    - `export function transformNormalizedBox(box, rotationDegrees)` → `[ymin, xmin, ymax, xmax] | null`
    - `export function transformNormalizedQuad(quad, rotationDegrees)` → `[[y,x], [y,x], [y,x], [y,x]] | null`
    - `export function expandNormalizedBox(box, padFraction = 0.18)` → `[ymin, xmin, ymax, xmax] | null`
    - `export function detectAlreadyCropped(width, height, cardBox, orientation)` → `boolean`
    - `export function validateQuadGeometry(quadPx, orientation)` → `{ valid: boolean, aspectRatio: number, maxAngleDeviation: number }`
    - `export function computeHomographyMatrix(srcPts, dstPts)` → `Float64Array` (3×3)
    - `export function warpRgbaPureJs(srcRgba, srcW, srcH, srcQuadPx, dstW, dstH)` → `Uint8ClampedArray`
    - `export function computeDHashFromRgba(rgba, width, height)` → `string` (16-char 64-bit hex)
  - Browser pipeline & editor exports:
    - `export async function ensureOpenCvLoaded(onStatus)` → `{ ready: boolean, engine: 'opencv' | 'pure-js' }`
    - `export async function preparePreviewForIdentify(file, maxDim = 1280)` → `{ bitmap, width, height, previewBase64, mimeType }`
    - `export async function processCardImage({ sourceCanvas, aiResult, options })` → `{ fullCanvas, thumbCanvas, fullBlob, thumbBlob, fullExt, dHash, quadPx, serialRectPx, cropConfidence, engineUsed, serialLoupeBeforeUrl, serialLoupeAfterUrl }`
    - `export function mountCropEditorCanvas({ canvas, sourceCanvas, initialQuadPx, serialBoxNorm, onQuadChange })` → `{ setQuad, reset, destroy }`

- [ ] **Step 1: Write failing tests in `scripts/importer.test.mjs` for 0/90/180/270 box rotation, quad validation, pure-JS homography warp, already-cropped check, and dHash stability**

```js
import {
  transformNormalizedBox, expandNormalizedBox, detectAlreadyCropped,
  validateQuadGeometry, computeHomographyMatrix, warpRgbaPureJs, computeDHashFromRgba
} from '../js/importer/vision-crop.js';

test('vision-crop transforms boxes across 0/90/180/270 rotations, validates quads, warps RGBA cleanly, and computes stable 64-bit dHash', () => {
  const box = [100, 200, 300, 400]; // ymin=100, xmin=200, ymax=300, xmax=400
  assert.deepEqual(transformNormalizedBox(box, 0), [100, 200, 300, 400]);
  assert.deepEqual(transformNormalizedBox(box, 90), [200, 700, 400, 900]);
  assert.deepEqual(transformNormalizedBox(box, 180), [700, 600, 900, 800]);
  assert.deepEqual(transformNormalizedBox(box, 270), [600, 100, 800, 300]);

  // Already-cropped scan detection
  assert.equal(detectAlreadyCropped(1000, 1400, [10, 12, 990, 988], 'portrait'), true);
  assert.equal(detectAlreadyCropped(1400, 1000, [8, 10, 992, 990], 'landscape'), true);
  assert.equal(detectAlreadyCropped(3000, 4000, [120, 220, 900, 780], 'portrait'), false);

  // Quad geometry sanity check (valid portrait 2.5:3.5 vs skewed/invalid aspect)
  assert.equal(validateQuadGeometry([[0,0],[250,0],[250,350],[0,350]], 'portrait').valid, true);
  assert.equal(validateQuadGeometry([[0,0],[350,0],[350,250],[0,250]], 'landscape').valid, true);
  assert.equal(validateQuadGeometry([[0,0],[100,0],[100,350],[0,350]], 'portrait').valid, false);

  // Pure-JS 4-point homography warp extracts a centered white card on magenta mat with zero mat pixels
  // Create 100x140 synthetic RGBA: magenta [200,40,180,255] outer mat, white [245,245,245,255] inner card [20..80, 20..120]
  // Warp inner quad to 50x70 -> verify center & near-border pixels are white (>230) and dHash returns 16-char hex
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/importer.test.mjs`
Expected: FAIL (`Cannot find module '../js/importer/vision-crop.js'`).

- [ ] **Step 3: Implement `js/importer/vision-crop.js`**

- Pure-JS math & fallback engine: exact 8×8 Gaussian-elimination 3×3 homography solver (`computeHomographyMatrix`), bilinear `warpRgbaPureJs`, pure-JS gentle unsharp + highlight roll-off + feathered 10px cosine-alpha local contrast boost for `serialBox` (expanded by 18% pad).
- OpenCV.js engine (lazy-loaded on first open from pinned jsDelivr `https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.9.0-release.2/dist/opencv.js`, falling back seamlessly to `pure-js` on network/load timeout):
  - Rotates source canvas upright by `rotationDegrees` first and transforms `cardBox`/`cardQuad`/`serialBox`.
  - Runs ±6% inner ROI edge-snapping using Lab chroma border separation + innermost continuous printed-card edge line intersection (rejecting outer bright specular penny-sleeve lips & thick One-Touch frames), inset 0.4% (≈4 px) on valid quad (`cropConfidence` 0.85–0.99), falling back to Gemini `cardQuad`/`cardBox` with `cropConfidence = 0.65` on low-contrast borders.
  - Applies global Lab CLAHE (`clipLimit: 1.4`, `8×8`, 25% blend) + unsharp (`sigma: 1.1`, `0.45`, threshold `3`), plus localized Lab CLAHE (`clipLimit: 3.2`, `4×4`) + unsharp (`0.9`) feathered with a 10px Gaussian/cosine alpha mask over `serialBox` when low contrast is detected.
  - Encodes full WebP (`1000×1400` / `1400×1000`, `q=0.90`, `.jpg` fallback if browser lacks WebP encode) + 400px WebP thumbnail (`q=0.80`), computes 64-bit `dHash`, and generates 3× before/after Serial Loupe data URLs.
  - `mountCropEditorCanvas`: renders draggable 4-corner handles with a live magnified cursor loupe while dragging.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test scripts/importer.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add js/importer/vision-crop.js scripts/importer.test.mjs
git commit -m "feat(import): add hybrid OpenCV/pure-JS crop, deskew, serial enhancement & corner editor"
```

---

### Task 6: Atomic GitHub Tree Batch Committer (`js/importer/github-batch.js`) & `js/app.js` `.webp` Path Helper + Bridge

**Files:**
- Create: `js/importer/github-batch.js`
- Modify: `js/app.js`
- Test: `scripts/importer.test.mjs`, `scripts/frontend-valuations.test.mjs`

**Interfaces:**
- Produces `js/importer/github-batch.js`:
  - `export async function commitImportBatch({ ghConfig, approvedRecords, manifestContext, fetchImpl = globalThis.fetch, chunkSize = 40, blobConcurrency = 4, onProgress })` → `{ commits: Array<{ sha, cardCount }>, updatedCustomStore, updatedStatusOverrides, updatedManifest, uploadedImagePaths }`
- Produces in `js/app.js`:
  - `getCardFullImagePath(card)` — single source of truth returning `.webp` if `state.statusOverrides[card.id]?.photoExt === 'webp'` or `card.recommendedPath?.endsWith('.webp')`, else `.jpg`; used across `attachSmartImage()`, `clearFailedImageCacheForCard()`, Photo Swap, Copy Filename, and `deleteCustomCard()`.
  - `window.VAULT_IMPORT_BRIDGE` — exposes `{ getCatalogSnapshot, loadImportManifest, loadChecklistRef, hasGitHubEditPermissions, getGitHubConfig, applyCommittedBatch, dispatchUnpricedRevaluation, openModalDialog, closeModalDialog, showToast, burstConfetti, buildCardObjectDraft, validateCardDraft }`.

- [ ] **Step 1: Write failing tests in `scripts/importer.test.mjs` (GitHub Tree chunking + `422` rebase retry reusing blob SHAs) and `scripts/frontend-valuations.test.mjs` (`getCardFullImagePath` across `.jpg`, custom `.webp`, and `photoExt: "webp"` slot + Photo Swap)**

```js
// In scripts/importer.test.mjs:
test('commitImportBatch chunks at <=40 cards, uploads blobs concurrently, and retries HTTP 422 non-fast-forward without re-uploading image blobs', async () => {
  // Mock 45 approved cards -> asserts 2 commits (40 + 5)
  // First PATCH /git/refs/heads/main returns 422 -> re-reads remote HEAD & 3 JSON overlays, re-merges, creates new tree reusing existing 80 image blob SHAs (imageBlobUploads does NOT double!), retries PATCH -> 200 OK
  // Verifies custom-cards.json, collection-status.json (with photoExt:'webp' for filled slots), and import-manifest.json are updated per chunk
});

// In scripts/frontend-valuations.test.mjs:
test('getCardFullImagePath serves legacy .jpg, newly imported custom .webp, and filled data.js slot photoExt:"webp" consistently', () => {
  // Legacy card -> assets/cards/.../*.jpg
  // Custom imported card (recommendedPath ends in .webp) -> assets/cards/.../*.webp
  // Filled data.js slot with statusOverrides[id].photoExt === 'webp' -> assets/cards/.../*.webp
  // clearFailedImageCacheForCard clears matching .webp URL
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test scripts/importer.test.mjs scripts/frontend-valuations.test.mjs`
Expected: FAIL (`Cannot find module '../js/importer/github-batch.js'` and `getCardFullImagePath` not defined).

- [ ] **Step 3: Implement `js/importer/github-batch.js` and update `js/app.js`**

- `js/importer/github-batch.js`:
  - Fetch remote `js/custom-cards.json`, `js/collection-status.json`, and `js/import-manifest.json` (`cache: 'no-store'`) via GitHub Contents API (tolerating `404` on initial `import-manifest.json`).
  - Split `approvedRecords` into chunks of `chunkSize` (default `40`).
  - Upload full `.webp` + 400px `.webp` thumb blobs via `POST /git/blobs` (base64, concurrency 4, exponential backoff on `403`/`429`/`5xx`), caching `path -> blobSha`.
  - Apply chunk mutations to the 3 JSON overlays (pruning `import-manifest.json` via `pruneImportManifest`), upload the 3 JSON blobs, create tree over `base_tree`, create commit (`feat(import): batch import N cards (...)`), and `PATCH /git/refs/heads/{branch}`.
  - On `422` (non-fast-forward), up to 3 times: re-read `HEAD` commit/tree + remote 3 JSON overlays, re-apply chunk mutations, upload ONLY the 3 re-merged JSON blobs (reusing cached image blob SHAs!), create new tree/commit, and retry `PATCH`.
- `js/app.js`:
  - Add `getCardFullImagePath(card)` and wire it into `attachSmartImage()`, `clearFailedImageCacheForCard()`, `openCardModal()` Copy Filename display, Photo Swap upload/download, and `deleteCustomCard()` (also clearing stale `photoExt` if single-card Photo Swap writes a `.jpg`).
  - Expose `window.VAULT_IMPORT_BRIDGE` and attach the lazy click handler on `#open-import-studio-btn` (`const mod = await import(\`./js/importer/studio.js?v=\${ver}\`); mod.openImportStudio();`).

- [ ] **Step 4: Run all tests to verify pass**

Run: `node --check js/app.js; node --check js/importer/github-batch.js; node --test scripts/importer.test.mjs scripts/frontend-valuations.test.mjs scripts/revalue-vault.test.mjs`
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```powershell
git add js/importer/github-batch.js js/app.js scripts/importer.test.mjs scripts/frontend-valuations.test.mjs
git commit -m "feat(import): add atomic GitHub Git Tree batch committer and shared .webp image path bridge"
```

---

### Task 7: Import Studio Review Queue UI (`js/importer/studio.js`, `index.html`, `css/styles.css`), `V1.24` Bump & Live Verification

**Files:**
- Create: `js/importer/studio.js`
- Modify: `index.html`, `css/styles.css`, `js/app.js` (`APP_VERSION` → `V1.24`), `DESIGN.md`
- Test: `scripts/importer.test.mjs`, `scripts/frontend-valuations.test.mjs`, `scripts/revalue-vault.test.mjs`, `cf.cmd deploy --prebuilt --dry-run`

**Interfaces:**
- Consumes: `window.VAULT_IMPORT_BRIDGE`, `/api/identify-card`, `catalog-matcher.js`, `dedupe.js`, `vision-crop.js`, `github-batch.js`, `xml-export.js`.
- Produces: `export async function openImportStudio()` rendered inside `#import-studio-modal`.

- [ ] **Step 1: Add UI structure & isolation smoke assertions to `scripts/frontend-valuations.test.mjs`**

Verify `#open-import-studio-btn` has `.gh-only`, `#import-studio-modal` exists in `index.html`, and contains zero `£` GBP currency strings or valuation badges.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/frontend-valuations.test.mjs`
Expected: FAIL (`#open-import-studio-btn` / `#import-studio-modal` missing).

- [ ] **Step 3: Implement `index.html`, `css/styles.css`, `js/importer/studio.js`, and bump all 9 `V1.24` markers + `DESIGN.md`**

- `index.html`:
  - Add `<button type="button" id="open-import-studio-btn" class="btn btn-soft gh-only">📸 Import Cards</button>` right next to `#open-add-card-btn` in `.top-actions`.
  - Add Modal 8 shell (`#import-studio-modal`, `role="dialog"`, `aria-modal="true"`) with Step 1 Folder/Set/Progress/Pause bar, optional local FSAPI save checkbox (unchecked by default), 3-tab Review Queue (`⚠️ Needs Review`, `✅ Ready to Import`, `⏭️ Skipped / Already in Vault`), Split Editor (left: interactive 4-corner crop canvas, live warped preview, Rotate 90°, Reset Auto-Crop, Use Full Image toggle, Enhance & Boost Serial checkboxes, 3× Before/After Serial Loupe; right: Existing Vault Match card comparison, Action dropdown, Set/Display/Card#/Character/Artist/Parallel-narrowed/Serial/Orientation controls + live checklist banner, Skip `(S)` / Approve & Next `(Enter)` + `←`/`→`), Contact Sheet, Skipped list with 1-click **Replace Photo**, and Step 3 footer (**☁️ Commit N Approved Cards to Vault**, **📄 Export XML Manifest**, optional post-commit **⚡ Price N Newly Imported Cards** button — zero £ GBP inline!).
  - Bump all 7 `V1.23`/`v=1.23.1` markers in `index.html` to `V1.24` / `?v=1.24`.
- `css/styles.css`:
  - Add responsive WCAG AA Light & Dark Vault styling for `#import-studio-modal` (`.import-studio-box`, `.import-split`, `.import-crop-stage`, `.import-serial-loupe`, `.import-contact-grid`, `.import-dup-compare`, mobile `<= 768px` stacked layout, balanced braces, zero `font-weight: 900`).
- `js/importer/studio.js`:
  - Wire flat top-level folder selection (`showDirectoryPicker` + flat `<input webkitdirectory>` fallback + drag-and-drop), OpenCV loading indicator, concurrency-3 identification + crop/enhance + 4-layer dedupe pipeline with Pause/Cancel preserving partial results, live Review Queue + keyboard shortcuts (`Enter`, `S`, `ArrowLeft`, `ArrowRight`, ignoring inputs), atomic commit via `commitImportBatch()`, instant UI refresh via `VAULT_IMPORT_BRIDGE.applyCommittedBatch()`, XML download & optional local FSAPI folder write-back.
- Update `js/app.js` (`APP_VERSION = 'V1.24'` + header comment) and `DESIGN.md` (`V1.24`, Modal 8, `src/worker.js`, `js/importer/*`, `js/import-manifest.json`).

- [ ] **Step 4: Run complete test suite, static checks & Cloudflare prebuilt dry-run**

Run:
```powershell
node --check src/worker.js; node --check scripts/build-cf-output.mjs; node --check js/app.js; node --check js/importer/catalog-matcher.js; node --check js/importer/dedupe.js; node --check js/importer/xml-export.js; node --check js/importer/vision-crop.js; node --check js/importer/github-batch.js; node --check js/importer/studio.js
node --test scripts/importer.test.mjs scripts/frontend-valuations.test.mjs scripts/revalue-vault.test.mjs
node scripts/build-cf-output.mjs
cf.cmd deploy --prebuilt --dry-run
```
Expected: All syntax checks PASS, 100% unit tests PASS, CSS braces balanced, `cf deploy --prebuilt --dry-run` succeeds cleanly with `src/` and `scripts/` excluded from static assets.

- [ ] **Step 5: Commit, provision Cloudflare secret (owner-assisted if needed), deploy & verify live**

```powershell
git add index.html css/styles.css js/app.js js/importer/studio.js DESIGN.md scripts/frontend-valuations.test.mjs
git commit -m "feat(V1.24): add Batch Card Auto-Import Studio UI, Review Queue & V1.24 release bump"
```
- Push to `origin/main`, watch `Deploy to Cloudflare` workflow finish cleanly.
- Provision `GEMINI_API_KEY` secret once on `marvel-vault` (`npx wrangler secret put GEMINI_API_KEY --name marvel-vault`) if not already present.
- Live browser verification on `https://marvel.biddyboo.co.uk`: confirm `V1.24`, `0` console errors, `0` HTTP 4xx/5xx, **📸 Import Cards** hidden for public visitors (`.gh-only`), zero importer scripts fetched on initial public load, `POST /api/identify-card` returns `401` unauthenticated, and static assets serve normally with zero regressions.
