# Automated Quarterly & On-Demand Vault Valuations — Design Specification

**Date:** 2026-12-20  
**Target Version:** `V1.22`  
**Repository:** `devkss/kandy-and-hope-marvel-vault` (`https://marvel.biddyboo.co.uk`)  
**Status:** Ready for owner approval (builder-reviewed)

---

## 1. Intent & Why

Kandy & Hope's Marvel Card Vault currently tracks **420 owned cards** (heading toward ~900+ cards as another ~500 cards are added). Today, newly added cards in `js/custom-cards.json` automatically appear in **All Collected Cards — Ranked by Estimated Value**, but sit at **£0** unless the owner manually researches and enters values during card entry. As of 2026-12-20, **240 of 420 owned cards are unpriced (£0)**—all 69 custom-added cards plus 171 base/insert cards marked as collected via `js/collection-status.json`. In addition, the valuation audit date and FX rate banner (`26 Nov 2026 · £0.763 / $1 USD`) are hardcoded in `index.html`.

The owner wants market estimates accurate enough for **selling and insurance tracking** (grounded in real eBay UK/US and PriceCharting sold sales) without slowing down card entry:
1. Automated **quarterly** market re-valuations (every 3 months) updating GBP estimates with a live USD→GBP exchange rate.
2. An **on-demand manual trigger** directly inside the **Estimated Values** tab when the browser is GitHub-connected (`.gh-only`), so newly added cards can be priced on demand without waiting 3 months.
3. Powered by the owner's **Gemini API key** (`Tier 1`, already stored in GitHub Secret `GEMINI_API_KEY`) with **Google Search grounding**, structured cleanly so a future **local LLM + web-search provider** can plug into the same valuation runner later.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
* **Real sold-comp grounding:** Use Gemini (`gemini-3.8-flash`) with native Google Search grounding (`google_search`) and strict JSON structured output (`responseSchema`) to look up live PriceCharting and eBay UK/US completed/sold comps, converting USD comps via a live USD→GBP FX rate.
* **Honest provenance for insurance & selling:** Store per-card valuation basis (`verified-comp`, `tier-comp`, `estimated`), short comp summary note, source name (`sourceTitle`), and last-updated timestamp. Provide 1-click live comp check links (**eBay UK Sold**, **PriceCharting**, **130point**) inside the Estimated Values Card Inspector and £50+ info popup.
* **Informed £50+ valuation summary popup:** For any owned card with a Mid estimate of **£50 or over**, generate an informed valuation rationale + comparable highlights explaining what drives the estimate, viewable via a dedicated **ⓘ Info** popup (with a 1-click **Copy Summary for eBay / Buyer** button) from the Estimated Values ranked table and Values-context Card Modal.
* **Non-destructive overlay architecture:** Persist automated estimates in a dedicated `js/valuations.json` file (`Cache-Control: no-store`) without touching `js/data.js` or `js/custom-cards.json`.
* **Manual override safety:** Hand-edited GBP values in `js/collection-status.json` always take priority over automated estimates and are never overwritten by the agent. Legacy zero-valued status entries (`valLow: 0, valHigh: 0` without explicit manual flag) do **not** block automated estimates.
* **Hands-free quarterly runs + in-app manual trigger:** GitHub Actions runs every 3 months automatically and can be dispatched directly from the Estimated Values tab (`.gh-only`) in two modes: **Price Unpriced Cards** (fast) or **Full Market Re-Audit**. After committing `js/valuations.json`, the workflow deploys directly to Cloudflare so `marvel.biddyboo.co.uk` reflects new values immediately.
* **Zero-build, low-cost scaling:** Zero `npm` dependencies in the valuation script (Node 24 native `fetch`), tiered batching to stay well inside Gemini's 5,000 free monthly Search grounding queries and 1,500 RPD cap even at 1,000+ owned cards.
* **Strict money-free separation:** No £ GBP prices, valuation badges, or comp links may ever appear outside the **Estimated Values** tab (and Card Modal opened from that tab).

