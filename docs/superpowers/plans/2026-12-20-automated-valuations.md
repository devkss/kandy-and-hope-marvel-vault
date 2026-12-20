# Automated Quarterly & On-Demand Vault Valuations (`V1.22`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a quarterly and on-demand Gemini Search-grounded valuation agent (`scripts/revalue-vault.mjs` + `.github/workflows/revalue-vault.yml`) feeding a `js/valuations.json` overlay, paired with Estimated Values tab trigger controls, direct Low/High manual overrides, live comp links, and a buyer-ready `£50+` valuation summary popup (`#val-info-modal`).

**Architecture:** A zero-dependency Node 24 ESM script computes live-FX-converted GBP estimates in two accuracy/budget tiers via `gemini-3.8-flash` with native `google_search` grounding and strict JSON `responseSchema`, commits compact `js/valuations.json` on a quarterly schedule or manual `workflow_dispatch`, and deploys directly to Cloudflare Static Assets. The browser SPA fetches `js/valuations.json` (`cache: 'no-store'`), resolves card values through a 4-tier precedence chain that protects explicit manual edits while unlocking 171 legacy zero-valued `collection-status.json` records, and isolates all GBP provenance, `£50+` info popups, and trigger controls strictly to the Estimated Values tab.

**Tech Stack:** Vanilla ES6+ HTML/CSS/JS (zero-build SPA), Node 24 ESM (`fetch`, `node:vm`, `node:test`, `node:assert/strict`), Gemini REST API (`gemini-3.8-flash` + `google_search` grounding + `responseSchema`), Frankfurter ECB FX API, GitHub Actions, Cloudflare Workers Static Assets (`cf@1.2.0`).

**Spec:** [docs/superpowers/specs/2026-12-20-automated-valuations-design.md](../specs/2026-12-20-automated-valuations-design.md)

## Global Constraints

- Zero `npm` runtime dependencies; `scripts/revalue-vault.mjs` uses Node 24 built-ins only.
- `GEMINI_API_KEY` lives exclusively in GitHub Actions Secrets (or local env for CLI runs)—never in browser JS or `localStorage`.
- `js/data.js` and `js/custom-cards.json` are never mutated by valuation runs; all automated prices write solely to `js/valuations.json`.
- `/js/valuations.json` must be served with `Cache-Control: no-store` in `_headers`.
- `scripts/` must be excluded from Cloudflare Static Assets (`.assetsignore`) and `deploy-cloudflare.yml` (`paths-ignore`).
- `revalue-vault.yml` must `git pull --rebase origin main` before pushing and run `npx -y cf@1.2.0 deploy .` directly after push (since `GITHUB_TOKEN` pushes do not trigger `deploy-cloudflare.yml`).
- Strict money-free isolation: zero £ values, basis badges, comp links, or `ⓘ` popups may render outside `#panel-values`, `#val-info-modal`, or `#card-modal` when `currentModalShowValue === true`.
- Version bump `V1.21` → `V1.22` across all 7 checklist spots (`DESIGN.md §9.2`).

## Review Focus

- **Legacy zero-valued `collection-status.json` entries (171 cards):** Cards with `{ missing: false, valLow: 0, valHigh: 0 }` and no `valManual` flag must be selected in `--mode=unpriced` and resolve to `js/valuations.json` rather than staying masked at `£0` *(pinned in Tasks 1 & 3)*.
- **Serial-only edit in Values-context `#card-modal`:** Changing only serial # without editing Low/High £ must not set `valManual: true` or lock out future automated updates *(pinned in Task 3)*.
- **Batch failure or corrupt price spike:** HTTP `429`/`5xx` or extreme outlier responses (`high > 15000` on non-1/1, or `high > low * 8` when `low >= 10`) must retry once, retain any prior valid valuation instead of writing `£0`, and continue remaining batches *(pinned in Task 1)*.
- **Tier 2 card crossing `£50` Mid:** Any Tier 2 card whose returned Mid estimate is `>= £50` without a full `rationale` must automatically run a follow-up Tier 1 detail pass so every `>= £50` agent-priced card has a buyer-ready explanation *(pinned in Task 1)*.
- **Strict money-free isolation & `403` PAT permission handling:** Non-Values tabs and non-Values `#card-modal` must show zero £ UI, and dispatching `revalue-vault.yml` with a PAT lacking `Actions: Read and write` (`HTTP 403`) must show clear fix steps + direct GitHub Actions URL and re-enable the trigger button *(pinned in Task 4)*.

