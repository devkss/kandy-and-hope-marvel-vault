#!/usr/bin/env node
// ============================================================================
// Kandy & Hope's Marvel Card Vault — Automated Market Valuation Engine (V1.22)
// Zero-dependency Node 24+ ESM runner supporting:
//   - Gemini API (`gemini-3.8-flash`) with Google Search Grounding + JSON Schema
//   - Pluggable local OpenAI-compatible LLM provider (optional Tavily search)
// Writes compact `js/valuations.json` overlay without mutating `js/data.js`.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const STALE_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
const VALID_BASIS = new Set(['verified-comp', 'tier-comp', 'estimated']);

const DOMAIN_LABELS = [
  ['pricecharting.com', 'PriceCharting'],
  ['sportscardspro.com', 'SportsCardsPro'],
  ['ebay.co.uk', 'eBay UK'],
  ['ebay.com', 'eBay Sold'],
  ['130point.com', '130point'],
  ['psacard.com', 'PSA'],
  ['cardladder.com', 'Card Ladder'],
  ['goldin.co', 'Goldin'],
  ['pwccmarketplace.com', 'Fanatics/PWCC'],
  ['fanaticscollect.com', 'Fanatics Collect'],
  ['comc.com', 'COMC'],
  ['beckett.com', 'Beckett'],
  ['cardcenteringtool.com', 'CardCenteringTool']
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function readJsonIfExists(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

export function loadVaultCatalog(repoRoot) {
  const dataPath = path.join(repoRoot, 'js', 'data.js');
  const customPath = path.join(repoRoot, 'js', 'custom-cards.json');
  const statusPath = path.join(repoRoot, 'js', 'collection-status.json');
  const valPath = path.join(repoRoot, 'js', 'valuations.json');

  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(dataPath, 'utf8'), sandbox);
  const baseCards = Array.isArray(sandbox.window.VAULT_CARDS) ? sandbox.window.VAULT_CARDS : [];

  const rawCustom = readJsonIfExists(customPath, { cards: [], deletedIds: [] });
  const customCards = Array.isArray(rawCustom) ? rawCustom : (Array.isArray(rawCustom?.cards) ? rawCustom.cards : []);
  const deletedSet = new Set(Array.isArray(rawCustom?.deletedIds) ? rawCustom.deletedIds : []);

  const cards = [
    ...baseCards,
    ...customCards.filter(c => c && c.id && !deletedSet.has(c.id))
  ];
  const statusMap = readJsonIfExists(statusPath, {}) || {};
  const existingValuations = readJsonIfExists(valPath, null);

  return { cards, statusMap, existingValuations };
}

export function isManualValueLocked(override) {
  if (!override || typeof override !== 'object') return false;
  if (override.valManual === true) return true;
  return (Number(override.valLow) > 0) || (Number(override.valHigh) > 0);
}

function isEffectiveMissing(card, statusMap) {
  const ov = statusMap?.[card.id];
  if (ov && typeof ov.missing === 'boolean') return ov.missing;
  return Boolean(card.missing);
}

function getEffectiveSerial(card, statusMap) {
  const ov = statusMap?.[card.id];
  if (ov && typeof ov.serial === 'string' && ov.serial.trim()) return ov.serial.trim();
  return card.serial || (card.printRun ? `/${card.printRun}` : 'Unnumbered');
}

export function selectTargetCards(cards, statusMap = {}, existingValuations = null, mode = 'unpriced', nowMs = Date.now(), options = {}) {
  const existingCards = existingValuations?.cards || {};
  const cardId = String(options?.cardId || '').trim();
  const targets = [];

  if (mode === 'single' || cardId) {
    if (!cardId) return targets;
    for (const card of cards) {
      if (!card || card.id !== cardId) continue;
      if (isEffectiveMissing(card, statusMap)) continue;
      targets.push(card);
      break;
    }
    return targets;
  }

  for (const card of cards) {
    if (!card || !card.id) continue;
    if (isEffectiveMissing(card, statusMap)) continue;
    if (isManualValueLocked(statusMap[card.id])) continue;

    const existingAuto = existingCards[card.id];
    const hasAutoVal = Boolean(existingAuto && ((existingAuto.low || 0) > 0 || (existingAuto.high || 0) > 0));
    const hasCatalogVal = (Number(card.valLow) > 0) || (Number(card.valHigh) > 0);

    if (mode === 'full') {
      targets.push(card);
    } else if (mode === 'high-value') {
      const curLow = hasAutoVal ? Number(existingAuto.low || 0) : (Number(card.valLow) || 0);
      const curHigh = hasAutoVal ? Number(existingAuto.high || 0) : (Number(card.valHigh) || 0);
      const curMid = Math.round((curLow + curHigh) / 2);
      if (curMid >= 50) targets.push(card);
    } else if (mode === 'stale') {
      const isUnpriced = !hasAutoVal && !hasCatalogVal;
      const isStale = hasAutoVal && (!existingAuto.updatedAt || (nowMs - existingAuto.updatedAt) > STALE_DAYS_MS);
      if (isUnpriced || isStale) targets.push(card);
    } else {
      // 'unpriced'
      if (!hasAutoVal && !hasCatalogVal) targets.push(card);
    }
  }
  return targets;
}

export function isTier1Card(card) {
  const tags = Array.isArray(card.tags) ? card.tags.map(t => String(t).toLowerCase()) : [];
  if (card.grade) return true;
  if (tags.includes('autograph') || tags.includes('case hit')) return true;
  if (card.printRun != null && card.printRun <= 50) return true;
  if ((card.display === 1 || card.display === 2) && card.printRun != null && card.printRun <= 99) return true;
  return false;
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function partitionAndBatchCards(cards, { forceTier1 = false } = {}) {
  const t1Groups = new Map();
  const t2Groups = new Map();

  for (const card of cards) {
    if (forceTier1 || isTier1Card(card)) {
      const key = `${card.set || ''}|||${card.character || ''}`;
      if (!t1Groups.has(key)) t1Groups.set(key, []);
      t1Groups.get(key).push(card);
    } else {
      const key = `${card.set || ''}|||${card.subset || 'Standard'}`;
      if (!t2Groups.has(key)) t2Groups.set(key, []);
      t2Groups.get(key).push(card);
    }
  }

  const tier1Batches = [];
  for (const group of t1Groups.values()) {
    tier1Batches.push(...chunkArray(group, 2));
  }

  const tier2Batches = [];
  for (const group of t2Groups.values()) {
    tier2Batches.push(...chunkArray(group, 5));
  }

  return { tier1Batches, tier2Batches };
}

export async function fetchLiveFxRate({ fetchImpl = globalThis.fetch, fallbackRate = 0.78, timeoutMs = 10000 } = {}) {
  try {
    const res = await fetchImpl('https://api.frankfurter.dev/v1/latest?base=USD&symbols=GBP', {
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res && res.ok) {
      const data = await res.json();
      const rate = Number(data?.rates?.GBP);
      if (Number.isFinite(rate) && rate > 0.3 && rate < 2.0) {
        return { rate: Number(rate.toFixed(4)), source: 'Frankfurter (ECB)' };
      }
    }
  } catch (_) {}

  try {
    const res = await fetchImpl('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res && res.ok) {
      const data = await res.json();
      const rate = Number(data?.rates?.GBP);
      if (Number.isFinite(rate) && rate > 0.3 && rate < 2.0) {
        return { rate: Number(rate.toFixed(4)), source: 'ExchangeRate-API' };
      }
    }
  } catch (_) {}

  return { rate: Number((fallbackRate || 0.78).toFixed(4)), source: 'Cached FX Fallback' };
}

export function extractSourceTitle(groundingMetadata) {
  const chunks = groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks) || chunks.length === 0) return '';
  const labels = [];
  const seen = new Set();

  for (const ch of chunks) {
    const rawTitle = String(ch?.web?.title || '').trim();
    const rawUri = String(ch?.web?.uri || '').trim();
    let candidate = rawTitle.toLowerCase();
    if (!candidate && rawUri && !rawUri.includes('vertexaisearch.cloud.google.com')) {
      try { candidate = new URL(rawUri).hostname.toLowerCase(); } catch (_) {}
    }
    if (!candidate || candidate.includes('vertexaisearch.cloud.google.com')) continue;

    let label = '';
    for (const [needle, pretty] of DOMAIN_LABELS) {
      if (candidate.includes(needle)) {
        label = pretty;
        break;
      }
    }
    if (!label) {
      const cleanHost = candidate.replace(/^www\./, '').replace(/\/.*$/, '').trim();
      if (cleanHost && cleanHost.length <= 36) label = cleanHost;
    }
    if (label && !seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      labels.push(label);
      if (labels.length >= 3) break;
    }
  }
  return labels.join(' · ');
}

function cleanText(val, maxLen) {
  return String(val ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function cleanSentenceText(val, maxLen) {
  const s = String(val ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  const sliced = s.slice(0, maxLen);
  const lastEnd = Math.max(sliced.lastIndexOf('.'), sliced.lastIndexOf('!'), sliced.lastIndexOf('?'));
  if (lastEnd >= Math.floor(maxLen * 0.45)) {
    return sliced.slice(0, lastEnd + 1).trim();
  }
  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace > 0 ? sliced.slice(0, lastSpace) : sliced).trim();
}

export function validateAndSanitizeEstimate(raw, card) {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'missing object' };
  const rawLow = Number(raw.low);
  const rawHigh = Number(raw.high);
  if (!Number.isFinite(rawLow) || !Number.isFinite(rawHigh) || rawLow <= 0 || rawHigh <= 0) {
    return { ok: false, reason: 'non-positive low/high' };
  }

  const low = Math.max(1, Math.round(Math.min(rawLow, rawHigh)));
  const high = Math.max(low, Math.round(Math.max(rawLow, rawHigh)));
  const isOneOfOne = card?.printRun === 1 || /superfractor|1\/1|padparadscha/i.test(String(card?.parallel || ''));

  if (!isOneOfOne && high > 15000) {
    return { ok: false, reason: `high (${high}) exceeds non-1/1 ceiling` };
  }
  if (low >= 10 && high > low * 8) {
    return { ok: false, reason: `spread ${low}-${high} exceeds 8x sanity cap` };
  }

  const basis = VALID_BASIS.has(raw.basis) ? raw.basis : 'estimated';
  const note = cleanText(raw.note || 'Market comp estimate', 160);
  const sourceTitle = cleanText(raw.sourceTitle || '', 80);
  const mid = Math.round((low + high) / 2);

  const entry = { low, high, basis, note };
  if (sourceTitle) entry.sourceTitle = sourceTitle;

  if (mid >= 50) {
    const rationale = cleanSentenceText(raw.rationale || '', 700);
    if (rationale) entry.rationale = rationale;
    if (Array.isArray(raw.comps)) {
      const comps = raw.comps
        .map(x => cleanText(x, 120))
        .filter(Boolean)
        .slice(0, 3);
      if (comps.length) entry.comps = comps;
    }
  }

  return { ok: true, entry };
}

function buildValuationPrompt(cards, { tier, fxRateUsdToGbp, requireRationale, statusMap }) {
  const cardPayload = cards.map(c => ({
    id: c.id,
    set: c.set,
    subset: c.subset,
    cardNum: c.cardNum,
    character: c.character,
    artist: c.artist || null,
    parallel: c.parallel,
    serial: getEffectiveSerial(c, statusMap),
    printRun: c.printRun ?? null,
    grade: c.grade || 'Raw (One-Touch)',
    odds: c.odds || '',
    tags: Array.isArray(c.tags) ? c.tags : []
  }));

  const rationaleRule = (tier === 1 || requireRationale)
    ? `For EVERY card whose Mid GBP estimate ((low + high) / 2) is £50 or over (and always if requireRationale is true), you MUST provide:
- "rationale": 2-4 crisp, factual sentences (under 550 characters total) suitable for an eBay listing or insurance summary explaining what the valuation is based on (recent sold comp range, print run/pull odds, character demand, slab/alpha/bookend premium, and GBP conversion at £${fxRateUsdToGbp}/$1).
- "comps": 1-3 short comparable sale bullet strings (e.g. "2026 Chrome Marvel Wolverine /50 Gold Wave (Raw): ~$380 USD — PriceCharting").`
    : `For cards under £50 Mid, leave "rationale" empty and "comps" empty. If any card lands at £50+ Mid, include a concise "rationale" and "comps".`;

  return [
    `You are an expert Marvel trading card appraiser valuing cards for UK selling & insurance tracking.`,
    `Use Google Search to check real recent sold prices on PriceCharting, eBay UK/US completed listings, and 130point for these 2026 Topps Marvel cards.`,
    `Convert USD comps to GBP using EXACTLY £${fxRateUsdToGbp} per $1 USD and output whole-pound integers.`,
    `Pricing rules:`,
    `1. Be conservative and realistic (actual sold comps, NOT inflated active asking prices).`,
    `2. Grading multipliers when no direct graded sale exists: ACE 10 (UK slab) ≈ 70-85% of PSA 10 (or ~2.0-2.5x raw); ACE 9 ≈ 1.1-1.3x raw; PSA 10 ≈ 2.5-3.5x raw. Mark multiplier-derived prices as "tier-comp" and mention the adjustment.`,
    `3. Bookends (e.g. 50/50) and Alpha #1 (01/xx) add a modest 10-25% collector premium.`,
    `4. Basis rules: "verified-comp" ONLY if direct recent sold comp(s) for this card/parallel were found; "tier-comp" if derived from same-set/parallel/character-tier comps or grade multiplier; "estimated" if no direct comps exist.`,
    `5. Keep "note" under 140 characters (concise summary of comps/tier).`,
    rationaleRule,
    `Return ONLY JSON matching the schema with an entry for EVERY card id listed below:`,
    JSON.stringify(cardPayload)
  ].join('\n');
}

const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    valuations: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          low: { type: 'INTEGER' },
          high: { type: 'INTEGER' },
          basis: { type: 'STRING', enum: ['verified-comp', 'tier-comp', 'estimated'] },
          note: { type: 'STRING' },
          rationale: { type: 'STRING' },
          comps: { type: 'ARRAY', items: { type: 'STRING' } }
        },
        required: ['id', 'low', 'high', 'basis', 'note']
      }
    }
  },
  required: ['valuations']
};

