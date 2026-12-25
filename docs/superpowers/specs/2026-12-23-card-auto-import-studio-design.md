# Batch Card Auto-Import, Crop, Enhance & Identification Studio — Design Specification

**Date:** 2026-12-23  
**Target Version:** `V1.24`  
**Repository:** `devkss/kandy-and-hope-marvel-vault` (`https://marvel.biddyboo.co.uk`)  
**Status:** Ready for owner approval (builder-reviewed & reconciled)

---

## 1. Intent & Why

Kandy & Hope's Marvel Card Vault (`V1.23`) tracks **2026 Topps Chrome Marvel Comics**, **2026 Topps Neon Marvel**, and **2026 Topps Chrome Marvel Sapphire** across **59 display sections** (1,142 master catalog slots plus custom cards). Currently, adding newly photographed trading cards requires manually cropping each image in external software, checking card checklists to find `#ID`s and parallel names, opening **➕ Add Card** one card at a time, and committing each card individually.

Meanwhile, the owner has large folders of raw card photos on Windows (e.g., `G:\My Drive\Media & Archive\Pictures\Topps\My Cards\Chrome` and `\Neon`, plus other folders across drives):
* Almost all photos are **front-of-card only** (no backs, where Topps normally prints the `#ID`).
* Most are overhead camera shots on a textured background (e.g., purple/magenta mat) inside **penny sleeves**, with some cards inside **hard top loaders** or **magnetic One-Touch cases**, some **already-cropped** scans, and some **landscape** inserts (such as Neon `1-UP`).
* Stamped serial numbers (like `08/10` on Neon Black Foil Daredevil or `72/75` on Chrome Purple X-Fractor Black Cat) are often dark/low-contrast foil and hard to read at web size.
* Many cards in those folders are **already in the vault** (sometimes saved under different filenames or copied into different directories), so blind importing would create duplicates.