---

## File Map

| File | Action | Responsibility |
| :--- | :---: | :--- |
| `scripts/revalue-vault.mjs` | Create | Zero-dep Node 24 valuation engine (catalog loader, target selector, tiered batcher, FX fetcher, Gemini + local providers, sanity validator, £50+ rationale upgrade pass, non-destructive `js/valuations.json` writer, CLI entrypoint) |
| `scripts/revalue-vault.test.mjs` | Create | `node:test` suite covering all valuation engine logic & Review Focus edge cases |
| `.github/workflows/revalue-vault.yml` | Create | Quarterly cron (`0 6 1 1,4,7,10 *`) + `workflow_dispatch`, commit/rebase/push `js/valuations.json`, direct Cloudflare deploy, `$GITHUB_STEP_SUMMARY` |
| `.assetsignore` | Modify | Exclude `scripts` from Cloudflare Static Assets |
| `.github/workflows/deploy-cloudflare.yml` | Modify | Ignore `scripts/**` on push triggers |
| `_headers` | Modify | Add `/js/valuations.json` `Cache-Control: no-store` |
| `index.html` | Modify | Dynamic `#val-audit-text`, `.gh-only` `#val-agent-bar`, `#card-modal` Low/High £ inputs + Edit/Reset buttons + `#modal-val-meta`, new Modal 7 `#val-info-modal`, `V1.22` bump |
| `js/app.js` | Modify | `loadRemoteValuations()`, 4-tier `getCardValBounds()` & `getCardValMeta()`, Values tab agent dispatcher/poller + `ⓘ Info` buttons, `openValInfoModal()` + buyer copy + live comp links, direct Low/High editing & staged reset, `V1.22` bump |
| `css/styles.css` | Modify | WCAG AA Light/Dark + mobile styles for `#val-agent-bar`, `.val-basis-chip`, `.btn-val-info`, `#val-info-modal`, `#modal-val-meta`, and Low/High edit grid |
| `DESIGN.md` | Modify | Update version to `V1.22` and document `js/valuations.json`, `scripts/revalue-vault.mjs`, `revalue-vault.yml`, and `#val-info-modal` |

---

### Task 1: Valuation Engine (`scripts/revalue-vault.mjs`) & Unit Tests

**Files:**
- Create: `scripts/revalue-vault.mjs`
- Create: `scripts/revalue-vault.test.mjs`

**Interfaces:**
- Consumes: `js/data.js` (`window.VAULT_CARDS`), `js/custom-cards.json` (`{ cards, deletedIds }`), `js/collection-status.json` (`{ [id]: { missing, serial, valLow, valHigh, valManual, updatedAt } }`), optional existing `js/valuations.json`.
- Produces:
  - `loadVaultCatalog(repoRoot: string) -> { cards: Card[], statusMap: Record<string, StatusOverride>, existingValuations: ValuationsFile | null }`
  - `isManualValueLocked(override?: StatusOverride) -> boolean`
  - `selectTargetCards(cards: Card[], statusMap, existingValuations, mode: 'unpriced'|'full'|'stale', nowMs?: number) -> Card[]`
  - `partitionAndBatchCards(cards: Card[]) -> { tier1Batches: Card[][], tier2Batches: Card[][] }`
  - `fetchLiveFxRate(opts?: { fetchImpl, fallbackRate }) -> Promise<{ rate: number, source: string }>`
  - `extractSourceTitle(groundingMetadata?: object) -> string`
  - `validateAndSanitizeEstimate(raw: object, card: Card) -> { ok: boolean, entry?: ValuationEntry, reason?: string }`
  - `createProvider(name: 'gemini'|'local', config: object) -> { estimateBatch({ cards, tier, fxRateUsdToGbp, requireRationale }) }`
  - `mergeValuations(existing: ValuationsFile | null, updates: Record<string, ValuationEntry>, validCardIds: Set<string>, meta: object) -> ValuationsFile`
  - `runRevaluation(options: { repoRoot, mode, providerName, model, maxCards, dryRun, providerOverride, fetchImpl, nowMs }) -> Promise<{ valuations: ValuationsFile, changed: boolean, stats: object }>`