### Non-Goals
* Real-time intraday price streaming or live auction bidding alerts.
* Paying for PriceCharting Legendary (US$49.99/mo) or third-party eBay sold proxy APIs.
* Shipping or storing `GEMINI_API_KEY` in client-side browser code or `localStorage`.
* Automated eBay listing generation or automatic insurance policy PDF export.
* Rewriting `js/data.js` or `js/custom-cards.json` during valuation runs.

### Anti-Goals (Failure Conditions)
* Presenting hallucinated/ungrounded numbers as verified sold comps.
* Overwriting or losing the owner's hand-edited GBP values.
* Allowing the 171 existing `valLow: 0, valHigh: 0` records in `js/collection-status.json` to mask `js/valuations.json` values.
* Committing `js/valuations.json` with `GITHUB_TOKEN` and failing to deploy live (GitHub Actions suppresses chained `on: push` workflows triggered by `GITHUB_TOKEN`).
* Leaking `scripts/revalue-vault.mjs` onto Cloudflare Static Assets.
* Overwriting a valid previous valuation with `£0` when a single API batch fails.

---

## 3. Constraints

1. **Zero-build static hosting:** The live site is served from Cloudflare Workers Static Assets (`marvel.biddyboo.co.uk`). All backend/agent work must execute in GitHub Actions (or locally via CLI), committing static JSON back to `main`.
2. **Secrets & auth:**
   * `GEMINI_API_KEY`, `CLOUDFLARE_API_TOKEN`, and `CLOUDFLARE_ACCOUNT_ID` are stored in GitHub Actions Repository Secrets (verified present).
   * The browser's existing Fine-Grained GitHub PAT in `localStorage` currently has `Contents: Read and write`. Dispatching and polling a GitHub Actions workflow from the browser requires adding **`Actions: Read and write`** to that PAT. If the user's token lacks `Actions` permission (`HTTP 403`), the UI must degrade gracefully with instructions and a direct link to trigger the workflow on GitHub.
3. **API limits & compatibility:**
   * Official eBay sold APIs are unavailable to individual developers (Finding API shut down Feb 2025; Browse API is active listings only; Marketplace Insights is enterprise-gated).
   * Gemini Tier 1 provides 5,000 free Google Search grounding queries/month with a default cap of 1,500 search requests/day (RPD). `gemini-3.8-flash` supports combining `tools: [{ google_search: {} }]` with `responseMimeType: "application/json"` and `responseSchema` in one call.
4. **Cloudflare asset hygiene:**
   * Add `scripts` to `.assetsignore` so `scripts/` is never deployed publicly.
   * Add `scripts/**` to `paths-ignore` in `.github/workflows/deploy-cloudflare.yml`.
   * Add `/js/valuations.json` with `Cache-Control: no-store` to `_headers`.
5. **Concurrent edits:** While a 2–4 minute GitHub Action valuation run executes, the owner might add a card via the app. The workflow must `git pull --rebase origin main` before pushing `js/valuations.json` (since only `js/valuations.json` is touched, rebase against `custom-cards.json` / `collection-status.json` commits will be clean).

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **A. Gemini + Google Search Grounding in GitHub Actions + In-App Button** | Node 24 script (`scripts/revalue-vault.mjs`) calls `gemini-3.8-flash` with `google_search` grounding & strict JSON schema, writes `js/valuations.json`, runs quarterly & on-demand from the Estimated Values tab, deploys to Cloudflare. Pluggable provider interface for future local LLM. | Near-zero cost (~£0.02–£0.10/run tokens; 5,000 free grounding queries/mo), works from phone/PC via live site, real cited comps + transparent estimate labels for 0-sale `/5`s & ACE UK slabs. | **Selected by owner** |
| **B. Paid Pricing API (PriceCharting Legendary / eBay Sold Proxy)** | Same overlay & workflow, replacing Gemini search with PriceCharting's REST API (~US$49.99/mo) or third-party eBay sold APIs (~US$20–$40/mo). | Clean raw history, but £20–£40/mo for 4 runs/year is poor value and still lacks ACE UK slabs and zero-sale `/5`–`/10` parallels. | Rejected |
| **C. Local-Only Runner (PC Schedule / Local LLM)** | Same `js/valuations.json` overlay, run only on the owner's PC with a local model + search tool and pushed to GitHub. | Zero cloud secrets/billing, but cannot be triggered from the live website on mobile/away from home without exposing a tunnel. | Rejected (kept as optional local CLI mode inside Approach A) |