export function createProvider(name = 'gemini', config = {}) {
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const delayMs = typeof config.delayMs === 'number' ? config.delayMs : 1200;
  let callCount = 0;

  if (name === 'local') {
    const endpoint = config.localUrl || process.env.LOCAL_LLM_URL || 'http://localhost:11434/v1/chat/completions';
    const model = config.model || process.env.LOCAL_LLM_MODEL || 'llama3.1';
    const timeoutMs = typeof config.timeoutMs === 'number' ? config.timeoutMs : 60000;

    return {
      async estimateBatch({ cards, tier, fxRateUsdToGbp, requireRationale, statusMap }) {
        console.warn('[revalue-vault] Local provider does not have live web search wired yet — tagging outputs as "estimated".');
        const prompt = buildValuationPrompt(cards, { tier, fxRateUsdToGbp, requireRationale, statusMap });
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            model,
            temperature: 0.1,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: 'Return strict JSON: {"valuations":[{id,low,high,basis,note,rationale,comps}]}' },
              { role: 'user', content: prompt }
            ]
          })
        });
        if (!res.ok) throw new Error(`Local LLM HTTP ${res.status}`);
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content || '{}';
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed?.valuations) ? parsed.valuations : [];
        return list.map(item => ({
          ...item,
          basis: 'estimated',
          sourceTitle: 'Local LLM (No Web Search)'
        }));
      }
    };
  }

  // Default: Gemini API with native Google Search Grounding + JSON Schema
  const apiKey = config.apiKey || process.env.GEMINI_API_KEY || '';
  const model = config.model || process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const timeoutMs = typeof config.timeoutMs === 'number' ? config.timeoutMs : 120000;
  const retryBaseMs = typeof config.retryBaseMs === 'number' ? config.retryBaseMs : 2000;

  return {
    async estimateBatch({ cards, tier, fxRateUsdToGbp, requireRationale, statusMap }) {
      if (!apiKey) throw new Error('GEMINI_API_KEY is required for the gemini provider.');
      if (callCount > 0 && delayMs > 0) await sleep(delayMs);
      callCount++;

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const prompt = buildValuationPrompt(cards, { tier, fxRateUsdToGbp, requireRationale, statusMap });
      const body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: GEMINI_RESPONSE_SCHEMA,
          temperature: 0.1
        }
      };

      let lastErr = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetchImpl(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey
            },
            signal: AbortSignal.timeout(timeoutMs),
            body: JSON.stringify(body)
          });

          if (res.ok) {
            const payload = await res.json();
            const cand = payload?.candidates?.[0];
            const rawText = cand?.content?.parts?.map(p => p.text || '').join('') || '';
            const jsonText = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
            const parsed = JSON.parse(jsonText);
            const sourceTitle = extractSourceTitle(cand?.groundingMetadata);
            const list = Array.isArray(parsed?.valuations) ? parsed.valuations : [];
            return list.map(item => ({
              ...item,
              sourceTitle: item.sourceTitle || sourceTitle || 'Google Search Grounding'
            }));
          }

          const errText = await res.text().catch(() => '');
          const httpErr = new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 220)}`);
          httpErr.retryable = [429, 500, 502, 503, 504].includes(res.status);
          throw httpErr;
        } catch (err) {
          lastErr = err;
          const isRetryable = Boolean(
            err && (
              err.retryable === true ||
              err instanceof SyntaxError ||
              err.name === 'TimeoutError' ||
              err.name === 'AbortError' ||
              err instanceof TypeError
            )
          );
          if (isRetryable && attempt < 3) {
            const backoff = (retryBaseMs * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * Math.min(500, retryBaseMs));
            await sleep(backoff);
            continue;
          }
          throw lastErr;
        }
      }
      throw lastErr || new Error('Gemini request failed');
    }
  };
}

export function mergeValuations(existing, updates, validCardIds, meta) {
  const mergedCards = {};
  const prevCards = existing?.cards || {};

  for (const [id, val] of Object.entries(prevCards)) {
    if (validCardIds.has(id) && val && (val.low > 0 || val.high > 0)) {
      mergedCards[id] = val;
    }
  }
  for (const [id, val] of Object.entries(updates || {})) {
    if (validCardIds.has(id) && val && (val.low > 0 || val.high > 0)) {
      mergedCards[id] = val;
    }
  }

  const sortedCards = {};
  for (const key of Object.keys(mergedCards).sort()) {
    sortedCards[key] = mergedCards[key];
  }

  const allEntries = Object.values(sortedCards);
  const verifiedComps = allEntries.filter(v => v.basis === 'verified-comp').length;
  const tierComps = allEntries.filter(v => v.basis === 'tier-comp').length;
  const estimated = allEntries.filter(v => v.basis === 'estimated').length;

  return {
    version: 1,
    asOfDate: meta.asOfDate,
    updatedAt: meta.updatedAt,
    fxRateUsdToGbp: meta.fxRateUsdToGbp,
    fxSource: meta.fxSource,
    provider: meta.provider,
    model: meta.model,
    lastRunMode: meta.lastRunMode,
    stats: {
      ownedTotal: meta.ownedTotal,
      evaluated: meta.evaluated,
      verifiedComps,
      tierComps,
      estimated,
      failed: meta.failed
    },
    cards: sortedCards
  };
}

export async function runRevaluation({
  repoRoot = process.cwd(),
  mode = 'unpriced',
  cardId = '',
  providerName = 'gemini',
  model = process.env.GEMINI_MODEL || 'gemini-3.8-flash',
  maxCards = 0,
  dryRun = false,
  providerOverride = null,
  fetchImpl = globalThis.fetch,
  nowMs = Date.now(),
  delayMs = 1200,
  concurrency = 4,
  timeBudgetMs = 0,
  timeoutMs = 120000
} = {}) {
  const runStartedAt = Date.now();
  const effectiveCardId = String(cardId || '').trim();
  const effectiveMode = effectiveCardId ? 'single' : mode;
  if (effectiveMode === 'single' && !effectiveCardId) {
    throw new Error('cardId is required when mode is "single".');
  }
  const effectiveConcurrency = Math.max(1, Math.min(6, Number(concurrency) || 1));
  const { cards, statusMap, existingValuations } = loadVaultCatalog(repoRoot);
  const validCardIds = new Set(cards.map(c => c.id));
  const ownedCount = cards.filter(c => !isEffectiveMissing(c, statusMap)).length;

  let targets = selectTargetCards(cards, statusMap, existingValuations, effectiveMode, nowMs, { cardId: effectiveCardId });
  if (effectiveMode === 'single' && targets.length === 0) {
    throw new Error(`Card "${effectiveCardId}" was not found as an owned card in the vault.`);
  }
  if (maxCards > 0 && targets.length > maxCards) {
    // Prioritize Tier 1 high-value cards first when capped
    const t1 = targets.filter(isTier1Card);
    const t2 = targets.filter(c => !isTier1Card(c));
    targets = [...t1, ...t2].slice(0, maxCards);
  }

  const { rate: fxRateUsdToGbp, source: fxSource } = await fetchLiveFxRate({
    fetchImpl,
    fallbackRate: existingValuations?.fxRateUsdToGbp || 0.78
  });

  const asOfDate = new Date(nowMs).toISOString().slice(0, 10);
  const provider = providerOverride || createProvider(providerName, {
    model,
    fetchImpl,
    delayMs: effectiveConcurrency > 1 ? 0 : delayMs,
    timeoutMs
  });

  const updates = {};
  let failed = 0;
  let budgetExceeded = false;
  const needsRationaleUpgrade = [];
  const rejectedForRetry = [];

  const forceTier1 = effectiveMode === 'high-value' || effectiveMode === 'single';
  const { tier1Batches, tier2Batches } = partitionAndBatchCards(targets, { forceTier1 });
  const cardById = new Map(targets.map(c => [c.id, c]));

  async function processBatches(batches, tier, requireRationale, allowRetry = true) {
    if (!batches.length || budgetExceeded) return;
    let nextIdx = 0;
    const workerCount = Math.min(effectiveConcurrency, batches.length);

    async function worker(workerId) {
      if (workerId > 0 && effectiveConcurrency > 1 && delayMs > 0) {
        await sleep(Math.min(250 * workerId, 1000));
      }
      while (true) {
        if (timeBudgetMs > 0 && (Date.now() - runStartedAt) >= timeBudgetMs) {
          budgetExceeded = true;
          break;
        }
        const i = nextIdx++;
        if (i >= batches.length) break;
        const batch = batches[i];
        const t0 = Date.now();
        try {
          const results = await provider.estimateBatch({
            cards: batch,
            tier,
            fxRateUsdToGbp,
            requireRationale,
            statusMap
          });
          const seenInBatch = new Set();
          let okCount = 0;
          for (const raw of (results || [])) {
            const card = cardById.get(raw?.id);
            if (!card) continue;
            seenInBatch.add(card.id);
            const check = validateAndSanitizeEstimate(raw, card);
            if (check.ok) {
              const entry = { ...check.entry, updatedAt: nowMs };
              updates[card.id] = entry;
              okCount++;
              const mid = Math.round((entry.low + entry.high) / 2);
              if (tier === 2 && mid >= 50 && !entry.rationale) {
                needsRationaleUpgrade.push(card);
              }
            } else if (allowRetry) {
              rejectedForRetry.push(card);
            } else {
              failed++;
            }
          }
          for (const c of batch) {
            if (!seenInBatch.has(c.id)) failed++;
          }
          const sec = ((Date.now() - t0) / 1000).toFixed(1);
          console.log(`[revalue-vault] Tier ${tier} batch ${i + 1}/${batches.length} done (${okCount}/${batch.length} ok) in ${sec}s`);
        } catch (err) {
          console.warn(`[revalue-vault] Tier ${tier} batch ${i + 1}/${batches.length} failed: ${err.message}`);
          failed += batch.length;
        }
      }
    }

    await Promise.all(Array.from({ length: workerCount }, (_, w) => worker(w)));
  }

  await processBatches(tier1Batches, 1, true, true);
  await processBatches(tier2Batches, 2, false, true);

  // Automatic Tier 1 upgrade pass for any Tier 2 card landing at >= £50 Mid without rationale,
  // plus one-shot retry for outlier-rejected cards from either tier
  const followUpCards = [...new Map([...needsRationaleUpgrade, ...rejectedForRetry].map(c => [c.id, c])).values()];
  if (followUpCards.length > 0 && !budgetExceeded) {
    await processBatches(chunkArray(followUpCards, 2), 1, true, false);
  }
  if (budgetExceeded) {
    console.warn(`[revalue-vault] Time budget reached (${Math.round((Date.now() - runStartedAt) / 1000)}s); saving ${Object.keys(updates).length} priced cards so far.`);
  }

  const evaluated = Object.keys(updates).length;
  const valuations = mergeValuations(existingValuations, updates, validCardIds, {
    asOfDate,
    updatedAt: nowMs,
    fxRateUsdToGbp,
    fxSource,
    provider: providerName,
    model,
    lastRunMode: effectiveMode,
    ownedTotal: ownedCount,
    evaluated,
    failed
  });

  const valPath = path.join(repoRoot, 'js', 'valuations.json');
  const nextJson = JSON.stringify(valuations) + '\n';
  const prevJson = fs.existsSync(valPath) ? fs.readFileSync(valPath, 'utf8') : '';
  const hasPrunedOrUpdated = evaluated > 0 || (Object.keys(valuations.cards).length !== Object.keys(existingValuations?.cards || {}).length);
  const changed = !dryRun && hasPrunedOrUpdated && nextJson !== prevJson;

  if (changed) {
    fs.writeFileSync(valPath, nextJson, 'utf8');
  }

  const summary = [
    `## Valuation Agent Run (${asOfDate})`,
    `- **Mode:** \`${effectiveMode}${effectiveCardId ? ` (${effectiveCardId})` : ''}\` · **Provider:** \`${providerName}\` (\`${model}\`)`,
    `- **FX Rate:** £${fxRateUsdToGbp} / $1 USD (${fxSource})`,
    `- **Target Cards:** ${targets.length} · **Evaluated:** ${evaluated} · **Failed:** ${failed}`,
    `- **Vault Totals in \`js/valuations.json\`:** ${Object.keys(valuations.cards).length} priced cards (${valuations.stats.verifiedComps} verified comps · ${valuations.stats.tierComps} tier comps · ${valuations.stats.estimated} estimated)`,
    `- **Written:** ${dryRun ? 'Dry-run (no file written)' : (changed ? 'Updated `js/valuations.json`' : 'No changes')}`
  ].join('\n');

  if (process.env.GITHUB_STEP_SUMMARY) {
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n', 'utf8'); } catch (_) {}
  }

  return { valuations, changed, stats: valuations.stats, targetsCount: targets.length, evaluated, failed, summary };
}