- [ ] **Step 1: Write failing `node:test` suite in `scripts/revalue-vault.test.mjs`**

Write tests covering:
1. `isManualValueLocked`: returns `false` for `{ missing: false, valLow: 0, valHigh: 0 }` (legacy 171 entries), `true` for `{ valManual: true, valLow: 0, valHigh: 0 }`, and `true` for legacy non-zero `{ valLow: 25, valHigh: 40 }`.
2. `selectTargetCards`:
   - `unpriced`: selects owned cards with `£0` effective value (including legacy `valLow: 0` status overrides & unpriced custom cards), skips missing cards, skips cards priced in `existingValuations`, skips custom cards with non-zero starting estimates (Option 1), skips manual-locked cards.
   - `full`: selects all non-missing, non-manual-locked owned cards—INCLUDING custom cards that have non-zero Add Card starting estimates (Option 1)—and skips `valManual: true` cards.
   - `stale`: selects `unpriced` cards plus cards whose `existingValuations.cards[id].updatedAt` is `> 90` days older than `nowMs`.
3. `partitionAndBatchCards`: routes graded slabs, autographs, case hits, `printRun <= 50`, and Hope's `display 1/2` cards with `printRun <= 99` into `tier1Batches` (each length 1–3); routes remaining standard inserts & `/75`–`/399` parallels into `tier2Batches` (each length 1–15, grouped by `set` + `subset`).
4. `validateAndSanitizeEstimate`: rounds positive integers (`low >= 1`, `high >= low`), rejects `high > 15000` on non-1/1 cards, rejects `high > low * 8` when `low >= 10`, strips `rationale`/`comps` on `< £50` Mid cards, preserves `rationale`/`comps` on `>= £50` Mid cards.
5. `extractSourceTitle`: maps Gemini `groundingChunks` domains (`pricecharting.com`, `ebay.co.uk`, `ebay.com`, `130point.com`) into clean deduplicated labels like `"PriceCharting · eBay Sold"`, never outputting `vertexaisearch` URLs.
6. `runRevaluation` (with mocked provider):
   - Promotes any Tier 2 card returning `mid >= 50` without `rationale` to an automatic Tier 1 follow-up call with `requireRationale: true`.
   - Retains existing valid valuation (never writes `£0`) when a mocked batch throws an error or returns an invalid spike, and finishes remaining batches.
   - Prunes card IDs deleted from catalog, updates `stats` accurately, and respects `--dry-run` (does not write file).
7. Real repo read check: `loadVaultCatalog(process.cwd())` loads 1,142+ base+custom cards cleanly without mutating any repo file.

- [ ] **Step 2: Run test suite to verify it fails**

Run: `node --test scripts/revalue-vault.test.mjs`
Expected: FAIL (`ERR_MODULE_NOT_FOUND` for `./revalue-vault.mjs`).

- [ ] **Step 3: Implement `scripts/revalue-vault.mjs`**

Implement all exported functions plus CLI entrypoint:
- `loadVaultCatalog(repoRoot)`: evaluates `js/data.js` inside `vm.runInNewContext({ window: {} })`, merges `js/custom-cards.json` (filtering out `deletedIds`), loads `js/collection-status.json` and optional `js/valuations.json`.
- `fetchLiveFxRate`: queries `https://api.frankfurter.dev/v1/latest?base=USD&symbols=GBP`, falls back to `https://open.er-api.com/v6/latest/USD`, falls back to previous `fxRateUsdToGbp` or `0.78`.
- `createProvider('gemini', cfg)`: calls `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent` with `tools: [{ google_search: {} }]`, `generationConfig: { responseMimeType: 'application/json', responseSchema, temperature: 0.1 }`, inter-request pacing (`1200ms` default, configurable `0` in tests), exponential backoff on `429`/`5xx` (up to 3 attempts), ACE UK slab valuation rules (ACE 10 ≈ 70–85% of PSA 10 / 2.0–2.5× raw; ACE 9 ≈ 1.1–1.3× raw when no direct ACE comp exists), and `rationale` + `comps[]` required whenever `mid >= 50`.
- `createProvider('local', cfg)`: OpenAI-compatible POST to `LOCAL_LLM_URL` (`http://localhost:11434/v1/chat/completions`), optional `TAVILY_API_KEY` snippet pre-fetch, logs warning & tags `basis: 'estimated'` when no search API is configured.
- `runRevaluation`: orchestrates FX fetch, target selection (`maxCards` slicing prioritizing Tier 1 first), Tier 1 & Tier 2 execution, automatic Tier 1 upgrade pass for any Tier 2 card landing at `mid >= 50` lacking `rationale`, one-shot retry on rejected outlier cards, non-destructive `mergeValuations()`, compact JSON write (`JSON.stringify(val) + '\n'`), and GitHub Step Summary output when `process.env.GITHUB_STEP_SUMMARY` is set.