The owner wants an **owner-only Batch Auto-Import Studio** built directly into `kandy-and-hope-marvel-vault` so they can click a load button, select a local folder, and have the site:
1. **Skip already-processed and already-owned cards** (even when loaded from a different directory or filename).
2. **Automatically crop, perspective-straighten, and enhance each card** — stripping out backgrounds, penny sleeves, top loaders, and magnetic cases so only the clean, square-cornered card remains, with crisp detail and clearly readable serial stamps (`99/99`).
3. **Automatically identify the card** (Set, Section/Display, Official `#ID`, Character, Artist, Parallel/Variation, Serial #, Orientation) using Gemini Vision grounded in the vault's official 2026 checklists (`js/checklist-ref.json` & `js/data.js`).
4. **Surface a fast review queue for flagged items** (low-confidence IDs/serials, tricky crops, or potential duplicates) with interactive 4-corner crop adjustment and checklist-validated overrides.
5. **Commit approved cards directly into the right Vault sections** in an atomic GitHub batch commit (generating web-optimised card images & grid thumbnails) and **export an XML manifest** containing complete card metadata.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
* **Owner-only in-app studio (`.gh-only`):** Add a **`📸 Import Cards`** button next to `➕ Add Card` in `.top-actions` (visible only when GitHub write permissions are active). Keep the existing `📁 Load Folder` button intact for quick local filename-matched previewing *(architect call)*.
* **Zero impact on public visitors:** Lazy-load all importer code (`js/importer/*.js`) and OpenCV.js WASM strictly on demand when the owner opens **📸 Import Cards**; static pages and card assets bypass the Cloudflare Worker completely (`runWorkerFirst: ["/api/*"]`).
* **Best-in-class auto-cropping & deskewing:** Isolate the **inner printed trading card** inside raw photos, penny sleeves, hard top loaders, and magnetic One-Touch cases; correct perspective tilt to a true `2.5 : 3.5` portrait rectangle (or `3.5 : 2.5` landscape for horizontal inserts like `1-UP`); auto-detect already-cropped scans so they are not over-cropped.
* **Clean enhancement + serial-stamp legibility:** Gently sharpen and balance lighting/glare without washing out foil/chrome artwork, and apply targeted, feathered local contrast enhancement to detected serial-number regions (`99/99`) so faint stamps (e.g., black foil `08/10` on dark art) become cleanly readable.
* **High-accuracy front-only identification:** Combine Gemini Vision (`gemini-3.8-flash` via Cloudflare Worker proxy) with visual set/subset landmarks, `VAULT_CHECKLIST_REF` print-run narrowing, and `VAULT_DISPLAYS` routing rules to identify **2026 Topps Chrome Marvel Comics (`TCM26`)**, **2026 Topps Neon Marvel (`TNM26`)**, and **2026 Topps Chrome Marvel Sapphire (`TCS26`)**, including Base, Parallels, Chrome Neon Etch, Fanfare, The Beyond, Varied Visage, Artist Autographs, Manga Madness, Glow Up, 1-UP, and all other vault sections.
* **Cross-directory duplicate protection:** Prevent cards already in the vault from being re-added from another folder via a 4-layer check: filename prefix skip (`TCM26*`/`TNM26*`), SHA-256 source-file hash, post-crop perceptual hash (`dHash`), and canonical vault identity matching against all owned cards (`BASE_CARDS` + `custom-cards.json` + `collection-status.json`) and within the active batch.
* **Smart slot filling vs custom card creation:** When an imported card matches an existing `missing: true` checklist slot in `js/data.js` (e.g., an empty Fanfare, Manga Madness, or Hope Rainbow slot), mark that slot collected in `js/collection-status.json` and attach the photo to its existing `baseFilename` rather than creating a duplicate custom card. Route Moon Girl (`#138`/`#177`) and Devil Dinosaur (`#110`) to Hope's displays (`D1`, `D2`, `D6`) by default with 1-click override.
* **Fast review queue:** Auto-process the folder concurrently, route clean high-confidence cards straight to **Ready**, and present flagged cards in a keyboard-driven review queue with draggable 4-corner crop handles, before/after enhancement toggle, 3× serial zoom loupe, side-by-side existing-vault comparison on duplicates, and checklist-validated dropdowns.
* **Optimal web format + atomic GitHub commit:** Save newly imported full-size card images as high-quality **WebP (`1000×1400` / `1400×1000`, `q=0.90`)** alongside **400px WebP grid thumbnails (`q=0.80`)** *(architect call)*, committed via the **GitHub Git Data API (Blobs → Tree → Single Commit)** so importing 40 cards creates **1 commit and 1 Cloudflare deploy** instead of 120 commits.
* **XML manifest export (+ optional local renamed copies):** Always allow downloading a structured XML manifest covering every scanned image (full details for approved/committed cards + compact `skip-*` audit rows pointing to the matched existing vault card for skipped duplicates, without spending Gemini calls or cropping skipped files), plus an optional checkbox to write renamed cropped `.webp` copies for approved/committed cards + the XML manifest directly into the selected top-level Windows folder on Commit via Chrome/Edge File System Access API.
* **Strict money-free separation:** Import Studio never displays £ GBP prices or valuation badges; after commit, it may offer an optional one-click button to trigger `revalue-vault.yml` (`mode: "unpriced"`) without showing prices inline.

### Non-Goals
* Processing the `Ace` graded-slab folder (owner skips `Ace`; if a graded slab image is accidentally included in another folder, flag/skip it rather than slicing off the grade label).
* Front-and-back photo pairing or back-side OCR (photos are front-only).
* Running purely offline without Gemini Vision (chrome glare, foil patterns, and dark-on-dark serials require Vision AI).
* Re-encoding or renaming the 464 existing `.jpg` files in `assets/cards/` (existing images remain untouched and fully compatible).
* Storing `GEMINI_API_KEY` in Git, client-side JavaScript, or `localStorage`.
* Automatically modifying `js/data.js`.

### Anti-Goals (Failure Conditions)
* Cropping into card artwork on already-cropped scans, or leaving visible penny-sleeve lips, top-loader walls, or magnetic One-Touch frames around the card.
* Rotating landscape cards (`1-UP`, booklets) sideways or stretching them into portrait `2.5:3.5`.
* Silently importing a card that is already owned in the vault under a different folder or filename.
* Creating duplicate custom cards when an official `missing: true` checklist slot already exists for that card.
* Over-sharpening or applying global heavy contrast that ruins foil/holographic gradients or introduces visible box seams around the enhanced serial number.
* Leaving public visitors able to invoke `/api/identify-card` and spend the owner's Gemini API quota.
* Triggering 100+ separate GitHub commits / Cloudflare deploys for a single batch import.
* Exposing `src/worker.js` or `scripts/` as public Cloudflare Static Assets.

---

## 3. Constraints

1. **Existing Zero-Build SPA Architecture:**
   * Live site runs on Cloudflare Workers Static Assets (`marvel.biddyboo.co.uk`, worker name `marvel-vault` in `cloudflare.config.ts`) deployed via `cf@1.2.0` from GitHub Actions.
   * No React/Vite bundler rewrite for the SPA; browser-side importer modules use native ES Modules (`import('./js/importer/studio.js?v=1.24')`).
2. **Cloudflare Worker (`cf` CLI) Setup:**
   * Uses `cloudflare.config.ts` with `cf@1.2.0` (no Vite bundler, no `node_modules` rewrite for the zero-build SPA). Because `cf@1.2.0 deploy <dir>` is restricted to assets-only projects when `entrypoint` is configured, a zero-dependency Node 24 builder (`scripts/build-cf-output.mjs`) emits Cloudflare's Build Output v1 layout (`.cloudflare/output/v1/config.json`, `workers/default/worker.config.json`, `workers/default/bundle/worker.js`, and `.assetsignore`-filtered `workers/default/assets/`), deployed via `npx -y cf@1.2.0 deploy --prebuilt`.
   * **Asset routing:** Must configure `assets: { runWorkerFirst: ["/api/*"] }` so only `/api/*` invokes the Worker while all static HTML/JS/CSS/images serve directly from Cloudflare Assets with zero Worker billing/latency.
   * **Asset hygiene:** Add `src` to `.assetsignore` (so `src/worker.js` is never uploaded as a public static asset). Add `/js/import-manifest.json` with `Cache-Control: no-store` to `_headers`.
   * **Workflows:** Update **both** `.github/workflows/deploy-cloudflare.yml` and `.github/workflows/revalue-vault.yml` to run `node scripts/build-cf-output.mjs` followed by `npx -y cf@1.2.0 deploy --prebuilt` (and keep `scripts/**` ignored on `deploy-cloudflare.yml` except `!scripts/build-cf-output.mjs`).
   * **Secret provisioning:** `GEMINI_API_KEY` must be set once as a Cloudflare Worker secret (`npx wrangler secret put GEMINI_API_KEY --name marvel-vault`), reusing the owner's existing Tier 1 key.
3. **Browser File & API Constraints:**
   * **Top-level files only (owner decision):** Folder selection scans **direct top-level files only** — nested subfolders are never traversed (so picking `Chrome` or `Neon` can never accidentally scan archive or `Ace/` subfolders). Both browser pickers must enforce identical flat behavior:
     * Chrome/Edge `window.showDirectoryPicker()`: iterate direct entries where `entry.kind === 'file'` only (do not descend into `directory` entries).
     * Fallback `<input type="file" webkitdirectory multiple>` (Firefox/Safari/mobile): filter strictly to `file.webkitRelativePath.split('/').length === 2`, ignoring any nested subfolder paths, with browser download for XML.
     * `folderHint` is always the basename of the single selected folder.
   * GitHub PAT already stored in `localStorage` (`kh_vault_gh_config_v1`) has `Contents: Read and write` — this is sufficient for both the Git Data API (Blobs/Trees/Commits/Refs) and Worker auth verification (no extra PAT scope required).
   * GitHub API practical limits: commit blobs in chunks of ≤ 40 cards (~15–20 MB per commit) with concurrency 4 and exponential backoff on 403/429/5xx, plus `GET ref` rebase/retry if `main` advances mid-upload.
   * Gemini Tier 1 limits: pace `/api/identify-card` calls (concurrency 3, polite retry on `429`/`503`) so a 100-card folder completes in ~40–70 seconds without tripping rate limits.
4. **OpenCV.js Loading & Offline Resilience:**
   * Never commit the ~9 MB `opencv.js` WASM binary into the Git repo. Lazy-load a pinned versioned build from CDN (`jsDelivr`) when Import Studio opens (browser-cached thereafter), with a pure-JS 4-point projective homography + unsharp-mask fallback if the CDN is unavailable.
5. **Backward Compatibility of Existing Vault Images:**
   * All 464 existing card images in `assets/cards/` are `.jpg` (with matching `.webp` in `assets/thumbs/`). `attachSmartImage()` must continue loading `.jpg` for all existing cards while loading `.webp` cleanly for newly imported cards without generating extra 404 requests.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **1. In-App Import Studio + Tiny Cloudflare Worker Gemini Proxy** | New `.gh-only` **`📸 Import Cards`** modal inside `kandy-and-hope-marvel-vault`. Browser picks folder (`showDirectoryPicker`), runs SHA-256 pre-dedupe, calls `POST /api/identify-card` on the existing `marvel-vault` Cloudflare Worker (holding `GEMINI_API_KEY` as a secret, authenticated via owner's GitHub PAT) for metadata + inner-card & serial bounding boxes, snaps/warps/enhances locally with lazy-loaded OpenCV.js WASM, reviews flagged cards in-app, commits atomically via GitHub Git Tree API, and exports XML. | Seamless 1-button workflow right inside `marvel.biddyboo.co.uk` (Windows desktop & mobile), API key stays 100% server-side, hybrid Vision + OpenCV reliably isolates cards inside top loaders/magnetic cases, zero extra bytes for public visitors. Requires adding `src/worker.js` and setting `GEMINI_API_KEY` once in Cloudflare secrets. | **Selected by owner** |
| **2. 100% Static Browser Studio (Owner Gemini Key in `localStorage`)** | Same in-app Import Studio, OpenCV.js pipeline, review queue, GitHub Tree commit, and XML export, calling Google's Gemini REST API directly from the browser using an owner-pasted key in `localStorage`. | Zero Cloudflare Worker code, but requires pasting `GEMINI_API_KEY` on every browser/device and relies on direct browser CORS to Google's API. | Rejected |
| **3. Local Windows Python/OpenCV Companion Tool** | Standalone Python 3.13 + `opencv-python` script with local review UI writing renamed files + XML into `G:\My Drive\...` and pushing into local git repo. | Fastest raw CV throughput on 200+ photo folders, but lives outside `kandy-and-hope-marvel-vault` as a separate desktop utility instead of an in-site load button. | Rejected |

---

## 5. System Architecture & Data Flow

```mermaid
sequenceDiagram
    participant O as Owner (Windows Chrome/Edge)
    participant S as Import Studio (js/importer/* + OpenCV.js)
    participant W as Cloudflare Worker (/api/identify-card)
    participant G as Gemini Vision (gemini-3.8-flash)
    participant GH as GitHub REST & Git Data API

    O->>S: Click "📸 Import Cards" -> Pick Folder (Chrome / Neon)
    S->>S: Layer 0/1: Skip TCM26*/TNM26*, non-images, SHA-256 already in import-manifest.json
    loop Concurrency 3 per remaining image
        S->>S: EXIF orient + downscale preview (max 1280px) + already-cropped check
        S->>W: POST /api/identify-card (Bearer GitHub PAT + preview + filename hint)
        W->>GH: Verify PAT has push on devkss/kandy-and-hope-marvel-vault (10m cache)
        W->>G: generateContent (image + Visual Field Guide + strict JSON schema)
        G-->>W: Set, Display, Card#, Char, Artist, Parallel, Serial, cardBox, serialBox, caseType
        W-->>S: Validated JSON + confidence scores
        S->>S: OpenCV.js ROI edge-snap -> 4-pt homography -> enhance + serial CLAHE boost
        S->>S: Layer 2/3/4: dHash + Canonical Vault Match (Owned / Missing Slot / Within-Batch)
    end
    S->>O: Fast Review Queue (⚠️ Needs Review | ✅ Ready | ⏭️ Skipped)
    O->>S: Fix any flagged crop/metadata -> Click "Commit Batch to Vault"
    S->>GH: Git Data API: Blobs (.webp full + 400px thumb + JSONs) -> Tree -> 1 Commit -> Ref
    S-->>O: Live UI refresh + Download XML Manifest (+ optional local save)
```

### 5.1 New Files & Touched Files

| Path | Role |
| :--- | :--- |
| `src/worker.js` *(new)* | Cloudflare Worker handling `POST /api/identify-card` (GitHub PAT auth cache + Gemini Vision proxy) and falling through to `env.ASSETS.fetch(request)` for everything else. Excluded from static assets via `.assetsignore`. |
| `cloudflare.config.ts` *(edit)* | Wire `entrypoint: ./src/worker.js`, `assets: { runWorkerFirst: ["/api/*"] }`, `env: { ASSETS: bindings.assets() }`, `compatibilityDate: "2026-12-23"`. |
| `.assetsignore` *(edit)* | Add `src` (plus `package.json`, `package-lock.json`, `node_modules` if present). |
| `_headers` *(edit)* | Add `/js/import-manifest.json` → `Cache-Control: no-store`. |
| `js/import-manifest.json` *(new overlay)* | Compact deduplication index recording `sourceHashes` (SHA-256 → `cardId`) and `cropDHashes` (64-bit hex dHash → `cardId`) for every imported card, preventing cross-directory re-imports. |
| `js/importer/studio.js` *(new ES module)* | Lazy-loaded Import Studio modal controller, folder picker, pipeline orchestrator, review queue UI, keyboard shortcuts, and Vault commit handoff. |
| `js/importer/vision-crop.js` *(new ES module)* | EXIF normalization, lazy OpenCV.js loader + pure-JS homography fallback, ROI edge-snapping inside sleeves/toploaders/magnetic cases, 4-point warp (`1000×1400` / `1400×1000`), global enhance, feathered serial-region CLAHE boost, and interactive 4-corner canvas editor. |
| `js/importer/catalog-matcher.js` *(new ES module)* | Reconciles Gemini Vision output with `VAULT_CHECKLIST_REF`, `VAULT_DISPLAYS`, and `VAULT_CARDS`; applies print-run parallel narrowing, `(displayId, cardNum)` disambiguation, Hope Rainbow auto-routing, and filename-hint cross-checks. |
| `js/importer/dedupe.js` *(new ES module)* | 4-layer deduplication engine: filename prefix skip, SHA-256 source-file hash, 64-bit perceptual `dHash` (Hamming ≤ 6), canonical vault identity matching (`BASE_CARDS` + `custom-cards.json` + `collection-status.json`), and within-batch duplicate detection. |
| `js/importer/github-batch.js` *(new ES module)* | Atomic GitHub Git Data API committer (chunked at ≤ 40 cards/commit, concurrency 4 blob uploads, retry on 409/429/5xx, non-fast-forward rebase retry) writing full `.webp`, 400px `.webp` thumb, `js/custom-cards.json`, `js/collection-status.json`, and `js/import-manifest.json`. |
| `js/importer/xml-export.js` *(new ES module)* | Well-formed UTF-8 XML manifest builder (`SetAbbreviation_ID_CharacterName_CardNumber.webp` naming) + browser download / File System Access API folder write-back. |
| `index.html`, `css/styles.css`, `js/app.js` *(minimal edits)* | Add `.gh-only` **`📸 Import Cards`** button + modal shell (`#import-studio-modal`), expose clean `window.VAULT_IMPORT_BRIDGE` hooks in `js/app.js`, update `attachSmartImage()` to support `.webp` full card images alongside legacy `.jpg`s, and bump version to `V1.24`. |
| `scripts/importer.test.mjs` *(new)* | Automated `node --test` unit test suite covering catalog resolution, print-run narrowing, Hope auto-routing, all 4 deduplication layers, standardized filename generation, XML serialization, and Worker auth/schema validation. |

---

## 6. Cropping, Straightening & Image Enhancement Pipeline (Top Priority)

### 6.1 Supported Input Scenarios
Based on inspection of the owner's actual `Chrome` and `Neon` folders, every input photo falls into one of five cases that the pipeline must classify and handle cleanly:

| Case | Visual Signature | Required Handling |
| :--- | :--- | :--- |
| **1. Overhead photo in penny sleeve** | Card on textured/solid mat (e.g., purple mat) with a 2–6 mm glossy plastic lip & bright white specular highlight along sleeve edges; slight keystone tilt. | Isolate the **inner printed card stock**, cropping strictly *inside* the sleeve seam & overhang, then perspective-warp square. |
| **2. Hard top loader / magnetic One-Touch case** | Thick clear/frosted plastic perimeter, corner notches, bottom hinge, or circular top magnet clasp; strong outer-case contrast edges. | Rely on Gemini's semantic inner-card `cardBox` ROI to **ignore the outer case** completely; snap OpenCV edge lines strictly within the inner ROI (±6% margin) to grab the printed card edges. Auto-flag in Review Queue if `caseType` is `toploader` or `magnetic-case` and edge-snap confidence `< 0.88`. |
| **3. Already-cropped card scan** | Card edges sit within ≤ 3% of all 4 image borders and aspect ratio already matches `~0.714` (portrait) or `~1.400` (landscape) within ±6%. | Detect automatically (both locally via border-content check and via Gemini `caseType: "already-cropped"`). **Skip destructive cropping** (only apply gentle straight/trim ≤ 1% if needed, plus enhancement). |
| **4. Landscape / horizontal card** | e.g., Neon `1-UP` (`D206`) or Giant-Sized Booklet (`D214`); card width > card height. | Preserve landscape orientation (`orientation: "landscape"`), warping to **`1400×1000`** (`3.5 : 2.5`) instead of portrait. |
| **5. Graded slab (e.g., ACE slab)** | Full plastic grading slab with top label (`ACE GRADING`, grade `10`). | Flag as `graded-slab` in Review Queue and default to **Skip Cropping (Keep Slab or Skip Import)** — never silently slice off the grading label. |

### 6.2 Hybrid Vision + OpenCV.js 4-Point Deskew Algorithm
1. **EXIF Normalization:** Decode source file via `createImageBitmap(file, { imageOrientation: 'from-image' })` so rotated phone JPEGs start upright.
2. **Gemini Semantic Localization:** `/api/identify-card` returns:
   * `rotationDegrees`: `0 | 90 | 180 | 270` (if the card was photographed sideways or upside down, rotate upright first and transform coordinates accordingly).
   * `caseType`: `"raw" | "penny-sleeve" | "toploader" | "magnetic-case" | "graded-slab" | "already-cropped"`.
   * `cardBox`: `[ymin, xmin, ymax, xmax]` in normalized `0–1000` coordinates tightly framing the **actual printed trading card** (excluding mat, sleeve lip, top loader walls, and magnetic case border).
   * `cardQuad` *(optional refinement)*: 4 corner points `[tl, tr, br, bl]` in `0–1000` coordinates when perspective tilt is visible.
   * `serialBox`: `[ymin, xmin, ymax, xmax]` in `0–1000` coordinates tightly enclosing the stamped serial number (e.g., `08/10`, `72/75`, `071/250`), or `null` if unnumbered.
3. **OpenCV.js Sub-Pixel Edge Snapping (Inside ROI):**
   * Skip if `caseType === "already-cropped"` (unless user overrides in Review Queue).
   * Expand Gemini's `cardBox` by a tight ±6% search band (which **excludes** thick outer One-Touch frames and distant mat edges).
   * Convert to grayscale + Lab color distance from border background (for colored mats like the owner's magenta mat, Lab chroma separation cleanly distinguishes the mat from dark/silver card borders).
   * Detect edge gradients inside the 4 narrow edge strips (top/bottom/left/right strips around `cardBox`), fit 4 straight line segments via Hough / RANSAC line fitting (rejecting outer bright white specular sleeve streaks by favoring the **innermost continuous printed-card boundary** consistent with `cardBox`), and intersect the 4 lines to yield sub-pixel corners `[tl, tr, br, bl]`.
   * **Geometry Sanity Check:** Verify the fitted quad is convex, has near-90° interior angles (within ±15°), and its warped aspect ratio is within ±6% of `2.5 / 3.5` (`0.714`) for portrait or `3.5 / 2.5` (`1.400`) for landscape.
     * If valid: compute `cropConfidence` (0.0–1.0) from edge support + aspect match; inset by a conservative 0.4% (≈4 px on 1000px width) to guarantee **zero background slivers** along the perimeter.
     * If invalid (e.g., black borderless card inside black magnetic insert with low edge contrast): fall back cleanly to Gemini's `cardQuad`/`cardBox`, set `cropConfidence = 0.65`, and automatically route the card to **⚠️ Needs Review** so the owner can nudge a corner handle if needed.
4. **Perspective Warp:** Compute 3×3 homography `H = getPerspectiveTransform(srcQuad, dstRect)` and warp with Lanczos/bicubic interpolation to exact output dimensions:
   * Portrait: **`1000 × 1400 px`**
   * Landscape: **`1400 × 1000 px`**

### 6.3 Image Enhancement & Serial-Stamp Readability Boost
Enhancement must make cards look **sharp, vibrant, and studio-clean** without creating harsh halo artifacts or destroying holographic foil texture:

1. **Global Clean-Up Pass (Toggleable, Default On):**
   * **Gentle Highlight & Exposure Balance:** Soft highlight roll-off (compressing blown-out specular glare spots above L=242 slightly without greying out white borders) + subtle black-point floor anchor (2nd percentile clamped gently so dark backgrounds look rich, not washed-out grey).
   * **Subtle Local Micro-Contrast:** Convert RGB → CIE Lab, apply mild CLAHE to the L channel (`clipLimit: 1.4`, `tileGridSize: 8×8`), and blend only **25%** with the original L channel (preserves natural chrome/neon color saturation with zero "HDR halo" look).
   * **Crisp Unsharp Mask:** Gaussian blur (`sigma: 1.1`), unsharp strength `0.45`, threshold `3` — sharpens character line art, `MARVEL` / `Topps Chrome` logos, and nameplate typography cleanly without amplifying JPEG sensor noise.
2. **Targeted Serial-Stamp Readability Pass (`99/99`, Toggleable, Default On when `serialBox` present):**
   * Project Gemini's `serialBox` through the exact same homography `H` into warped-card pixel coordinates (clamped with 8 px padding).
   * Measure local luminance contrast inside `serialBox` (standard deviation / 95th–5th percentile luminance spread).
   * When the stamp is low-contrast (e.g., dark foil `08/10` stamped over black background on Neon Daredevil, or gold foil over busy purple holo on Black Cat `72/75`):
     * Apply a localized high-clarity pass inside `serialBox`: stronger Lab L-channel CLAHE (`clipLimit: 3.2`, `tileGridSize: 4×4`), targeted midtone/highlight lift on stamped digit edges, and localized edge-preserving unsharp mask (`amount: 0.9`, `sigma: 0.9`).
     * Composite back onto the full card using a **smooth 10 px Gaussian/cosine feathered alpha mask** so the serial number pops legibly with **zero visible rectangular patch seam**.
   * In the Review Queue, display a **3× magnified Serial Loupe** showing Before vs Enhanced side-by-side so the owner can verify every digit immediately.

### 6.4 Output Web Format & Vault Image Upgrade *(Architect Call)*
* **Newly imported cards** encode two files:
  * Full card: `assets/cards/<folder>/<baseFilename>.webp` — **`1000×1400`** (or `1400×1000` landscape), **`image/webp` at `quality: 0.90`** (sharper text/foil detail than JPEG at ~30–40% smaller file size — ideal for a card-heavy site; falls back to `.jpg` `q=0.90` only on browsers without WebP canvas encoding).
  * Grid thumbnail: `assets/thumbs/<folder>/<baseFilename>.webp` — **`400px` max dimension, `image/webp` at `quality: 0.80`**.
* **Backward-compatible image path helper in `js/app.js`:**
  * Introduce a single shared `getCardFullImagePath(card)` helper that checks `state.statusOverrides[card.id]?.photoExt` and `card.recommendedPath` extension (`.webp` for newly imported cards, `.jpg` for the 464 legacy cards) and use it consistently across `attachSmartImage()`, `clearFailedImageCacheForCard()`, single-card **Swap Card Photo**, **Copy Filename**, and `deleteCustomCard()` — ensuring legacy cards keep loading `.jpg` with zero extra 404 requests and filled `.webp` slots never drift if later swapped.
  * When an existing `missing: true` checklist slot in `js/data.js` (whose `recommendedPath` defaults to `.jpg`) is filled by the importer with a `.webp` image, record `photoExt: "webp"` on that card's entry in `js/collection-status.json` so `getCardFullImagePath(card)` resolves `.webp` cleanly without mutating `js/data.js`!

---

## 7. Card Identification Engine & Visual Knowledge Base (Top Priority)

### 7.1 Cloudflare Worker Proxy (`src/worker.js`)
* **Route:** `POST /api/identify-card` (all other paths pass straight to static assets via `runWorkerFirst: ["/api/*"]`, with fallback `env.ASSETS.fetch(request)`).
* **Authentication & Quota Protection:**
  * Requires `Authorization: Bearer <github_pat>` header.
  * Verifies write permission against the pinned repository `env.ALLOWED_REPO || "devkss/kandy-and-hope-marvel-vault"` via `GET https://api.github.com/repos/${allowedRepo}` (`permissions.push === true`).
  * Caches SHA-256 hash of validated tokens in an in-isolate TTL `Map` (10-minute TTL, capped at 50 entries) so a 100-card batch performs only 1 GitHub auth check and behaves identically across `cf dev`, preview URLs, and `marvel.biddyboo.co.uk`.
  * Rejects missing/invalid tokens with `401` and read-only tokens with `403`. Never logs PATs or `GEMINI_API_KEY`.
* **Request Payload (≤ 2 MB JSON):**
  * `imageBase64` + `mimeType` (`image/webp` or `image/jpeg`, client-resized to `maxDim: 1280` for fast upload and crisp serial-number legibility).
  * `sourceFilename` (advisory hint only — e.g., `"Fanfare Wolverine 40_50.JPG"` or `"2020_0129_221009_105.JPG"`).
  * `folderHint` (basename of selected folder only, e.g., `"Chrome"` or `"Neon"` — advisory hint only, never overrides clear visual logos).
  * `forceSet` *(optional)*: `"auto" | "2026 Topps Chrome Marvel" | "2026 Topps Neon Marvel" | "2026 Topps Chrome Marvel Sapphire"` — lets the owner pre-lock or let the AI auto-detect.
* **Gemini Call:**
  * Model: `env.GEMINI_MODEL || "gemini-3.8-flash"` (temperature `0.1` for deterministic classification).
  * Uses strict `responseMimeType: "application/json"` + `responseSchema`.

### 7.2 Bundled Visual Recognition Field Guide (In Worker System Prompt)
The Worker embeds a compact, authoritative **2026 Topps Marvel Visual Field Guide** so Gemini knows *exactly* what to look for on every card type:

1. **Set Identification Landmarks:**
   * **`2026 Topps Chrome Marvel` (`TCM26`):** `Topps Chrome` wordmark logo (typically top-right), red `MARVEL` box top-left, glossy chromium stock.
   * **`2026 Topps Neon Marvel` (`TNM26`):** Plain `Topps` logo (NO `"Chrome"` wordmark), glowing neon geometric/laser framing or vibrant pop-art/manga/gaming styling.
   * **`2026 Topps Chrome Marvel Sapphire` (`TCS26`):** `Topps Chrome` logo + signature cracked-ice blue sapphire crystalline background across the full card (or green/purple/gold/orange/black/red/padparadscha sapphire crystal tint).

2. **`TCM26` Subset & Variation Cues (Display IDs):**
   * **Base & Base Parallels (`D3`, or `D1`/`D2` for Moon Girl `#138` / Devil Dinosaur `#110`):** L-shaped colored border along left & bottom; character name printed **vertically along the right edge**; serial stamp at **bottom-right**.
     * Foil texture cues: smooth metallic = Base/Refractor/Color Refractor; jagged electric bolts = *Storm's Lightning*; square checkered prism grid = *X-Fractor*; concentric radiating waves = *RayWave*; horizontal undulating ribbons = *Wave*; glittery dots = *Shimmer*; diagonal green beams = *Hulk Green Lazer*; spiderweb lattice = *Spider-Web* (`/399` silver/black, `/62` red & blue); repeating MARVEL boxes = *Marvel Logofractor* (`/61`); fiery flames = *Human Torch* (`/39`); die-cut claw slash edges = *Clawed Chrome* (`/20`, `/10`, `/5`).
   * **Fanfare (`D101`, `#FF-01`–`#FF-50`):** `FANFARE` badge directly beneath `Topps Chrome` top-right; horizontal nameplate centered at bottom; serial top-left under `MARVEL`; speckle (`/99`, `/75`, `/50`) or wave (`/25`, `/10`, `/5`) border.
   * **The Beyond (`D109`, `#TB-01`–`#TB-20`):** Cosmic/multiverse treatment with `THE BEYOND` insert branding.
   * **Varied Visage AoA (`D108`, `#VV-01`–`#VV-11`) & Autos (`D127`, `#VVA-01`–`#VVA-11`):** Prominent geometric **`V` emblem** at bottom-left beside horizontal character nameplate (plus autograph box if signed → `D127`).
   * **Authentic Marvel Comic Book Artist Autographs (`D125`, `#AA-..`):** White signature window stamped `TOPPS CERTIFIED AUTOGRAPH ISSUE`, circular artist portrait + artist name printed at bottom (e.g., `WHILCE PORTACIO`, `RYAN BROWN`), serial top-left under `MARVEL`. Return **both** `artist` and depicted Marvel `character`.
   * **Other Chrome Inserts (`D102–D129`):** Marvel Icons (`MI`), Meanwhile (`MW`), One World Under Doom (`OW`), Future Stars (`FS`), 60 Years of Black Panther (`BP`), 65 Fantastic Years (`FY`), Topps Originals (`TO`), Classic Comic Book Covers (`CC` — vintage comic cover art + masthead), Cordially Invited (`CI` / `CIA`), Marvel Reflections (`MR`), Golden Anniversaries (`GA`), Astonishing (`AS`), Marvel Facsimile Autographs (`MF`/`MFD`/`MFT`/`MFQ` — printed foil character signatures), Topps Patrimony (`TP`), The One and Only (`TO`/`AC`), X-Force 35th (`XF`), Comic Excerpts Spider-Man (`CE`), Artist Originals (`AO`), Sketch Cards (`SK`).

3. **`TNM26` Subset & Variation Cues (Display IDs):**
   * **Base & Foil Parallels (`D5`, or `D6` for Moon Girl `#177` / Hope bonus):** Horizontal glowing neon-bar nameplate across the bottom, angular neon laser lines behind character, serial stamp at **bottom-left** above the nameplate.
     * Foil cues: matte paper = Base; smooth holographic = Rainbow/Color Foil; dense metallic glitter = *Sparkle Foil*; diamond-facet shimmer = *Diamante Foil*; thick chromium etched metallic lines = *Chrome Neon Etch* (unnumbered) or *Neon [Color] Refractor* (`/99`–`/5`); fireworks bursts = *Jubilee Fireworks* (`/89`); cosmic stars = *Guardians Galaxy* (`/69`); rainbow streaks = *Rainbow Bridge* (`/62`); red/gold armor glint = *Iron Man Red & Gold* (`/39`).
   * **Glow Up (`D201`, `#GU-1`–`#GU-20`):** Magazine-cover layout with large `GLOW UP` title across the top, large serif character name at bottom, and `THE HELLFIRE GALA • FALL ISSUE`.
   * **Manga Madness (`D204`, `#MM-1`–`#MM-10`) & Autos (`D212`, `#MMA-1`–`#MMA-10`):** Bold comic `MANGA MADNESS` logo at bottom above character name (manga art by Rose Besch or Leirix; signed → `D212`).
   * **1-UP (`D206`, `#1UP-1`–`#1UP-10`):** **Horizontal / landscape** orientation, central `1-UP` badge, arcade fighter character-select grid at bottom, **two characters** (e.g., `Thor & Nova`).
   * **Other Neon Inserts (`D202–D218`):** Friendly Neighborhood Spider-Man (`FNS` — animated style), Pet Avengers Assemble (`PAA` — animal heroes), Marvel Snap (`MS` / oversized `SXL` — game card frame), Marvel Murals (`MU` — street art portraits), Neon Heroines (`NH`), Neon Villains (`NV`), Neon Tarots (`NT` — tarot framing), Marquee Motion (`MM` — lenticular motion card, distinct from Manga Madness `D204`), Marvel Rivals Image Variations (`D216` — 3D/stylized Marvel Rivals game art using base `#1`–`#200`), Base Super Box Design Variations (`D217` — alternate Super Box frame `#1`–`#100`), Voice Actor Autos (`D213`), Giant-Sized Booklets (`D214`), Sketch Cards (`D218`).

### 7.3 Gemini Structured Output Schema
```json
{
  "setName": "2026 Topps Chrome Marvel | 2026 Topps Neon Marvel | 2026 Topps Chrome Marvel Sapphire | Unknown",
  "displayId": 101,
  "subsetName": "Fanfare",
  "character": "Wolverine",
  "artist": null,
  "parallelGuess": "Fanfare — Gold Speckle Refractor",
  "serialText": "40/50",
  "printRun": 50,
  "orientation": "portrait | landscape",
  "rotationDegrees": 0,
  "caseType": "raw | penny-sleeve | toploader | magnetic-case | graded-slab | already-cropped",
  "cardBox": [112, 248, 938, 725],
  "cardQuad": [[112, 248], [116, 722], [938, 725], [934, 245]],
  "serialBox": [178, 286, 224, 370],
  "confidence": {
    "set": 0.99,
    "subset": 0.98,
    "character": 0.99,
    "parallel": 0.94,
    "serial": 0.97
  },
  "notes": "Gold speckle chrome border, FANFARE badge top-right, stamped 40/50 under MARVEL."
}
```

### 7.4 Deterministic Client-Side Checklist Resolution (`js/importer/catalog-matcher.js`)
Never trust raw AI strings without cross-checking the vault's authoritative data (`js/checklist-ref.json` + `js/data.js`):

1. **Keyed Strictly by `(setName, displayId)` — Never `cardNum` Alone:**
   * Prevents known prefix collisions in `js/data.js` (`#MM-1` exists in both `D204` Manga Madness and `D211` Marquee Motion; `#TO-01` exists in both `D110` Topps Originals and `D121` The One and Only; `#1–#200` exists in `D5`, `D216`, and `D217`).
2. **Official `#ID` & Character Lookup:**
   * For Base displays (`D1`, `D2`, `D3`, `D5`, `D6`, `D7`), reverse-lookup Gemini's `character` (with fuzzy normalization for punctuation/hyphens/typos like `Doc Octopus` → `Doctor Octopus`, `SPDR` → `SP//dr`, `US Agent` → `U.S. Agent`) in `VAULT_CHECKLIST_REF.base[setName]` to lock the exact official `#ID` (e.g., `#13` Black Cat in Chrome vs `#137` Black Cat in Neon!).
   * For Insert & Autograph displays (`D101–D129`, `D201–D218`, `D301–D306`), match `(displayId, character)` — and for Artist Autographs (`D125`, `D212`, `D213`), match `(displayId, artist)` first — against `BASE_CARDS` to lock the exact official `#ID` (e.g., `Whilce Portacio` → `#AA-WP` `Daredevil & Bullseye`, `Wolverine` in `D101` → `#FF-50`, `Ghost-Spider` in `D204` → `#MM-1`, `Thor & Nova` in `D206` → `#1UP-9`).
   * If character cannot be confidently matched in the set/subset checklist: set `character = "NotKnown"` (matching the user's rule), preserve AI's raw guess in a helper hint, and route the card to **⚠️ Needs Review**.
3. **Print-Run Parallel Narrowing (Huge Accuracy Boost):**
   * Look up official parallel list for `(setName, displayId)` from `VAULT_CHECKLIST_REF.baseParallels` / `insertParallels`.
   * If a valid serial denominator (`printRun`) was read, filter candidates strictly to parallels with that exact `printRun`:
     * Unique print runs resolve **100% deterministically** (e.g., in Chrome: `/399` → Spider-Web, `/275` → Yellow, `/250` → Pink, `/199` → Aqua, `/150` → Blue, `/80` → Dazzler's Rhythm, `/62` → Spider-Web Red/Blue, `/61` → Marvel Logofractor, `/41` → Captain America's Star, `/39` → Human Torch, `/20` → Clawed Chrome; in Neon: `/89` → Jubilee Fireworks, `/69` → Guardians Galaxy, `/62` → Rainbow Bridge, `/39` → Iron Man Red & Gold).
     * Shared print runs (e.g., `/75` or `/99` with 4 pattern variants) match Gemini's `parallelGuess` against ONLY those 4 valid official names — and if `confidence.parallel < 0.85`, flag the card in **⚠️ Needs Review** with just those 4 options highlighted at the top of the parallel picker!
   * Auto-populate official `format`, `odds`, `tags`, and `orientation` using the exact same helpers as `buildCardObjectFromAddForm()` in `js/app.js`.
4. **Hope's Rainbow Auto-Routing & Kandy's `(Numbered Only)` Base Policy (owner decision):**
   * `2026 Topps Chrome Marvel` Base/Parallels of `#138 Moon Girl` → `display: 1` (`owner: Hope`, folder `display-1-moon-girl`).
   * `2026 Topps Chrome Marvel` Base/Parallels of `#110 Devil Dinosaur` → `display: 2` (`owner: Hope`, folder `display-2-devil-dinosaur`).
   * `2026 Topps Neon Marvel` or `2026 Topps Chrome Marvel Sapphire` Base/Parallels of `Moon Girl` or `Devil Dinosaur` → `display: 6` (`owner: Hope`, folder `display-1-moon-girl`).
   * Everything else routes to Kandy's matching display (`D3`/`D101–129`, `D5`/`D201–218`, `D7`/`D301–306`). Owner can change Section/Display in 1 click in Review Queue.
   * **Unnumbered Non-Hope Base Cards (`D3`, `D5`, `D7`):** Hope's displays (`D1`, `D2`, `D6`) and all Insert/Autograph/Variation sections (`D101–D129`, `D201–D218`, `D301–D306`) accept unnumbered cards normally. However, because Kandy's base sections (`D3`, `D5`, `D7`) are currently scoped as **`(Numbered Only)`**, any **unnumbered** base or base-parallel card routed to `D3`, `D5`, or `D7` (e.g., Base Card, Refractor, Storm's Lightning, X-Fractor, RayWave, Rainbow/Sparkle/Diamante Foil, unnumbered Chrome Neon Etch) MUST be automatically placed in **`⚠️ Needs Review`** with a clear numbered-only advisory banner and default action **`Skip`** (`skip-unnumbered-base`). It is a soft review gate (NOT a hard validation blocker): clicking **Approve** / switching action to `Add New Card` commits it cleanly to `D3`/`D5`/`D7` without altering existing display titles in `js/data.js`.
5. **Advisory Filename Cross-Check:**
   * If the source filename contains an apparent serial (like `72_75` or `04_10`) or insert tag (like `VV-01` or `Fanfare`) that **conflicts** with Gemini's visual reading, do NOT blindly overwrite either — flag a warning in **⚠️ Needs Review** (`"Filename says 40_50, visual scan read 48/50 — please confirm"`) so the owner decides in 1 glance.

---

## 8. Cross-Directory Duplicate & Existing-Vault Detection (`js/importer/dedupe.js`)

Preventing cards already on the site from being imported again from a different directory is a **first-class requirement**. The importer runs four ordered layers:

### Layer 0 — Instant Pre-Scan Filter ($0, Pre-API)
* Skip non-image extensions (`.zip`, `.xml`, `.csv`, `.json`, `.txt`, etc.).
* Skip filenames starting with `TCM26`, `TNM26`, or `TCS26` (case-insensitive, followed by `_`, `-`, or space) — already exported/processed files.
* Auto-skip Ace export artifacts matching `/(^|_)back(\.|_)|_background\./i` with a clear `"Skipped: Back / Background file"` reason.

### Layer 1 — Source File `SHA-256` Hash ($0, Pre-API)
* Compute `SHA-256` of the raw input file bytes using Web Crypto (`crypto.subtle.digest`).
* Compare against `js/import-manifest.json` (`sourceHashes` map) and earlier files in the same batch.
* **Match:** Immediately skip (`"Already Imported (Exact File Match)"`), link to the existing vault card, and **spend zero Gemini API calls**.

### Layer 2 — Post-Crop Perceptual Hash (`dHash` 64-bit)
* After cropping & straightening upright, compute a 64-bit difference hash (`9×8` grayscale horizontal gradient `dHash`) of the cropped card.
* Compare Hamming distance against `cropDHashes` in `js/import-manifest.json` and earlier cards in the active batch.
* **Match (Hamming distance ≤ 6):** Flag as **`Possible Visual Duplicate (Same Photo Re-Saved)`** showing the existing vault card photo side-by-side — catches re-compressed, resized, or copied photos from different folders even when file bytes differ.

### Layer 3 — Canonical Vault Identity Match (Works Immediately Across All 464+ Existing Cards!)
Builds a live lookup index over **every card currently in the Vault** (`BASE_CARDS` + `state.customStore.cards`, with `state.statusOverrides` applied):

| Match Tier | Condition | Default Action | Review Queue UX |
| :--- | :--- | :--- | :--- |
| **Tier A — Hard Exact Duplicate** | Matches an **owned** vault card (`!isCardMissing(c)`) on `(normalizedSet, normalizedCardNum, normalizedSerial)` where card is **numbered** AND parallel is exact or alias-equivalent (e.g., `072/75` == `72/75`, `Pink` ≈ `Pink Foil`). Checked **across all displays** in that set (so even if previously added in another section, it is caught!). | **Skip** (placed in `⏭️ Skipped / Already in Vault`) | Shows existing card thumbnail + section + serial; offers explicit 1-click **"Replace Existing Photo"** (ideal for upgrading an old uncropped photo with a newly cropped/enhanced one!) or **"Force Add"**. |
| **Tier B — Soft Numbered Collision** | Matches an **owned** vault card on `(normalizedSet, normalizedCardNum, normalizedSerial)` where card is numbered, **but** parallel name differs within the same print run (e.g., Vault has `Purple Shimmer 72/75`, scan guessed `Purple X-Fractor 72/75`). | **Flag for Review (Skip by default)** | Side-by-side photo comparison against the existing vault card so the owner can verify whether it's the same card (`Skip` / `Replace Photo`) or a genuinely different parallel (`Add New`). |
| **Tier C — Unnumbered Already Owned** | Matches an **owned** vault card on `(normalizedSet, displayId, normalizedCardNum, normalizedParallel)` where `serial === "Unnumbered"` (e.g., `Manga Madness #MM-1 Ghost-Spider`). | **Flag for Review (Skip by default)** | Side-by-side comparison with 3 buttons: **`Skip (Already Owned)`**, **`Replace Photo on Existing Card`**, or **`Add as 2nd Copy`**. |
| **Tier D — Existing Missing Checklist Slot** | Matches an **unowned** checklist slot (`isCardMissing(c) === true` in `js/data.js`) on `(normalizedSet, displayId, normalizedCardNum)` and compatible parallel (e.g., exact parallel match in Hope's 48-card rainbow `D1`/`D2`, or unnumbered base insert slot in `D101–D129` / `D201–D218`). | **Ready — Fill Missing Slot** | Clearly badged **`✨ Fills Missing Slot`**; committing sets `missing: false` (and `serial` + `photoExt: "webp"`) in `js/collection-status.json` and uploads the photo to the slot's existing `baseFilename`. |
| **Tier E — Different Serial of Same Parallel** | Matches an owned card on `(set, displayId, cardNum, parallel)`, **but** both cards are numbered with **different serials** (e.g., Vault has `088/275`, incoming card is `271/275`). | **Ready — Add New Copy** | Clearly recognized as a distinct physical card; displays an informational pill (`"You also own 088/275"`). |

### Layer 4 — Within-Batch Deduplication
* Every processed card in the current folder/session is also indexed against Tiers A–C so duplicate photos inside the same folder (or across multi-selected folders) are immediately caught before committing.

### New Overlay File: `js/import-manifest.json`
Compact JSON (`Cache-Control: no-store`), non-blocking if missing on boot:
```json
{
  "version": 1,
  "updatedAt": 1798020000000,
  "sourceHashes": {
    "a1b2c3...64hex": { "cardId": "custom-3-13-black-cat-...", "importedAt": 1798020000000 }
  },
  "cropDHashes": {
    "custom-3-13-black-cat-...": "f0e1d2c3b4a59687"
  }
}
```
* Pruned lazily on the next Import Studio commit if a custom card is deleted via `deletedIds`, **and** Layer 1 (`SHA-256`) & Layer 2 (`dHash`) dynamically ignore any manifest entry whose `cardId` is in `deletedIds` or no longer exists as an owned card in `CARDS` (so deleting a card to re-import a better scan is never blocked).

---

## 9. Review Queue UX & Studio Workflow (`#import-studio-modal`)

The Import Studio opens as a large, responsive modal managed by the existing `openModalDialog`/`closeModalDialog` accessibility manager (focus trap, topmost-only `Escape`, Light & Dark Vault theme variables).

### Step 1 — Select Folder & Options
* **`📁 Choose Folder`** button (top-level files only via `showDirectoryPicker` on Chrome/Edge or flat-filtered `<input webkitdirectory>` fallback) + drag-and-drop / multi-file picker.
* **Default Set Selector:** `Auto-Detect (Recommended)` | `2026 Topps Chrome Marvel` | `2026 Topps Neon Marvel` | `2026 Topps Chrome Marvel Sapphire`.
* **Batch Controls:**
  * Live progress bar showing `Scanning → Identifying (14 / 42) → Cropping & Enhancing → Deduplicating`, with a **`⏸ Pause / Cancel`** button (partial progress stays reviewable — never discarded on cancel!).
  * Option checkbox: `On commit, also save renamed copies (TCM26_/TNM26_) for approved cards + XML into selected folder` *(unchecked by default; enabled when `showDirectoryPicker` write permission is available; applies only to approved/committed cards, never skipped duplicates)*.

### Step 2 — Three-Tab Fast Review Queue
Once scanning finishes (or while cards stream in):
1. **`⚠️ Needs Review (N)` (Active by default when N > 0):**
   * Automatically queues any card with:
     * `min(confidence.set, subset, character, parallel, serial) < 0.85`
     * `cropConfidence < 0.80` or `caseType` in `["toploader", "magnetic-case", "graded-slab"]`
     * `character === "NotKnown"` or any `validateAddCardForm()` warning/error
     * Unnumbered non-Hope base / base-parallel card targeting `(Numbered Only)` displays `D3`/`D5`/`D7` (defaults to Skip until explicitly approved)
     * Filename hint vs visual reading conflict
     * Duplicate Tiers B or C, or Layer 2 perceptual-hash hit
   * **Split Editor Workspace:**
     * **Left Pane — Interactive Crop & Enhancement:**
       * Source photo with 4 draggable corner handles (magnified loupe under cursor while dragging), live warped output preview beside it, **`↻ Rotate 90°`**, **`↺ Reset Auto-Crop`**, and **`Use Full Image (Already Cropped)`** toggle.
       * Checkboxes for **`✨ Enhance Card`** and **`🔍 Boost Serial Readability`**, plus a **3× Serial Zoom Loupe** centered on `serialBox` (Before vs Enhanced).
     * **Right Pane — Checklist-Validated Metadata & Action:**
       * Action selector: `Add New Card` | `Fill Missing Slot` | `Replace Existing Photo` | `Skip`.
       * If a vault match/duplicate exists, displays the **Existing Vault Card** thumbnail, section, parallel, and serial right at the top for 1-second visual comparison.
       * Full Set → Section/Display → Card # → Character → Artist → Parallel (narrowed by print run at top of list!) → Serial → Orientation controls with live `VAULT_CHECKLIST_REF` validation banner.
       * Footer controls: **`⏭️ Skip (S)`** and **`✅ Approve & Next (Enter)`** (plus `←` / `→` arrows).
2. **`✅ Ready to Import (N)`:**
   * Fast visual contact sheet showing each cropped/enhanced card thumbnail, resolved section badge (`D3 Chrome`, `D101 Fanfare`, `D1 Hope Moon Girl`, `D5 Neon`, `D204 Manga Madness`, etc.), `#ID`, character, parallel, serial, and action chip (`New`, `Fill Slot`, `Replace Photo`).
   * Clicking any tile opens it in the split editor if the owner wants to tweak a crop or field.
3. **`⏭️ Skipped / Already in Vault (N)`:**
   * Lists skipped files (`TCM26*`/`TNM26*`, exact SHA-256 match, Tier A exact duplicate, Ace back/slab) with the exact reason and matching vault card thumbnail, plus an explicit **"Replace Photo"** button if the owner wants to refresh an existing card's image.

### Step 3 — Commit & Export
* Primary CTA: **`☁️ Commit N Approved Cards to Vault`** (disabled while any approved card has a hard checklist validation error).
* Secondary CTA: **`📄 Export XML Manifest`** (available before or after commit).
* Live commit progress indicator (`Uploading 40 images (chunk 1/1)… Building Git tree… Committing… Done!`), followed by:
  * Instant in-memory + IndexedDB UI update (`renderActiveTab()`, `updatePhotoCounter()`, celebratory `burstConfetti()`!).
  * Optional 1-click post-import banner: **`⚡ Price N Newly Imported Cards`** (dispatches existing `revalue-vault.yml` with `mode: "unpriced"`, no prices shown inside the studio).

---

## 10. Atomic GitHub Commit & XML Manifest Format

### 10.1 Atomic Batch Committer (`js/importer/github-batch.js`)
Replaces per-file `PUT /contents` for batch imports with the **GitHub Git Data API** (requiring only the existing `Contents: Read and write` PAT scope):
1. Acquire per-repo commit lock (integrating with `ghWriteQueues`) and fetch latest remote `js/custom-cards.json`, `js/collection-status.json`, and `js/import-manifest.json` (`cache: 'no-store'`) to merge cleanly against any edits from another device.
2. Split approved cards into chunks of **≤ 40 cards per commit** (keeping payload well within GitHub API bounds for 100+ card sessions).
3. For each chunk:
   * Upload blobs (`POST /repos/{owner}/{repo}/git/blobs`, `encoding: "base64"`, concurrency 4, exponential backoff retry on `429`/`5xx`) for:
     * Each card's full `.webp` (`assets/cards/<folder>/<baseFilename>.webp`)
     * Each card's 400px `.webp` thumb (`assets/thumbs/<folder>/<baseFilename>.webp`)
     * Updated `js/custom-cards.json`, `js/collection-status.json`, and `js/import-manifest.json`
   * Read current `HEAD` commit & base tree (`GET /git/ref/heads/{branch}` → `GET /git/commits/{sha}`).
   * Create new tree (`POST /git/trees` with `base_tree`) and single commit (`POST /git/commits`, e.g. `feat(import): batch import 34 cards (Chrome: 21, Neon: 13)`).
   * Fast-forward ref (`PATCH /git/refs/heads/{branch}`); if `422` non-fast-forward (another commit landed during upload), re-read `HEAD`, re-merge the 3 JSON overlays, rebuild tree over the new `base_tree` (reusing already-uploaded image blob SHAs!), and retry up to 3 times.
4. Clear `ghKnownShas` for the 3 updated JSON files and mark all uploaded image paths in `state.recentUploads` so the live UI & CDN cache-bust immediately.

### 10.2 Standardized Export Filename & XML Manifest Schema (`js/importer/xml-export.js`)
This is a standalone archive manifest format defined fresh for the Vault (no legacy external schema dependency).

**Scope & Processing Rules (owner decision `2a`):**
* **Duplicates & skips short-circuit early:** Layer 0 and Layer 1 (`SHA-256`) skips never call Gemini Vision and never run cropping/encoding. Skipped cards (Layers 0–1 and Tiers A–C / user skips) do **not** generate local renamed `.webp` copies.
* **Optional local `.webp` write-back *(architect call)*:** Triggered only alongside **`☁️ Commit N Approved Cards to Vault`** when the write-back checkbox is enabled, writing `<ExportFilename>` `.webp` files strictly for approved/committed cards (`add-custom`, `fill-slot`, `replace-photo`) plus the XML manifest into the selected top-level folder.
* **XML manifest (`📄 Export XML Manifest`):** Downloadable at any time after scan or commit. Includes **every scanned image**: full metadata for approved/committed cards plus compact `skip-*` audit entries referencing the matched existing vault card (`<MatchedVaultId>`) for skipped duplicates.

**Standardized `<ExportFilename>` Pattern (for approved/committed cards):**
* Pattern: **`<SetAbbreviation>_<ID>_<CharacterName>[_<CardNumber>].webp`**
  * `SetAbbreviation`: `TCM26` (Chrome), `TNM26` (Neon), `TCS26` (Sapphire).
  * `ID`: Official card ID without literal `#` (since `#` breaks web URLs), e.g., `13`, `FF-50`, `MM-1`, `AA-WP`, `1UP-9` *(architect call)*.
  * `CharacterName` sanitizer *(architect call)*: replace `&` / `/` between dual characters with `-` (e.g., `Thor & Nova` → `Thor-Nova`, `Daredevil & Bullseye` → `Daredevil-Bullseye`), keep internal hyphens (`Ghost-Spider`, `She-Hulk`, `X-23`), strip dots/apostrophes/slashes (`SP//dr` → `SPdr`, `U.S. Agent` → `USAgent`, `Hallows' Eve` → `HallowsEve`), collapse remaining spaces while preserving word caps (`Black Cat` → `BlackCat`, `Ultimate Wolverine` → `UltimateWolverine`), or `NotKnown` if unidentified.
  * `CardNumber`: Serial formatted `99_99` (e.g., `72_75`, `08_10`, `071_250`) when numbered; **omitted completely** (including preceding underscore) when unnumbered.
  * Collision tie-breaker *(architect call)*: If two unnumbered variations in the same export batch would otherwise produce the same filename (e.g., Base and Chrome Neon Etch of the same character), append `_<ParallelSlug>` (or `_2`) so no local file is ever overwritten.

**Allowed Enum Values *(architect call)*:**
* `<Action>`: `add-custom` | `fill-slot` | `replace-photo` | `skip-prefix` | `skip-back-artifact` | `skip-sha256` | `skip-duplicate` | `skip-unnumbered-base` | `skip-user`
* `<DuplicateStatus>`: `none` | `exact-file-hash` | `perceptual-dhash` | `tier-a-exact` | `tier-b-serial-collision` | `tier-c-unnumbered-owned` | `tier-d-fills-missing-slot` | `tier-e-different-serial` | `within-batch`

**XML Schema (`vault-import-YYYYMMDD-HHMMSS.xml`):**
```xml
<?xml version="1.0" encoding="UTF-8"?>
<VaultCardImport version="1.0" generatedAt="2026-12-23T10:30:00Z" sourceFolder="Chrome" totalProcessed="42" committed="34" skipped="8">
  <!-- Approved / Committed Card -->
  <Card>
    <Action>add-custom</Action>
    <VaultId>custom-101-ff-50-wolverine-gold-speckle-40-50-k9x2a</VaultId>
    <MatchedVaultId></MatchedVaultId>
    <Owner>Kandy</Owner>
    <DisplayId>101</DisplayId>
    <DisplayTitle>Fanfare</DisplayTitle>
    <VaultFolder>display-4-chrome-inserts</VaultFolder>
    <SetAbbreviation>TCM26</SetAbbreviation>
    <SetName>2026 Topps Chrome Marvel</SetName>
    <CardId>#FF-50</CardId>
    <CharacterName>Wolverine</CharacterName>
    <Artist></Artist>
    <Subset>Fanfare</Subset>
    <Parallel>Fanfare — Gold Speckle Refractor</Parallel>
    <Serial>40/50</Serial>
    <SerialSafe>40_50</SerialSafe>
    <PrintRun>50</PrintRun>
    <Orientation>portrait</Orientation>
    <Format>All Formats</Format>
    <PullOdds>1:591 Hobby / 1:2,119 Mega / 1:3,393 Blaster</PullOdds>
    <ExportFilename>TCM26_FF-50_Wolverine_40_50.webp</ExportFilename>
    <VaultImagePath>assets/cards/display-4-chrome-inserts/custom_d101_ff-50_wolverine_fanfare-gold-speckle-refract_40-50_k9x2a.webp</VaultImagePath>
    <VaultThumbPath>assets/thumbs/display-4-chrome-inserts/custom_d101_ff-50_wolverine_fanfare-gold-speckle-refract_40-50_k9x2a.webp</VaultThumbPath>
    <SourceFilename>Fanfare Wolverine 40_50.JPG</SourceFilename>
    <SourceSha256>e3b0c442...</SourceSha256>
    <CropDHash>f0e1d2c3b4a59687</CropDHash>
    <Confidence overall="0.96" crop="0.95" set="0.99" subset="0.98" character="0.99" parallel="0.94" serial="0.97" />
    <DuplicateStatus>none</DuplicateStatus>
    <SkipReason></SkipReason>
  </Card>
  <!-- Compact Audit Row for Early-Skipped Duplicate (Zero Gemini Call / Not Cropped) -->
  <Card>
    <Action>skip-sha256</Action>
    <VaultId></VaultId>
    <MatchedVaultId>d3-r5c5</MatchedVaultId>
    <Owner>Kandy</Owner>
    <DisplayId>3</DisplayId>
    <DisplayTitle>Kandy's Chrome Base Character Cards (Numbered Only)</DisplayTitle>
    <VaultFolder>display-3-chrome-hits</VaultFolder>
    <SetAbbreviation>TCM26</SetAbbreviation>
    <SetName>2026 Topps Chrome Marvel</SetName>
    <CardId>#13</CardId>
    <CharacterName>Black Cat</CharacterName>
    <Artist></Artist>
    <Subset>Base Parallel</Subset>
    <Parallel>Purple X-Fractor</Parallel>
    <Serial>72/75</Serial>
    <SerialSafe>72_75</SerialSafe>
    <PrintRun>75</PrintRun>
    <Orientation>portrait</Orientation>
    <Format></Format>
    <PullOdds></PullOdds>
    <ExportFilename></ExportFilename>
    <VaultImagePath></VaultImagePath>
    <VaultThumbPath></VaultThumbPath>
    <SourceFilename>Black Cat 72_75.JPG</SourceFilename>
    <SourceSha256>9f86d081...</SourceSha256>
    <CropDHash></CropDHash>
    <Confidence overall="" crop="" set="" subset="" character="" parallel="" serial="" />
    <DuplicateStatus>exact-file-hash</DuplicateStatus>
    <SkipReason>Exact file already imported for d3-r5c5 (Black Cat #13 72/75)</SkipReason>
  </Card>
</VaultCardImport>
```
*(All XML text values must be properly XML-escaped for `&`, `<`, `>`, `"`, `'`.)*

---

## 11. Verification & Real-Photo Test Plan

Before declaring `V1.24` complete, the builder must verify:
1. **Unit Tests (`node --test scripts/importer.test.mjs`):**
   * Checklist matching across Chrome, Neon, and Sapphire, including `#MM-1` (`D204` vs `D211`), `#TO-01` (`D110` vs `D121`), and `#1–#200` (`D5` vs `D216` vs `D217`).
   * Print-run parallel narrowing (unique denominators resolve deterministically; shared denominators filter strictly).
   * Hope Rainbow auto-routing (`#138 Moon Girl` → `D1`, `#110 Devil Dinosaur` → `D2`, Neon/Sapphire → `D6`) and Kandy `(Numbered Only)` soft review gate (`D3`/`D5`/`D7` unnumbered base cards queue to `⚠️ Needs Review` defaulting to `skip-unnumbered-base` with explicit approve override).
   * Top-level-only folder filtering (`Chrome/card.jpg` included; nested `Chrome/Ace/1353881_front.webp` ignored in both `showDirectoryPicker` and `webkitRelativePath` fallback).
   * All 4 deduplication layers (prefix skip, SHA-256, dHash Hamming ≤ 6, Tiers A–E canonical matching, and within-batch duplicates).
   * Standardized filename generation (`NotKnown`, omitted serial, `CharacterName` sanitization for `Ghost-Spider` / `Thor & Nova` / `SP//dr` / `U.S. Agent`, collision tie-breaking) and XML serialization for both committed cards and compact `skip-*` audit rows (including XML escaping/well-formedness).
   * Worker auth check (`401` missing token, `403` non-push token, `200` cached push token) and payload size limit (`413`).
2. **Real-Photo Visual Regression Checks** (against representative samples from `G:\My Drive\Media & Archive\Pictures\Topps\My Cards\Chrome` and `\Neon`):
   * Penny-sleeved Chrome card on purple mat (`Fanfare Wolverine 40_50.JPG`, `VV-01 Emma Frost.JPG`, `Whilce Portacio Daredevil_Bullseye 04_10.JPG`, `2020_0129_214235_075.JPG`) → zero purple mat & zero sleeve lip visible, perfectly straight corners.
   * Already-cropped scan (`Black Cat 72_75.JPG`, `2020_0129_222309_109.JPG`) → detected as already cropped, zero artwork sliced off.
   * Landscape Neon card (`Neon\2020_0129_221009_105.JPG` `1-UP` Thor & Nova) → kept horizontal `1400×1000`, routed to `D206` `#1UP-9`.
   * Low-contrast dark-foil serial (`Neon\2020_0129_214647_076.JPG` Daredevil `08/10`) → `08/10` clearly legible after local serial enhancement with zero visible box seam.
   * Cross-directory duplicate test → copy an already-imported image into a second folder under a different filename, run import, confirm **Layer 1 / Layer 2 / Layer 3** catches and skips it automatically.
3. **Cloudflare Asset Hygiene & Smoke Checks:**
   * Verify `cf deploy --dry-run` excludes `src/` and `scripts/` from public static assets.
   * Confirm static requests (`/`, `/js/app.js`, `/assets/thumbs/...`) do not invoke the Worker (`runWorkerFirst: ["/api/*"]`), and `POST /api/identify-card` rejects unauthenticated requests with `401`.
   * Confirm zero £ GBP prices or valuation widgets appear anywhere in the Import Studio or main vaults.

---

## 12. Decisions Left to the Builder

* Exact CSS styling, responsive layout, and animation polish for `#import-studio-modal` (matching existing Bubble Pop Light & Dark Vault WCAG AA design tokens).
* Exact OpenCV.js edge-snapping thresholds (Canny/Scharr/Hough/Lab chroma blend weights) and exact serial-boost CLAHE/unsharp tuning parameters, verified visually against the owner's real card photos.
* Exact Cloudflare `cf@1.2.0` configuration packaging (`package.json` devDependency vs plain-object config, verified via `cf deploy --dry-run` and CI workflow updates).
* Exact Gemini prompt phrasing inside `src/worker.js` (incorporating all visual landmarks in §7.2 and strict JSON schema in §7.3).
* Exact `window.VAULT_IMPORT_BRIDGE` method names between `js/app.js` and `js/importer/studio.js`, plus updating `DESIGN.md` `[DOC §...]` cross-references and bumping all 9 version markers across `index.html` (7), `js/app.js` (`APP_VERSION` + header comment), and `DESIGN.md` to `V1.24`.