function parseCliArgs(argv) {
  const out = {
    mode: 'unpriced',
    cardId: '',
    provider: 'gemini',
    model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    maxCards: 0,
    concurrency: Number(process.env.REVALUE_CONCURRENCY) || 4,
    timeBudgetMins: 0,
    dryRun: false
  };
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) out.mode = arg.slice('--mode='.length).trim() || 'unpriced';
    else if (arg.startsWith('--card-id=')) out.cardId = arg.slice('--card-id='.length).trim();
    else if (arg.startsWith('--provider=')) out.provider = arg.slice('--provider='.length).trim() || 'gemini';
    else if (arg.startsWith('--model=')) out.model = arg.slice('--model='.length).trim() || out.model;
    else if (arg.startsWith('--max-cards=')) out.maxCards = Math.max(0, parseInt(arg.slice('--max-cards='.length), 10) || 0);
    else if (arg.startsWith('--concurrency=')) out.concurrency = Math.max(1, Math.min(6, parseInt(arg.slice('--concurrency='.length), 10) || 4));
    else if (arg.startsWith('--time-budget-mins=')) out.timeBudgetMins = Math.max(0, Number(arg.slice('--time-budget-mins='.length)) || 0);
    else if (arg === '--dry-run') out.dryRun = true;
  }
  if (out.cardId) out.mode = 'single';
  return out;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  console.log(`[revalue-vault] Starting mode=${opts.mode}${opts.cardId ? ` cardId=${opts.cardId}` : ''} provider=${opts.provider} model=${opts.model} maxCards=${opts.maxCards || 'all'} concurrency=${opts.concurrency} timeBudgetMins=${opts.timeBudgetMins || 'none'} dryRun=${opts.dryRun}`);
  runRevaluation({
    repoRoot: process.cwd(),
    mode: opts.mode,
    cardId: opts.cardId,
    providerName: opts.provider,
    model: opts.model,
    maxCards: opts.maxCards,
    concurrency: opts.concurrency,
    timeBudgetMs: opts.timeBudgetMins > 0 ? Math.round(opts.timeBudgetMins * 60 * 1000) : 0,
    dryRun: opts.dryRun
  }).then(res => {
    console.log(res.summary);
    if (res.targetsCount > 0 && res.evaluated === 0) {
      console.error('[revalue-vault] ERROR: All target batches failed (0 cards evaluated).');
      process.exit(1);
    }
  }).catch(err => {
    console.error('[revalue-vault] Fatal error:', err);
    process.exit(1);
  });
}