- [ ] **Step 4: Run test suite and verify all tests pass**

Run: `node --test scripts/revalue-vault.test.mjs`
Expected: PASS (all tests green, 0 failures).

- [ ] **Step 5: Verify CLI `--dry-run --mode=unpriced` parsing & syntax**

Run: `node --check scripts/revalue-vault.mjs`
Expected: Exit code `0`.

- [ ] **Step 6: Commit Task 1**

```powershell
git add docs/superpowers/specs/2026-12-20-automated-valuations-design.md docs/superpowers/plans/2026-12-20-automated-valuations.md scripts/revalue-vault.mjs scripts/revalue-vault.test.mjs
git commit -m "feat(valuations): add zero-dep Gemini search-grounded valuation engine and tests"
```

---

### Task 2: GitHub Actions Quarterly/Manual Workflow & Cloudflare Asset Config

**Files:**
- Create: `.github/workflows/revalue-vault.yml`
- Modify: `.assetsignore`
- Modify: `.github/workflows/deploy-cloudflare.yml`
- Modify: `_headers`

**Interfaces:**
- Consumes: `scripts/revalue-vault.mjs` CLI (`--mode`, `--max-cards`), GitHub Secrets `GEMINI_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- Produces: Workflow file at `.github/workflows/revalue-vault.yml` callable via `POST /repos/{owner}/{repo}/actions/workflows/revalue-vault.yml/dispatches` with inputs `{ mode: "unpriced"|"full"|"stale", max_cards?: string }`; `/js/valuations.json` served `no-store`; `scripts/` excluded from Cloudflare bundle.

- [ ] **Step 1: Add `scripts` to `.assetsignore`, `'scripts/**'` to `deploy-cloudflare.yml`, and `/js/valuations.json` (`Cache-Control: no-store`) to `_headers`**

- [ ] **Step 2: Create `.github/workflows/revalue-vault.yml`**

Include:
- `on.schedule`: `cron: '0 6 1 1,4,7,10 *'` (06:00 UTC quarterly on 1 Jan/Apr/Jul/Oct).
- `on.workflow_dispatch`: inputs `mode` (`choice`: `unpriced`, `full`, `stale`; default `unpriced`) and `max_cards` (`string`, optional).
- `permissions: contents: write`, `concurrency: { group: revalue-vault, cancel-in-progress: false }`, `timeout-minutes: 20`.
- Mode resolution: `schedule` runs `full`, `workflow_dispatch` uses `${{ inputs.mode }}`.
- Steps: `actions/checkout@v6`, `actions/setup-node@v6` (`node-version: "24"`), run `node scripts/revalue-vault.mjs`, check `git diff --quiet js/valuations.json` (plus untracked check for first run!), commit as `github-actions[bot]`, `git pull --rebase origin main`, `git push origin main`, and deploy directly via `npx -y cf@1.2.0 deploy .` with `CLOUDFLARE_API_TOKEN` & `CLOUDFLARE_ACCOUNT_ID`.

- [ ] **Step 3: Verify config hygiene & Cloudflare dry-run bundle**

Run:
1. `cf.cmd deploy . --dry-run` — verify exit `0` and confirm `scripts/` is NOT present inside `.cloudflare/output/v1/workers/default/assets`.
2. Check `_headers` contains `/js/valuations.json` + `Cache-Control: no-store`, and `.github/workflows/revalue-vault.yml` parses cleanly with a quick YAML/syntax check.

- [ ] **Step 4: Commit Task 2**

```powershell
git add .github/workflows/revalue-vault.yml .github/workflows/deploy-cloudflare.yml .assetsignore _headers
git commit -m "ci(valuations): add quarterly and manual valuation workflow with Cloudflare deploy"
```

---

### Task 3: Frontend Valuation Overlay Precedence, Direct Value Editing & Live Comp Links

**Files:**
- Create: `js/valuations.json` (initial empty bootstrap `{ "version": 1, "cards": {} }` so zero 404s occur before the first workflow run)
- Modify: `js/app.js` (state, `loadRemoteValuations`, `getCardValBounds`, `getCardValMeta`, `renderModalDetails`, `syncModalStatusUI`, `openCardModal`, `applyPendingCardStatus`, `bootRemoteSync`, event wiring)
- Modify: `index.html` (`#card-modal` Low/High £ inputs, `#modal-edit-val-btn`, `#status-reset-val-btn`, `#modal-val-meta`)
- Test: `scripts/frontend-valuations.test.mjs` (excluded from Cloudflare by `.assetsignore`)