---

## 5. System Architecture & Data Design

### 5.1 New Overlay File: `js/valuations.json`
Loaded on boot alongside `collection-status.json` and `custom-cards.json` (`fetch('js/valuations.json?v=' + Date.now(), { cache: 'no-store' })`), gracefully ignored if missing or offline (`404`/network error).

```json
{
  "version": 1,
  "asOfDate": "2026-12-20",
  "updatedAt": 1797792000000,
  "fxRateUsdToGbp": 0.785,
  "fxSource": "Frankfurter (ECB)",
  "provider": "gemini",
  "model": "gemini-3.8-flash",
  "lastRunMode": "unpriced",
  "stats": {
    "ownedTotal": 420,
    "evaluated": 240,
    "verifiedComps": 74,
    "tierComps": 148,
    "estimated": 18,
    "failed": 0
  },
  "cards": {
    "custom-5-19-daredevil-black-sparkle": {
      "low": 140,
      "high": 210,
      "basis": "verified-comp",
      "note": "2026 Neon /10 Black Sparkle comps ($180-$265 USD)",
      "sourceTitle": "PriceCharting · eBay Sold",
      "rationale": "Based on recent 2026 Topps Neon Marvel /10 Black Sparkle sales ($180-$265 USD, converted at £0.785/$1). Daredevil is a top-tier character with Hobby-exclusive 1:625 pull odds, supporting a £140-£210 raw range in One-Touch condition.",
      "comps": [
        "2026 Neon Marvel /10 Black Sparkle (key heroes, raw): $180-$265 USD"
      ],
      "updatedAt": 1797792000000
    }
  }
}
```

* **`basis` values:**
  * `"verified-comp"` — Direct recent sold comp(s) found for this exact card/parallel (and grade if slabbed).
  * `"tier-comp"` — Derived from same-set / same-parallel / same-character-tier sold comps (or PSA→ACE / raw→slab multiplier).
  * `"estimated"` — Scarce card with no direct comp found; conservative collector estimate.
* **No expiring `sourceUrl` stored *(architect call)*:** Gemini's `groundingChunks[].web.uri` returns temporary `vertexaisearch.cloud.google.com` redirect links that expire after a few days and don't map cleanly 1:1 in multi-card batches. Rather than storing dead links in a 90-day static JSON (or unwrapping redirects against Grounding ToS), we store `sourceTitle` (derived from verified grounding chunk domains/titles, e.g. `"PriceCharting · eBay Sold"`), concise `note`, and provide always-fresh 1-click **eBay UK Sold**, **PriceCharting**, and **130point** search links in the UI.
* **£50+ `rationale` & `comps` fields:** Populated for every card whose Mid estimate (`Math.round((low + high) / 2)`) is `>= £50`. `rationale` is a crisp 2–4 sentence buyer/insurance-ready explanation (referencing comparable sales, rarity/print-run, character tier, grade/slab or bookend/alpha premium, and FX basis); `comps` is an optional list of 1–3 concise comparable sale strings. Cards under £50 omit `rationale`/`comps` to keep `js/valuations.json` compact.
* **Compact JSON formatting:** Written compactly (single-line JSON + trailing newline) so 1,000 cards stays ~140–200 KB raw (~30–40 KB compressed).

### 5.2 Valuation Precedence & Manual Override Protection (`js/app.js`)
Update `getCardValBounds(c)` and add `getCardValMeta(c)` with this strict resolution order:

1. **Missing card (`isCardMissing(c)`):** `{ low: 0, high: 0, source: 'missing' }`.
2. **Explicit manual override in `js/collection-status.json`:** Applies if `ov.valManual === true` **OR** (backwards compatibility for legacy entries) `(ov.valLow || 0) > 0 || (ov.valHigh || 0) > 0`.
   * *Critical bug prevention:* Existing entries in `collection-status.json` with `valLow: 0, valHigh: 0` and no `valManual` flag (all 171 current entries!) fall through to Step 3 so automated valuations populate them.
   * **Direct editing on already-owned cards *(architect call)*:** In `#card-modal` when opened from the Estimated Values tab (`currentModalShowValue === true`), expose an **"✏️ Edit Value"** toggle button directly on owned cards (no need to toggle Missing→Collected) with separate **Est. Low (£)** and **Est. High (£)** inputs (matching Add Card Studio and the Low/Mid/High dashboard; entering equal numbers works as a flat value).
   * **Dirty-checked `valManual` flag *(architect call)*:** `applyPendingCardStatus()` only sets `valManual: true` and `valUpdatedAt: Date.now()` when the owner actually modifies the Low or High £ inputs in Estimated Values context—serial-only edits never accidentally lock a card's £ valuation.
   * **Reset to Auto Estimate *(architect call)*:** When `ov.valManual === true` and a `js/valuations.json` entry exists, show a **"↺ Reset to Auto Estimate"** button inside the status editor that clears `valManual` and stages the reset for the existing **Save Status to GitHub / Save Locally** buttons (preserving offline support & drift tracking).
3. **Automated valuation overlay (`state.valuations.cards[c.id]`):** If present and `(v.low > 0 || v.high > 0)`, returns `{ low: v.low, high: v.high, source: 'agent', basis: v.basis, note: v.note, sourceTitle: v.sourceTitle, rationale: v.rationale, comps: v.comps, updatedAt: v.updatedAt }`.
4. **Base catalog & Add Card starting estimate (`js/data.js` / `js/custom-cards.json`):** Returns `{ low: c.valLow || 0, high: c.valHigh || 0, source: (c.valLow || c.valHigh) ? 'base' : 'unpriced' }`.
   * **Owner decision on ➕ Add Card values (Option 1):** Non-zero Low/High £ values typed when adding a card in **➕ Add Card** stay in `js/custom-cards.json` as **temporary starting estimates**—skipped by quick `unpriced` runs (since already >£0) and refreshed automatically by quarterly `full` market re-audits so selling/insurance values stay current. Only values explicitly edited in the Estimated Values Card Modal lock via `valManual: true`.

**Drift detection & export compatibility:**
* `computeLocalGitHubDrift()` continues comparing `collection-status.json` and `custom-cards.json` only (since `valuations.json` is server-authored).
* `buildExportTableData()` automatically picks up `js/valuations.json` via `getCardValBounds(c)`.

---

## 6. Valuation Engine (`scripts/revalue-vault.mjs`)

Pure Node 24 ESM script with **zero external dependencies**.

### 6.1 Inputs & CLI Interface
* Reads `js/data.js` (loaded cleanly in a sandboxed `vm` context, matching existing repo tooling), `js/custom-cards.json`, `js/collection-status.json`, and existing `js/valuations.json` (if present).
* CLI arguments:
  * `--mode=unpriced|full|stale` —
    * `unpriced`: owned cards whose current effective value (across manual, `valuations.json`, and `data.js`) is `£0`.
    * `full`: all owned cards except manually locked overrides (`valManual === true` or legacy non-zero manual override).
    * `stale`: `unpriced` cards plus cards whose `valuations.json` timestamp is older than 90 days.
  * `--provider=gemini|local` (default `gemini`).
  * `--model=<id>` (default `process.env.GEMINI_MODEL || 'gemini-3.8-flash'`).
  * `--max-cards=<int>` (optional cap for testing / rate-budget safety).
  * `--dry-run` (computes & logs results without modifying `js/valuations.json`).

### 6.2 Live FX Lookup
1. Primary: `https://api.frankfurter.dev/v1/latest?base=USD&symbols=GBP` (ECB reference rate, free, no API key).
2. Fallback: `https://open.er-api.com/v6/latest/USD`.
3. Offline fallback: previous `valuations.json.fxRateUsdToGbp`, else `0.78`.

