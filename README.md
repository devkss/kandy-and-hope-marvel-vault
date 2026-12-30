# Kandy & Hope's Marvel Card Vault (`V1.24`)

Interactive collector showcase, inventory manager, AI Card Auto-Import Studio, and market valuation dashboard for **Kandy** and **Hope**, tracking **2026 Topps Chrome Marvel Comics**, **2026 Topps Neon Marvel**, and **2026 Topps Chrome Sapphire Marvel Comics** across a **1,142-card master catalog**.

- **Live Site:** `https://marvel.biddyboo.co.uk/` *(legacy `www.biddyboo.co.uk/kandy-and-hope-marvel-vault/*` 301-redirects here)*
- **Hosting:** Cloudflare Workers Static Assets + Worker API proxy (`marvel-vault`), auto-deployed via GitHub Actions
- **Code-Level Architecture Guide:** See [DESIGN.md](DESIGN.md) (cross-referenced inline with `[DOC §X.Y]` tags)

## Key Features
- **7 Dedicated Views:** Hope's Rainbow Room (Moon Girl `#138`, Devil Dinosaur `#110`, collapsible character bios, bonus hits), Kandy's Chrome / Neon / Sapphire Vaults, global Vault Explorer, Sets/Checklists & Pull-Odds tab, and an isolated **Estimated Values** tab (keeps main vaults money-free and kid-friendly for Hope).
- **Card Auto-Import Studio (`src/worker.js`):** Cloudflare Worker endpoint (`POST /api/identify-card`) proxying Gemini Vision using Worker secret `GEMINI_API_KEY` to identify card photos and batch-import cards directly into the vault.
- **GitHub Direct Upload Sync:** Owner pastes a Fine-Grained GitHub PAT (`Contents: Read and write` on `kandy-and-hope-marvel-vault` only, stored strictly in browser `localStorage`) to commit photo uploads, status overrides (`js/collection-status.json`), and custom cards (`js/custom-cards.json`) straight to `main` while visitors stay read-only.
- **Automated Market Valuations (`scripts/revalue-vault.mjs`):** Quarterly GitHub Actions workflow (`revalue-vault.yml`, plus manual `workflow_dispatch` modes: `unpriced`, `high-value`, `full`, `stale`, `single`) updates `js/valuations.json` using Gemini Search-grounded estimates and redeploys to Cloudflare.

## Repository Layout
```text
kandy-and-hope-marvel-vault/
├── index.html                        # Single-page app shell (7 panels, 8 modals)
├── css/styles.css                    # Dual theme (Bubble Pop / Dark Vault) & 3D foil styles
├── js/
│   ├── data.js                       # Master card catalog (DISPLAYS, SETS, ODDS, CHASES, CARDS)
│   ├── checklist-ref.json            # Lazy-loaded official 1–200 checklists & parallel catalog
│   ├── bios.js                       # Collapsible Moon Girl & Devil Dinosaur character bios
│   ├── app.js                        # Core SPA engine, GitHub Sync, IndexedDB & Import bridge
│   ├── collection-status.json        # Live owned/missing & serial overlay
│   ├── custom-cards.json             # Batch-imported / custom cards overlay
│   └── valuations.json               # Automated GBP Low/Mid/High market estimates
├── src/worker.js                     # Cloudflare Worker API proxy (Gemini Vision card ID)
├── scripts/                          # Build output packager, revaluation engine & Node unit tests
├── assets/                           # Card photos/SVGs & hero photos
├── .github/workflows/                # deploy-cloudflare.yml & revalue-vault.yml
├── cloudflare.config.ts              # Cloudflare Worker config (marvel-vault)
├── DESIGN.md                         # Full code-level architecture & maintenance guide
└── docs/superpowers/                 # Automated Valuations & Card Auto-Import Studio specs/plans
```

## Testing & Deployment
```powershell
# Run unit tests (valuations, frontend valuation helpers, importer)
node --test scripts/*.test.mjs

# Build Cloudflare prebuilt output & deploy locally (normally handled by GitHub Actions on push to main)
node scripts/build-cf-output.mjs
cf.cmd deploy --prebuilt
```

- **GitHub Actions Secrets Required:** `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GEMINI_API_KEY`.
- **Important:** Do **not** rename the `kandy-and-hope-marvel-vault` repository—the in-browser GitHub Sync feature targets `devkss/kandy-and-hope-marvel-vault`.