**Interfaces:**
- Consumes: `js/valuations.json` schema produced in Task 1.
- Produces:
  - `state.valuations` (`{ version, asOfDate, updatedAt, fxRateUsdToGbp, fxSource, provider, model, stats, cards } | null`)
  - `loadRemoteValuations(opts?: { skipRender?: boolean }) -> Promise<boolean>`
  - `getCardValMeta(card) -> { low: number, high: number, mid: number, source: 'missing'|'manual'|'agent'|'base'|'unpriced', basis?: string, note?: string, sourceTitle?: string, rationale?: string, comps?: string[], updatedAt?: number, hasAutoEstimate: boolean }`
  - `getCardValBounds(card) -> { low: number, high: number }` (delegating to `getCardValMeta`)
  - `buildCompSearchLinks(card) -> { query: string, ebayUkUrl: string, priceChartingUrl: string, point130Url: string }`

- [ ] **Step 1: Write failing unit test `scripts/frontend-valuations.test.mjs` for precedence & dirty-check logic**

Test against the exact functions in `js/app.js` (or shared helper logic validated against `js/app.js` via `vm` DOM stub):
1. Missing card always resolves to `{ low: 0, high: 0, source: 'missing' }`.
2. Legacy `collection-status.json` entry `{ missing: false, valLow: 0, valHigh: 0 }` (without `valManual`) resolves to `state.valuations.cards[id]` (`source: 'agent'`) instead of `£0`.
3. Custom card with non-zero starting estimate (`valLow: 30, valHigh: 45`) displays `£30–£45` (`source: 'base'`) before `valuations.json` exists, and switches to `valuations.json` once a quarterly `full` audit prices it.
4. Explicit manual override (`valManual: true`) overrides `valuations.json` (`source: 'manual'`), and clearing `valManual` restores `valuations.json` (`source: 'agent'`).
5. Editing only serial # in Values context does NOT set `valManual: true`.
6. `buildCompSearchLinks(card)` encodes set, character, card #, parallel, and grade cleanly for eBay UK Sold (`LH_Sold=1&LH_Complete=1`), PriceCharting, and 130point.

- [ ] **Step 2: Run test to verify failure**

Run: `node --test scripts/frontend-valuations.test.mjs`
Expected: FAIL (new functions/elements not implemented yet).

- [ ] **Step 3: Update `#card-modal` in `index.html` and valuation/modal logic in `js/app.js`**

- In `index.html`:
  - Inside `#modal-status-studio`: add `<button type="button" id="modal-edit-val-btn" class="btn btn-soft" hidden>✏️ Edit Value</button>` next to `#modal-toggle-status-btn`; replace single `#status-value-input` with separate `#status-val-low-input` and `#status-val-high-input` inside `#status-value-field-wrap`; add `<button type="button" id="status-reset-val-btn" class="btn btn-soft" hidden>↺ Reset to Auto Estimate</button>` inside `#status-save-row`.
  - Below `#modal-details`, add `<div id="modal-val-meta" class="modal-val-meta" hidden></div>` (populated ONLY when `currentModalShowValue === true`, hidden otherwise).