### 6.3 Tiered Batching Strategy (Accuracy + Budget Protection)
Owned target cards are split into two tiers to maximize comp accuracy on valuable hits while keeping search query counts well under Gemini's 1,500 RPD / 5,000 monthly free grounding quota:

* **Tier 1 — High-Value / Priority Hits (batch size 1–3 cards, grouped by character/set):**
  * Criteria: Graded slabs (`grade` non-null), Autographs, Case Hits, `printRun <= 50`, or Hope's Moon Girl / Devil Dinosaur rainbow cards with `printRun <= 99`.
  * Grounded individually or in tiny 2–3 card groups so Gemini performs focused PriceCharting & eBay sold queries for each key card.
  * Explicit grading rules in prompt: for **ACE 10** slabs without direct ACE sold comps, derive conservatively from PSA 10 / raw comps (ACE UK 10 typically ~70–85% of PSA 10 or ~2.0–2.5× raw; ACE 9 ≈ 1.1–1.3× raw) and mark `basis: "tier-comp"` with an explicit note.
* **Tier 2 — Standard Parallels & Inserts (batch size 10–15 cards, grouped by `set` + `subset`):**
  * Criteria: Remaining unnumbered inserts and higher-numbered parallels (`/75`–`/399`).
  * Grounded per set/subset batch against live PriceCharting/eBay comps for that subset & parallel tier, differentiating major characters (Spider-Man, Wolverine, Venom, Deadpool, Gambit, Moon Girl, etc.) from minor characters.
* **£50+ Rationale Guarantee Pass:** Any Tier 1 card whose returned Mid estimate is `>= £50` includes a rich `rationale` + `comps[]` right in the response. If any Tier 2 card unexpectedly lands at `mid >= £50` without a full `rationale`, the script automatically promotes it to a follow-up Tier 1 detail lookup so **every single `>= £50` agent-valued card** has a complete, buyer-ready explanation.

**Estimated query footprint:**
* Pricing 20 newly added cards (`unpriced` mode): ~4–10 API calls (~15–40 search queries, ~20–45s).
* Current 240 unpriced cards (`unpriced` mode): ~30–45 API calls (~100–200 search queries, ~2–3 min).
* Full 420-card quarterly audit (`full` mode): ~60–90 API calls (~200–350 search queries, ~3–5 min).
* Future 900-card quarterly audit: ~110–160 API calls (~400–700 search queries) — still well below the 1,500 RPD cap and 5,000/month free allowance.

### 6.4 Provider Abstraction (Future Local Model Support)
The script defines a clean provider interface:
```js
// estimateBatch({ cards, tier, fxRateUsdToGbp }) -> Array<{ id, low, high, basis, note, sourceTitle?, rationale?, comps? }>
```
* **`gemini` provider (built now):** Calls Gemini REST `generateContent` on `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent` with `tools: [{ google_search: {} }]`, `responseMimeType: "application/json"`, and strict `responseSchema`. Summarizes returned grounding chunk domains/titles into `sourceTitle`.
* **`local` provider (scaffolded interface, CLI-ready):** Calls an OpenAI-compatible chat completions endpoint (`LOCAL_LLM_URL`, default `http://localhost:11434/v1/chat/completions`, `LOCAL_LLM_MODEL`) with optional pre-fetched web search snippets if `SEARCH_API_URL` / `TAVILY_API_KEY` is configured; warns loudly and tags output `basis: "estimated"` if run without a live search source.

### 6.5 Resilience, Sanity Checks & Non-Destructive Merging
* **Throttle & retry:** Inter-request pacing (~1.2s delay between calls) plus exponential backoff on HTTP `429` / `500` / `503` (up to 3 retries).
* **Sanity bounds:**
  * Coerce `low = Math.max(1, Math.round(low))`, `high = Math.max(low, Math.round(high))`.
  * Reject obviously corrupt spikes (`high > 15000` unless `printRun === 1` or Superfractor; `high > low * 8` when `low >= 10`) — retry once on rejection, otherwise keep prior value (if any) and record in `stats.failed`.