- In `js/app.js`:
  - Add `state.valuations = null;` and `loadRemoteValuations(opts)` called inside `bootRemoteSync()` in parallel with `loadRemoteStatusOverrides` and `loadRemoteCustomCards`.
  - Implement `getCardValMeta(card)`, update `getCardValBounds(card)` to use it, and implement `buildCompSearchLinks(card)`.
  - Track `modalInitialValLow` / `modalInitialValHigh` / `pendingValReset` on `openCardModal(card, showValueContext)`:
    - Show `#modal-edit-val-btn` ONLY when `currentModalShowValue && !draftMissing`. Clicking it reveals `#status-edit-fields` & `#status-save-row` directly on already-owned cards.
    - Show `#status-reset-val-btn` ONLY when `currentModalShowValue && ov && (ov.valManual || ov.valLow > 0 || ov.valHigh > 0) && hasAutoEstimate`. Clicking it stages `pendingValReset = true`, refills Low/High inputs with the auto estimate, and prompts to click Save to GitHub / Save Locally.
    - In `applyPendingCardStatus(card)`: if `pendingValReset`, delete `valManual` and store `valLow: 0, valHigh: 0` (or clean override); else only set `valManual: true, valUpdatedAt: Date.now()` when `currentModalShowValue` AND either Low or High changed from `modalInitialValLow`/`modalInitialValHigh` (preserving existing manual lock if already `valManual: true`).
  - Render `#modal-val-meta` ONLY when `currentModalShowValue === true`: basis badge, audit date, `sourceTitle`, `note`, live comp links (**eBay UK Sold ↗**, **PriceCharting ↗**, **130point ↗**), and when `mid >= 50`, a **"ⓘ Full Valuation Breakdown"** button wired to `openValInfoModal(card)`.
  - Ensure `isOverrideMatchingBase()` & `computeLocalGitHubDrift()` respect `valManual` changes cleanly.

- [ ] **Step 4: Run syntax check and tests**

Run: `node --check js/app.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node --test scripts/frontend-valuations.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```powershell
git add index.html js/app.js scripts/frontend-valuations.test.mjs
git commit -m "feat(valuations): add valuations.json overlay precedence, Low/High edit & live comp links"
```

---

### Task 4: Estimated Values Agent Controls, `£50+` Info Popup (`#val-info-modal`), CSS & `V1.22` Bump

**Files:**
- Modify: `index.html` (`#val-audit-strip`, `#val-agent-bar`, `#val-info-modal`, `V1.22` version spots)
- Modify: `js/app.js` (`renderValuesTab`, `dispatchValuationWorkflow`, `pollValuationWorkflowRun`, `openValInfoModal`, `closeValInfoModal`, `copyValuationSummaryForBuyer`, `V1.22` version)
- Modify: `css/styles.css` (new valuation UI styles + Light/Dark AA contrast + mobile responsiveness)
- Modify: `DESIGN.md` (`V1.22` docs update)

**Interfaces:**
- Consumes: `getCardValMeta(card)`, `buildCompSearchLinks(card)`, `loadRemoteValuations()`, `openModalDialog`/`closeModalDialog`, `.github/workflows/revalue-vault.yml` dispatch endpoint.
- Produces:
  - Live dynamic audit banner + `.gh-only` trigger buttons (`#val-run-unpriced-btn`, `#val-run-full-btn`) + status poller (`#val-agent-status`) with graceful `403` PAT instructions + direct GitHub Actions fallback URL.
  - Per-row basis chips + `ⓘ Info` button on every ranked card with `mid >= 50` (using `e.stopPropagation()`).
  - Modal 7 `#val-info-modal` with Low/Mid/High cards, basis + audit date/FX, informed `rationale` + `comps[]` (or structured factual fallback), **📋 Copy Summary for eBay / Buyer**, and live comp links.

- [ ] **Step 1: Add `#val-agent-bar` and `#val-info-modal` to `index.html` and bump version to `V1.22`**

- In `#panel-values`:
  - Add `id="val-header-sub"` to the hardcoded `"26 Nov 2026"` header paragraph and replace the hardcoded audit strip text inside `.val-audit-strip` with `<span id="val-audit-text">...</span>` (both populated dynamically in `renderValuesTab()`).
  - Add `.gh-only` owner bar (`#val-agent-bar`) below `.val-audit-strip` containing:
    - `<button type="button" id="val-run-unpriced-btn" class="btn btn-primary">⚡ Price Unpriced Cards</button>`
    - `<button type="button" id="val-run-full-btn" class="btn btn-soft">🔄 Full Market Re-Audit</button>`
    - `<a id="val-actions-fallback-link" class="btn btn-soft" href="https://github.com/devkss/kandy-and-hope-marvel-vault/actions/workflows/revalue-vault.yml" target="_blank" rel="noopener noreferrer">↗ GitHub Actions</a>`
    - `<div id="val-agent-status" class="upload-status val-agent-status" aria-live="polite"></div>`
- Add Modal 7 (`#val-info-modal`, `role="dialog" aria-modal="true" aria-labelledby="val-info-title"`) right after `#export-modal`:
  - Close button `#val-info-close-btn`, header pill, `#val-info-title`, `#val-info-subtitle`, Low/Mid/High GBP strip (`#val-info-prices`), basis/audit metadata (`#val-info-meta`), rationale box (`#val-info-rationale`), comparable bullets (`#val-info-comps`), action buttons (`#val-info-copy-btn` **📋 Copy Summary for eBay / Buyer** + live comp links container `#val-info-links`).
- Update all 6 version spots in `index.html` from `1.21` / `V1.21` to `1.22` / `V1.22`.

- [ ] **Step 2: Implement `renderValuesTab()` enhancements, workflow dispatcher/poller & `#val-info-modal` in `js/app.js`**

- Bump `APP_VERSION = 'V1.22'`.
- Update `renderValuesTab()`:
  - Populate `#val-audit-text` and header subtitle dynamically from `state.valuations` (showing formatted date, `fxRateUsdToGbp`, provider/model, and verified/tier/estimated counts; falling back cleanly when `state.valuations` is empty).
  - Update `#val-run-unpriced-btn` text with `unpricedCount` (`⚡ Price Unpriced Cards (${unpricedCount})`, disabled when `unpricedCount === 0` or while a run is active).
  - In `buildValRow(c, idx)`:
    - Render a compact basis chip (`✓ Comp`, `≈ Tier`, `~ Est.`, `✎ Manual`) with `title` tooltip from `meta.note`.
    - When `mid >= 50`, render `<button type="button" class="btn-val-info" aria-label="Valuation summary for ...">ⓘ Info</button>` in the Mid column; attach click & Enter/Space handlers calling `e.stopPropagation()` + `openValInfoModal(c)`.
- Implement `dispatchValuationWorkflow(mode)`:
  - Guards on `hasGitHubEditPermissions()`; confirms on `mode === 'full'`.
  - Calls `POST https://api.github.com/repos/${owner}/${repo}/actions/workflows/revalue-vault.yml/dispatches` with `{ ref: branch, inputs: { mode } }`.
  - On `403` / `404`: re-enables buttons immediately and renders clear inline guidance explaining how to enable **Repository permissions → Actions: Read and write** on their Fine-Grained GitHub PAT, plus clickable direct link to run the workflow in GitHub Actions.
  - On `204`: starts `pollValuationWorkflowRun(dispatchedAtMs)` every 10s (up to 15 min, cleared on `beforeunload`) polling `GET .../actions/workflows/revalue-vault.yml/runs?branch=${branch}&per_page=3`, updating `#val-agent-status` with live run status + `View Log ↗` link; upon `completed` + `success`, awaits `loadRemoteValuations({ skipRender: true })`, re-renders `renderValuesTab()`, re-enables buttons, and shows toast!
- Implement `openValInfoModal(card)`, `closeValInfoModal()`, and `copyValuationSummaryForBuyer(card)`:
  - Builds a clean structured fallback rationale when a `>= £50` card doesn't yet have an agent-authored `rationale` (e.g. manual override or base catalog pre-audit).
  - Uses `openModalDialog(modal, closeValInfoModal, closeBtn)` so stacking on top of `#card-modal` works seamlessly (`Escape` closes only `#val-info-modal` and returns focus to `#card-modal`!).
  - Copies formatted plain-text summary (card details, Low/Mid/High GBP range, rationale, comps, audit date) to clipboard with toast confirmation.

- [ ] **Step 3: Add WCAG AA Light/Dark & mobile styles in `css/styles.css` and update `DESIGN.md`**

- Style `.val-agent-bar`, `.val-agent-actions`, `.val-agent-status`, `.val-basis-chip` (`.is-comp`, `.is-tier`, `.is-est`, `.is-manual`), `.btn-val-info`, `.val-info-modal-box`, `.val-info-prices`, `.val-info-rationale`, `.val-info-comps`, `.modal-val-meta`, `.comp-links-row`, `.status-edit-fields-vals` using existing `--emerald-text`, `--purple-text`, `--amber-text`, `--pink-text`, `--surface-soft`, `--border` tokens. Zero `font-weight: 900`, zero duplicate `[hidden]` rules.
- Update `DESIGN.md` version to `V1.22` and document the valuation overlay, script, workflow, and Modal 7 (`#val-info-modal`).