* **Preserve untouched entries:** Start from existing `valuations.json.cards`, update only cards that succeeded in this run, and prune card IDs that no longer exist in `data.js` + `custom-cards.json`. Never zero out a previously valued card on batch failure.

---

## 7. GitHub Actions Workflow (`.github/workflows/revalue-vault.yml`)

* **Triggers:**
  * `schedule`: `cron: '0 6 1 1,4,7,10 *'` (06:00 UTC on 1 Jan, 1 Apr, 1 Jul, 1 Oct — quarterly).
  * `workflow_dispatch`:
    * `mode` (`choice`: `unpriced`, `full`, `stale`; default `unpriced`).
    * `max_cards` (`string`, optional; blank = all matching cards).
  * Default mode when triggered by `schedule`: `full`.
* **Concurrency:** `group: revalue-vault`, `cancel-in-progress: false`.
* **Timeout:** `timeout-minutes: 20`.
* **Permissions:** `contents: write`.
* **Steps:**
  1. `actions/checkout@v6`
  2. `actions/setup-node@v6` (`node-version: "24"`)
  3. Run `node scripts/revalue-vault.mjs` with `GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}`, mode & optional `max_cards`.
  4. Check for changes in `js/valuations.json`. If changed:
     * Configure `github-actions[bot]` git user.
     * `git add js/valuations.json` and commit (`chore(valuations): update market estimates (${MODE}, ${DATE})`).
     * `git pull --rebase origin main` then `git push origin main`.
     * **Direct Cloudflare deploy step:** `npx -y cf@1.2.0 deploy .` with `CLOUDFLARE_API_TOKEN` & `CLOUDFLARE_ACCOUNT_ID` (required because `GITHUB_TOKEN` pushes do not trigger `deploy-cloudflare.yml`).
  5. Write a concise Markdown summary to `$GITHUB_STEP_SUMMARY` (mode, FX rate, cards priced, verified vs tier vs estimated counts, failed count, combined GBP delta).

---

## 8. Frontend UX (Estimated Values Tab Only)

### 8.1 Dynamic Audit Strip & Owner Trigger Bar (`#panel-values`)
* **Dynamic audit metadata** (visible to all visitors on Estimated Values tab):
  * Replaces the hardcoded `"26 Nov 2026"` text with live metadata from `js/valuations.json`: last audit date, USD→GBP FX rate, and counts (e.g., `Audited 20 Dec 2026 · FX £0.785 / $1 USD · Gemini Search Grounding · 420 priced`). Falls back to base catalog note if `valuations.json` hasn't been generated yet.
* **Owner-only Valuation Agent Bar** (`.gh-only`, shown only when GitHub-connected):
  * **`⚡ Price Unpriced Cards (N)`** — dispatches `revalue-vault.yml` with `mode: "unpriced"` (disabled with helpful label when `N === 0`).
  * **`🔄 Full Market Re-Audit`** — confirms via `confirm()` (noting ~2–5 min runtime) and dispatches `revalue-vault.yml` with `mode: "full"`.
  * **Live Run Status Banner (`aria-live="polite"`):**
    * Calls `POST https://api.github.com/repos/{owner}/{repo}/actions/workflows/revalue-vault.yml/dispatches` with `{ ref: branch, inputs: { mode } }`.
    * On `204 No Content`, polls `GET .../actions/workflows/revalue-vault.yml/runs?branch={branch}&per_page=1` every 10 seconds (identifying the run created after dispatch timestamp) showing `⏳ Queued` → `⚙️ Running valuation agent…` (with a clickable **View Log ↗** link to `html_url`).
    * When `status === "completed"` and `conclusion === "success"`, re-fetches `js/valuations.json?v=${Date.now()}`, re-renders `renderValuesTab()`, and shows a toast with updated total! Stops polling on completion, failure, or 15-minute client timeout (also cleans up timer on `beforeunload`).
    * On `403` / `404` during dispatch: displays clear inline guidance explaining how to add **Actions: Read and write** to the Fine-Grained GitHub PAT, plus a direct link to `https://github.com/{owner}/{repo}/actions/workflows/revalue-vault.yml` so the owner can still click **Run workflow** in 1 tap.