- [ ] **Step 4: Run comprehensive verification script**

Run:
1. `node --check js/app.js`
2. `node --test scripts/revalue-vault.test.mjs scripts/frontend-valuations.test.mjs`
3. Verify zero `font-weight: 900`, balanced CSS braces, single `[hidden]` rule, all 7 `V1.22` version spots updated, zero `£` / `btn-val-info` / `val-info-modal` references in non-Values tab renderers, and `cf.cmd deploy . --dry-run` succeeds cleanly without `scripts/`.

- [ ] **Step 5: Commit Task 4**

```powershell
git add index.html js/app.js css/styles.css DESIGN.md
git commit -m "feat(V1.22): add Estimated Values agent controls, £50+ summary popup & modal Low/High edit"
```

---

### Task 5: Push `V1.22`, Run First Live Gemini Smoke Test & Full Unpriced Run, Verify Live Site

**Files:**
- Remote/generated: `js/valuations.json` (committed by GitHub Action run on `main`)

**Interfaces:**
- Consumes: Pushed `V1.22` branch on `origin/main`, live GitHub Secrets (`GEMINI_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`).
- Produces: Live `js/valuations.json` deployed to `https://marvel.biddyboo.co.uk`, verified end-to-end in a live browser across desktop & mobile.

- [ ] **Step 1: Push `V1.22` to `origin/main` and watch `Deploy to Cloudflare` succeed**

Run: `git push origin main` → `gh run watch <id> --exit-status`.
Expected: `Deploy to Cloudflare` exits `0`.

- [ ] **Step 2: Run live GitHub Actions smoke test (`mode=unpriced`, `max_cards=5`)**

Run: `gh workflow run revalue-vault.yml -f mode=unpriced -f max_cards=5` → `gh run watch <id> --exit-status`.
Expected:
- Workflow exits `0`, prints FX rate & 5 priced cards in summary, commits `js/valuations.json` to `main`, and deploys directly to Cloudflare.
- Pull `origin/main` locally and inspect `js/valuations.json` to confirm real GBP ranges, clean `sourceTitle`, valid JSON, and buyer-ready `rationale` on any `>= £50` card.

- [ ] **Step 3: Trigger full `mode=unpriced` run (all remaining unpriced owned cards)**

Run: `gh workflow run revalue-vault.yml -f mode=unpriced` → `gh run watch <id> --exit-status`.
Expected: Workflow exits `0`, prices all remaining unpriced cards (~235 remaining), commits & deploys `js/valuations.json` live, and `git pull origin main` brings local repo into sync.

- [ ] **Step 4: Live browser verification on `https://marvel.biddyboo.co.uk` (Desktop + Mobile)**

Invoke `browser` subagent (`Model: "flash"`):
1. Verify `V1.22` pill, 0 console errors, 0 4xx/5xx requests.
2. Verify non-Values tabs (`Hope`, `Chrome`, `Neon`) still show **zero £ values**, **zero comp links**, and **zero `ⓘ` buttons**.
3. Open **💷 Estimated Values**:
   - Confirm dynamic audit strip reflects live date, FX rate, and Gemini Search Grounding (no hardcoded `"26 Nov 2026"`).
   - Confirm previously `£0` custom cards (e.g. Daredevil `#19` Black Sparkle `08/10`) now have realistic GBP estimates and rank cleanly!
   - Confirm `unpriced` pill dropped to `0` (hidden) or near-0.
   - Click an **`ⓘ Info`** button on a `>= £50` card → confirm `#val-info-modal` opens (without opening `#card-modal`), shows Low/Mid/High, informed rationale, **Copy Summary for eBay / Buyer**, and eBay UK Sold / PriceCharting / 130point links; `Escape` closes it cleanly.
   - Click a ranked row → confirm `#card-modal` shows `#modal-val-meta`, live comp links, and **"ⓘ Full Valuation Breakdown"** stacking cleanly over `#card-modal`.
4. Test mobile `390×844` on Estimated Values tab + `#val-info-modal` to verify zero horizontal overflow and clean modal layout.