### 8.2 Provenance Badges, £50+ Summary Info Popup & 1-Click Comp Verification (Values Context Only)
* **Ranked Valuation Table (`#val-ranked-tbody`):**
  * Shows a tiny, unobtrusive basis tag next to the card subtitle or Mid value (`✓ Comp`, `≈ Tier`, `~ Est.`, `✎ Manual`) with a tooltip containing the comp note and audit date.
  * **£50+ Info Trigger:** For any row where `mid >= 50`, renders a compact **`ⓘ Info`** button right beside the Mid price (`e.stopPropagation()` so clicking it opens `#val-info-modal` directly without opening `#card-modal`; keyboard accessible via `Enter`/`Space`).
* **Valuation Summary Info Popup (`#val-info-modal` — Modal 7, Values Tab Only):**
  * Managed by the existing shared `openModalDialog`/`closeModalDialog` accessibility helper (focus trap, scroll lock, topmost-only `Escape`, focus restore).
  * Displays:
    1. Card header: character, set, card #, parallel, serial, and grade badge (if slabbed).
    2. **Low / Mid / High GBP** summary strip + basis badge (`✓ Verified Comp` / `≈ Tier Comp` / `~ Estimate` / `✎ Manual Override`) + audit date & FX rate.
    3. **"What This Estimate Is Based On"** section: renders `rationale` (2–4 informed sentences explaining market comps, print run/rarity, character demand, and slab/parallel multipliers) + bulleted `comps` highlights when present. For `>= £50` base-catalog cards not yet re-audited by the agent (or manual overrides), shows a clean factual fallback breakdown (set, print run, slab/bookend attributes, and source note) so the popup is always informative.
    4. **📋 Copy Summary for eBay / Buyer** button: copies a clean, buyer-ready plain-text breakdown (card specs, Low/Mid/High GBP range, valuation rationale, and audit date) to the clipboard with toast confirmation.
    5. **Check Live Comps** verification links (**eBay UK Sold ↗**, **PriceCharting ↗**, **130point ↗**) pre-filled with the card's exact search terms (`rel="noopener noreferrer"`).
* **Card Inspector Modal (`#card-modal` — ONLY when `currentModalShowValue === true`):**
  * Adds a compact **Market Valuation Source** row showing basis badge, audit date, `sourceTitle`, comp `note`, and—when `mid >= 50`—a **"ⓘ Full Valuation Breakdown"** button that stacks `#val-info-modal` cleanly on top (Escape closes only the top modal!).
  * Adds **"✏️ Edit Value"** button on already-owned cards revealing separate **Est. Low (£)** and **Est. High (£)** inputs, plus **"↺ Reset to Auto Estimate"** when `valManual === true` and an automated estimate exists.
  * Adds the compact **Check Live Comps** link row (**eBay UK Sold ↗**, **PriceCharting ↗**, **130point ↗**).
* **Strict Money-Free Isolation:** Zero £ values, basis tags, comp links, or `ⓘ` valuation popups ever appear on Hope's, Chrome, Neon, Sapphire, Explorer, or Sets tabs.

---

## 9. Decisions Left to the Builder

* Exact CSS class names and visual styling for the owner trigger bar, status pill, basis tags, and live-comp link chips (matching existing Light/Dark WCAG AA tokens from `V1.21`).
* Exact Gemini prompt wording, JSON schema property descriptions, and character-tier hints inside `scripts/revalue-vault.mjs`.
* Exact retry backoff timings, batch-size tuning within the 1–3 (Tier 1) and 10–15 (Tier 2) bounds, and client-side polling interval/abort cleanup details.
* Whether to include an optional extra `Valuation Basis` column in the CSV/TSV spreadsheet export (preserving all existing 21 columns and order).
