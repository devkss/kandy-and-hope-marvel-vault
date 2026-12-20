import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  isManualValueLocked,
  selectTargetCards,
  partitionAndBatchCards,
  fetchLiveFxRate,
  extractSourceTitle,
  validateAndSanitizeEstimate,
  createProvider,
  mergeValuations,
  loadVaultCatalog,
  runRevaluation
} from './revalue-vault.mjs';

test('isManualValueLocked unlocks legacy zero-valued status entries and locks explicit or non-zero manual values', () => {
  assert.equal(isManualValueLocked(null), false);
  assert.equal(isManualValueLocked(undefined), false);
  assert.equal(isManualValueLocked({ missing: false, serial: 'Unnumbered', valLow: 0, valHigh: 0 }), false);
  assert.equal(isManualValueLocked({ missing: false, valManual: true, valLow: 0, valHigh: 0 }), true);
  assert.equal(isManualValueLocked({ missing: false, valLow: 25, valHigh: 40 }), true);
  assert.equal(isManualValueLocked({ missing: false, valLow: 0, valHigh: 15 }), true);
});

test('selectTargetCards handles unpriced, full, and stale modes with Option 1 custom card rules', () => {
  const now = Date.UTC(2026, 11, 20);
  const oldTs = now - 100 * 24 * 60 * 60 * 1000;
  const recentTs = now - 10 * 24 * 60 * 60 * 1000;

  const cards = [
    { id: 'c-missing', missing: true, valLow: 0, valHigh: 0 },
    { id: 'c-legacy-zero', missing: true, valLow: 0, valHigh: 0 },
    { id: 'c-custom-unpriced', isCustom: true, missing: false, valLow: 0, valHigh: 0 },
    { id: 'c-custom-starter', isCustom: true, missing: false, valLow: 30, valHigh: 45 },
    { id: 'c-manual-locked', missing: false, valLow: 20, valHigh: 30 },
    { id: 'c-auto-fresh', missing: false, valLow: 0, valHigh: 0 },
    { id: 'c-auto-stale', missing: false, valLow: 0, valHigh: 0 },
    { id: 'c-base-priced', missing: false, valLow: 15, valHigh: 25 }
  ];

  const statusMap = {
    'c-legacy-zero': { missing: false, serial: 'Unnumbered', valLow: 0, valHigh: 0 },
    'c-manual-locked': { missing: false, valManual: true, valLow: 50, valHigh: 60 }
  };

  const existingValuations = {
    version: 1,
    cards: {
      'c-auto-fresh': { low: 10, high: 14, basis: 'tier-comp', updatedAt: recentTs },
      'c-auto-stale': { low: 12, high: 18, basis: 'tier-comp', updatedAt: oldTs }
    }
  };

  const unpricedIds = selectTargetCards(cards, statusMap, existingValuations, 'unpriced', now).map(c => c.id);
  assert.deepEqual(unpricedIds, ['c-legacy-zero', 'c-custom-unpriced']);

  const fullIds = selectTargetCards(cards, statusMap, existingValuations, 'full', now).map(c => c.id);
  assert.deepEqual(fullIds, [
    'c-legacy-zero',
    'c-custom-unpriced',
    'c-custom-starter',
    'c-auto-fresh',
    'c-auto-stale',
    'c-base-priced'
  ]);

  const staleIds = selectTargetCards(cards, statusMap, existingValuations, 'stale', now).map(c => c.id);
  assert.deepEqual(staleIds, ['c-legacy-zero', 'c-custom-unpriced', 'c-auto-stale']);
});

test('partitionAndBatchCards separates Tier 1 high-value hits (1-2) and Tier 2 standard sets (1-5)', () => {
  const cards = [
    { id: 't1-slab', display: 3, set: '2026 Topps Chrome Marvel', subset: 'Base', character: 'Wolverine', grade: 'ACE 10 Gem Mint', printRun: 99, tags: [] },
    { id: 't1-auto', display: 120, set: '2026 Topps Chrome Marvel', subset: 'Artist Autographs', character: 'Spider-Man', printRun: null, tags: ['Autograph'] },
    { id: 't1-case', display: 210, set: '2026 Topps Neon Marvel', subset: '1-UP', character: 'Venom', printRun: null, tags: ['Case Hit'] },
    { id: 't1-low50', display: 5, set: '2026 Topps Neon Marvel', subset: 'Neon Parallel', character: 'Daredevil', printRun: 10, tags: [] },
    { id: 't1-hope99', display: 1, owner: 'Hope', set: '2026 Topps Chrome Marvel', subset: 'Base', character: 'Moon Girl', printRun: 99, tags: [] },
    ...Array.from({ length: 16 }, (_, i) => ({
      id: `t2-ins-${i}`,
      display: 102,
      set: '2026 Topps Chrome Marvel',
      subset: 'Marvel Icons',
      character: `Hero ${i}`,
      printRun: null,
      tags: ['Insert']
    })),
    { id: 't2-par', display: 3, set: '2026 Topps Chrome Marvel', subset: 'Base Parallel', character: 'Storm', printRun: 250, tags: [] }
  ];

  const { tier1Batches, tier2Batches } = partitionAndBatchCards(cards);
  const t1Ids = tier1Batches.flat().map(c => c.id);
  const t2Ids = tier2Batches.flat().map(c => c.id);

  assert.deepEqual(new Set(t1Ids), new Set(['t1-slab', 't1-auto', 't1-case', 't1-low50', 't1-hope99']));
  assert.equal(t2Ids.length, 17);
  for (const b of tier1Batches) assert.ok(b.length >= 1 && b.length <= 2);
  for (const b of tier2Batches) {
    assert.ok(b.length >= 1 && b.length <= 5);
    const keys = new Set(b.map(c => `${c.set}|||${c.subset}`));
    assert.equal(keys.size, 1, 'Tier 2 batches must not mix set+subset');
  }
});

test('validateAndSanitizeEstimate clamps valid ranges, rejects spikes, and scopes rationale to £50+ Mid', () => {
  const stdCard = { id: 'a', printRun: 250, tags: [] };
  const oneOfOne = { id: 'b', printRun: 1, parallel: 'Superfractor', tags: [] };

  const lowCardRes = validateAndSanitizeEstimate({
    low: 4.4,
    high: 7.6,
    basis: 'tier-comp',
    note: 'Standard /250 comps',
    rationale: 'Should be stripped under £50',
    comps: ['comp 1']
  }, stdCard);
  assert.equal(lowCardRes.ok, true);
  assert.equal(lowCardRes.entry.low, 4);
  assert.equal(lowCardRes.entry.high, 8);
  assert.equal(lowCardRes.entry.rationale, undefined);
  assert.equal(lowCardRes.entry.comps, undefined);

  const highCardRes = validateAndSanitizeEstimate({
    low: 140,
    high: 210,
    basis: 'verified-comp',
    note: 'Neon /10 Black Sparkle comps',
    rationale: 'Based on recent /10 Black Sparkle sales converted to GBP.',
    comps: ['2026 Neon /10 Daredevil: $210 USD']
  }, { id: 'c', printRun: 10, tags: [] });
  assert.equal(highCardRes.ok, true);
  assert.match(highCardRes.entry.rationale, /Black Sparkle/);
  assert.equal(highCardRes.entry.comps.length, 1);

  const spikeRes = validateAndSanitizeEstimate({ low: 5000, high: 99000, basis: 'estimated', note: 'bogus' }, stdCard);
  assert.equal(spikeRes.ok, false);

  const wideSpreadRes = validateAndSanitizeEstimate({ low: 20, high: 250, basis: 'estimated', note: 'too wide' }, stdCard);
  assert.equal(wideSpreadRes.ok, false);

  const superRes = validateAndSanitizeEstimate({ low: 12000, high: 20000, basis: 'verified-comp', note: '1/1', rationale: '1/1 Superfractor.' }, oneOfOne);
  assert.equal(superRes.ok, true);
});

test('extractSourceTitle derives clean publisher names and ignores vertexaisearch proxy domains', () => {
  const title = extractSourceTitle({
    groundingChunks: [
      { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'pricecharting.com' } },
      { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/def', title: 'ebay.co.uk' } },
      { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/ghi', title: 'pricecharting.com' } },
      { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/jkl', title: '130point.com' } }
    ]
  });
  assert.equal(title, 'PriceCharting · eBay UK · 130point');
  assert.equal(extractSourceTitle(null), '');
});

test('fetchLiveFxRate falls back cleanly across providers and offline cache', async () => {
  const okPrimary = await fetchLiveFxRate({
    fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { GBP: 0.7823 } }) })
  });
  assert.equal(okPrimary.rate, 0.7823);
  assert.match(okPrimary.source, /Frankfurter/i);

  let calls = 0;
  const fallbackSecond = await fetchLiveFxRate({
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw new Error('primary down');
      return { ok: true, json: async () => ({ rates: { GBP: 0.791 } }) };
    }
  });
  assert.equal(fallbackSecond.rate, 0.791);

  const offlineFallback = await fetchLiveFxRate({
    fetchImpl: async () => { throw new Error('offline'); },
    fallbackRate: 0.765
  });
  assert.equal(offlineFallback.rate, 0.765);
});

test('runRevaluation promotes £50+ Tier 2 cards for rationale, retains prior prices on failure, and prunes deleted IDs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-reval-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'js'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'js', 'data.js'), `
      window.VAULT_CARDS = [
        { id: 't1-ok', display: 5, owner: 'Kandy', set: '2026 Topps Neon Marvel', cardNum: '#19', character: 'Daredevil', subset: 'Neon Parallel', parallel: 'Black Sparkle Foil', serial: '08/10', printRun: 10, missing: false, valLow: 0, valHigh: 0, tags: [] },
        { id: 't1-fail', display: 3, owner: 'Kandy', set: '2026 Topps Chrome Marvel', cardNum: '#1', character: 'Wolverine', subset: 'Base', parallel: 'Red Refractor', serial: '02/5', printRun: 5, missing: false, valLow: 0, valHigh: 0, tags: [] },
        { id: 't2-surprise50', display: 3, owner: 'Kandy', set: '2026 Topps Chrome Marvel', cardNum: '#4', character: 'Spider-Man', subset: 'Base Parallel', parallel: 'Blue Refractor', serial: '10/150', printRun: 150, missing: false, valLow: 0, valHigh: 0, tags: [] }
      ];
    `, 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'custom-cards.json'), JSON.stringify({ cards: [], deletedIds: [] }), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'collection-status.json'), JSON.stringify({}), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'valuations.json'), JSON.stringify({
      version: 1,
      fxRateUsdToGbp: 0.78,
      cards: {
        't1-fail': { low: 400, high: 550, basis: 'verified-comp', note: 'Prior valid comp', updatedAt: 1000 },
        'deleted-card-id': { low: 20, high: 30, basis: 'tier-comp', note: 'Old deleted card', updatedAt: 1000 }
      }
    }), 'utf8');

    const seenCalls = [];
    const mockProvider = {
      async estimateBatch({ cards, tier, requireRationale }) {
        seenCalls.push({ ids: cards.map(c => c.id), tier, requireRationale });
        if (cards.some(c => c.id === 't1-fail')) {
          throw new Error('Simulated 429 error');
        }
        return cards.map(c => {
          if (c.id === 't1-ok') {
            return {
              id: c.id,
              low: 140,
              high: 210,
              basis: 'verified-comp',
              note: 'Neon /10 Daredevil comps',
              sourceTitle: 'PriceCharting',
              rationale: 'Grounded in recent /10 Daredevil sales converted to GBP.',
              comps: ['Neon /10 Black Sparkle: $210 USD']
            };
          }
          if (c.id === 't2-surprise50' && !requireRationale) {
            return {
              id: c.id,
              low: 55,
              high: 75,
              basis: 'tier-comp',
              note: 'Spider-Man /150 Blue comps',
              sourceTitle: 'PriceCharting'
            };
          }
          return {
            id: c.id,
            low: 60,
            high: 80,
            basis: 'verified-comp',
            note: 'Spider-Man /150 Blue sold comps',
            sourceTitle: 'PriceCharting · eBay Sold',
            rationale: 'Upgraded rationale: Spider-Man /150 Blue Refractors trade consistently around $85-$100 USD.',
            comps: ['2026 Chrome Spider-Man /150 Blue: $90 USD']
          };
        });
      }
    };

    const res = await runRevaluation({
      repoRoot: tmpDir,
      mode: 'full',
      providerName: 'gemini',
      model: 'gemini-3.8-flash',
      dryRun: false,
      providerOverride: mockProvider,
      fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { GBP: 0.785 } }) }),
      nowMs: Date.UTC(2026, 11, 20)
    });

    assert.equal(res.changed, true);
    assert.equal(res.valuations.cards['deleted-card-id'], undefined, 'Deleted card ID must be pruned');
    assert.deepEqual(res.valuations.cards['t1-fail'].low, 400, 'Prior valid valuation preserved on batch error');
    assert.equal(res.valuations.cards['t1-ok'].low, 140);
    assert.match(res.valuations.cards['t2-surprise50'].rationale, /Upgraded rationale/);
    assert.ok(seenCalls.some(c => c.ids.includes('t2-surprise50') && c.requireRationale === true), 'Tier 2 £50+ card promoted to detail pass');

    const written = JSON.parse(fs.readFileSync(path.join(tmpDir, 'js', 'valuations.json'), 'utf8'));
    assert.equal(written.asOfDate, '2026-12-20');
    assert.equal(written.fxRateUsdToGbp, 0.785);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('loadVaultCatalog reads the real repository catalog safely without mutations', () => {
  const { cards, statusMap } = loadVaultCatalog(process.cwd());
  assert.ok(cards.length >= 1142);
  assert.ok(Object.keys(statusMap).length >= 100);
});

test('runRevaluation retries Tier 1 outlier-rejected cards once before failing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-t1retry-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'js'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'js', 'data.js'), `
      window.VAULT_CARDS = [
        { id: 't1-spike', display: 5, owner: 'Kandy', set: '2026 Topps Neon Marvel', cardNum: '#19', character: 'Daredevil', subset: 'Neon Parallel', parallel: 'Black Sparkle Foil', serial: '08/10', printRun: 10, missing: false, valLow: 0, valHigh: 0, tags: [] }
      ];
    `, 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'custom-cards.json'), JSON.stringify({ cards: [], deletedIds: [] }), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'collection-status.json'), JSON.stringify({}), 'utf8');

    let attempts = 0;
    const mockProvider = {
      async estimateBatch({ cards }) {
        attempts++;
        if (attempts === 1) {
          return [{ id: cards[0].id, low: 5000, high: 99000, basis: 'estimated', note: 'Bogus spike' }];
        }
        return [{
          id: cards[0].id,
          low: 150,
          high: 210,
          basis: 'verified-comp',
          note: 'Recovered comp',
          rationale: 'Clean retry comp rationale for £50+ card.'
        }];
      }
    };

    const res = await runRevaluation({
      repoRoot: tmpDir,
      mode: 'unpriced',
      dryRun: true,
      providerOverride: mockProvider,
      fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { GBP: 0.785 } }) }),
      nowMs: Date.UTC(2026, 11, 20)
    });
    assert.equal(attempts, 2, 'Tier 1 outlier card must be retried once');
    assert.equal(res.valuations.cards['t1-spike'].low, 150);
    assert.equal(res.failed, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('gemini provider retries malformed JSON once, does not retry HTTP 400 mentioning 500, and sets fetch signal', async () => {
  let seenSignal = null;
  let jsonAttempts = 0;
  const provRetry = createProvider('gemini', {
    apiKey: 'fake-key',
    delayMs: 0,
    retryBaseMs: 1,
    fetchImpl: async (_url, opts) => {
      seenSignal = opts && opts.signal;
      jsonAttempts++;
      if (jsonAttempts === 1) {
        return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{truncated' }] } }] }) };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ valuations: [{ id: 'x', low: 10, high: 15, basis: 'tier-comp', note: 'ok' }] }) }] }
          }]
        })
      };
    }
  });
  const okList = await provRetry.estimateBatch({ cards: [{ id: 'x', set: 'S', character: 'C' }], tier: 2, fxRateUsdToGbp: 0.78 });
  assert.equal(jsonAttempts, 2, 'Malformed JSON must be retried');
  assert.ok(seenSignal, 'fetch must receive AbortSignal timeout');
  assert.equal(okList[0].low, 10);

  let badReqAttempts = 0;
  const prov400 = createProvider('gemini', {
    apiKey: 'fake-key',
    delayMs: 0,
    retryBaseMs: 1,
    fetchImpl: async () => {
      badReqAttempts++;
      return { ok: false, status: 400, text: async () => 'Invalid argument: max tokens 500 exceeded' };
    }
  });
  await assert.rejects(() => prov400.estimateBatch({ cards: [{ id: 'x' }], tier: 2, fxRateUsdToGbp: 0.78 }), /HTTP 400/);
  assert.equal(badReqAttempts, 1, 'HTTP 400 must never retry even if error body contains "500"');
});

test('local provider always tags output as estimated until live web search is implemented', async () => {
  const localProv = createProvider('local', {
    tavilyKey: 'tvly-fake-key',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        choices: [{
          message: { content: JSON.stringify({ valuations: [{ id: 'c1', low: 20, high: 30, basis: 'verified-comp', note: 'guess' }] }) }
        }]
      })
    })
  });
  const out = await localProv.estimateBatch({ cards: [{ id: 'c1', set: 'S', character: 'C' }], tier: 2, fxRateUsdToGbp: 0.78 });
  assert.equal(out[0].basis, 'estimated');
  assert.doesNotMatch(out[0].sourceTitle, /Web Search$/);
});

test('validateAndSanitizeEstimate preserves 550-char rationales and trims over-length rationales cleanly at sentence boundary', () => {
  const s1 = 'Valuation is based on same-set 2026 Topps Neon /10 sales alongside 2025 Topps Chrome Marvel /10 tier sales for Daredevil, which reliably command $110 to $160 USD raw.';
  const s2 = 'With steep hobby pull odds of 1:625 packs and a minuscule print run of 10, demand remains strong among MCU and Marvel comics character collectors.';
  const s3 = 'Converted at the specified rate of £0.7815 per $1 USD, this benchmark translates to roughly £86 to £125 GBP.';
  const s4 = 'Serial 08/10 represents a standard mid-serial number with no alpha or bookend premium applied.';
  const mediumRationale = `${s1} ${s2} ${s3} ${s4}`; // ~512 chars
  const resMed = validateAndSanitizeEstimate(
    { low: 86, high: 125, basis: 'tier-comp', note: 'Tier comp', rationale: mediumRationale },
    { printRun: 10 }
  );
  assert.equal(resMed.ok, true);
  assert.equal(resMed.entry.rationale, mediumRationale, '512-char rationale must not be clipped mid-sentence');

  const veryLong = `${mediumRationale} Extra filler sentence one that pushes total length well past the maximum allowed limit for the popup card summary. Extra trailing unfinished words ` + 'word '.repeat(50);
  const resLong = validateAndSanitizeEstimate(
    { low: 86, high: 125, basis: 'tier-comp', note: 'Tier comp', rationale: veryLong },
    { printRun: 10 }
  );
  assert.equal(resLong.ok, true);
  assert.ok(resLong.entry.rationale.length <= 700);
  assert.match(resLong.entry.rationale, /[.!?]$/, 'Over-length rationale must end cleanly at a sentence boundary');
});

test('runRevaluation runs batches with bounded concurrency and stops cleanly when timeBudgetMs is reached', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-conc-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'js'), { recursive: true });
    const cards = Array.from({ length: 15 }, (_, i) => ({
      id: `c-${i}`,
      display: 102,
      owner: 'Kandy',
      set: '2026 Topps Chrome Marvel',
      subset: 'Marvel Icons',
      cardNum: `#${i + 1}`,
      character: `Hero ${i}`,
      parallel: 'Base',
      serial: 'Unnumbered',
      printRun: null,
      missing: false,
      valLow: 0,
      valHigh: 0,
      tags: []
    }));
    fs.writeFileSync(path.join(tmpDir, 'js', 'data.js'), `window.VAULT_CARDS = ${JSON.stringify(cards)};`, 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'custom-cards.json'), JSON.stringify({ cards: [], deletedIds: [] }), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'collection-status.json'), JSON.stringify({}), 'utf8');

    let inFlight = 0;
    let peakInFlight = 0;
    const mockProvider = {
      async estimateBatch({ cards: batch }) {
        inFlight++;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        await new Promise(r => setTimeout(r, 25));
        inFlight--;
        return batch.map(c => ({ id: c.id, low: 5, high: 8, basis: 'verified-comp', note: 'ok' }));
      }
    };

    const res = await runRevaluation({
      repoRoot: tmpDir,
      mode: 'unpriced',
      dryRun: false,
      concurrency: 3,
      delayMs: 0,
      providerOverride: mockProvider,
      fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { GBP: 0.785 } }) }),
      nowMs: Date.UTC(2026, 11, 20)
    });
    assert.ok(peakInFlight >= 2, `Expected parallel execution, peakInFlight was ${peakInFlight}`);
    assert.equal(res.evaluated, 15);
    assert.equal(res.failed, 0);

    // Time-budget graceful checkpoint: should save partial progress and stop before starting later batches
    let budgetBatches = 0;
    const slowProvider = {
      async estimateBatch({ cards: batch }) {
        budgetBatches++;
        await new Promise(r => setTimeout(r, 40));
        return batch.map(c => ({ id: c.id, low: 6, high: 9, basis: 'tier-comp', note: 'saved before budget' }));
      }
    };
    const resBudget = await runRevaluation({
      repoRoot: tmpDir,
      mode: 'full',
      dryRun: false,
      concurrency: 1,
      delayMs: 0,
      timeBudgetMs: 30,
      providerOverride: slowProvider,
      fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { GBP: 0.785 } }) }),
      nowMs: Date.UTC(2026, 11, 20)
    });
    assert.equal(budgetBatches, 1, 'Should stop starting new batches once timeBudgetMs is exceeded');
    assert.equal(resBudget.evaluated, 5);
    assert.equal(resBudget.changed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('selectTargetCards supports high-value (£50+ Mid) and single (cardId) targeted modes', () => {
  const now = Date.UTC(2026, 11, 20);
  const cards = [
    { id: 'base-hi', missing: false, valLow: 80, valHigh: 120 },
    { id: 'base-lo', missing: false, valLow: 10, valHigh: 20 },
    { id: 'agent-hi', missing: false, valLow: 0, valHigh: 0 },
    { id: 'agent-dropped-lo', missing: false, valLow: 70, valHigh: 90 },
    { id: 'manual-hi', missing: false, valLow: 200, valHigh: 300 },
    { id: 'missing-hi', missing: true, valLow: 100, valHigh: 150 }
  ];
  const statusMap = {
    'manual-hi': { missing: false, valManual: true, valLow: 250, valHigh: 300 }
  };
  const existingValuations = {
    version: 1,
    cards: {
      'agent-hi': { low: 50, high: 60, basis: 'tier-comp', updatedAt: now },
      'agent-dropped-lo': { low: 20, high: 30, basis: 'verified-comp', updatedAt: now }
    }
  };

  const hvIds = selectTargetCards(cards, statusMap, existingValuations, 'high-value', now).map(c => c.id);
  assert.deepEqual(hvIds, ['base-hi', 'agent-hi'], 'high-value selects owned non-manual >= £50 Mid using overlay precedence');

  const singleIds = selectTargetCards(cards, statusMap, existingValuations, 'single', now, { cardId: 'manual-hi' }).map(c => c.id);
  assert.deepEqual(singleIds, ['manual-hi'], 'single mode selects the requested owned card even when valManual is locked');

  const singleMissing = selectTargetCards(cards, statusMap, existingValuations, 'single', now, { cardId: 'missing-hi' });
  assert.deepEqual(singleMissing, [], 'single mode does not target missing cards');
});

test('runRevaluation runs high-value and single modes as Tier 1 with requireRationale=true and preserves other cards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-hv-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'js'), { recursive: true });
    const cards = [
      { id: 'c-hi-base', display: 101, owner: 'Kandy', set: '2026 Topps Chrome Marvel', subset: 'Base', cardNum: '#13', character: 'Thing', parallel: 'Base', serial: 'Unnumbered', printRun: null, missing: false, valLow: 55, valHigh: 75, tags: [] },
      { id: 'c-lo-base', display: 101, owner: 'Kandy', set: '2026 Topps Chrome Marvel', subset: 'Base', cardNum: '#2', character: 'Torch', parallel: 'Base', serial: 'Unnumbered', printRun: null, missing: false, valLow: 8, valHigh: 12, tags: [] }
    ];
    fs.writeFileSync(path.join(tmpDir, 'js', 'data.js'), `window.VAULT_CARDS = ${JSON.stringify(cards)};`, 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'custom-cards.json'), JSON.stringify({ cards: [], deletedIds: [] }), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'collection-status.json'), JSON.stringify({}), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'js', 'valuations.json'), JSON.stringify({
      version: 1,
      cards: {
        'c-lo-base': { low: 7, high: 11, basis: 'verified-comp', note: 'Keep intact', updatedAt: 1000 }
      }
    }), 'utf8');

    const seenCalls = [];
    const mockProvider = {
      async estimateBatch({ cards: batch, tier, requireRationale }) {
        seenCalls.push({ ids: batch.map(c => c.id), tier, requireRationale });
        return batch.map(c => ({
          id: c.id,
          low: 60,
          high: 85,
          basis: 'verified-comp',
          note: 'Fresh Tier 1 comp',
          rationale: 'Fresh sold comp rationale confirming £60-£85 range.',
          comps: ['2026 Chrome Thing: $90 USD — eBay']
        }));
      }
    };

    const resHv = await runRevaluation({
      repoRoot: tmpDir,
      mode: 'high-value',
      dryRun: false,
      delayMs: 0,
      providerOverride: mockProvider,
      fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { GBP: 0.785 } }) }),
      nowMs: Date.UTC(2026, 11, 20)
    });
    assert.equal(seenCalls.length, 1);
    assert.equal(seenCalls[0].tier, 1, 'high-value must run even non-numbered £50+ cards as Tier 1');
    assert.equal(seenCalls[0].requireRationale, true);
    assert.equal(resHv.valuations.cards['c-hi-base'].low, 60);
    assert.equal(resHv.valuations.cards['c-lo-base'].low, 7, 'Existing low-value card must be preserved');

    seenCalls.length = 0;
    const resSingle = await runRevaluation({
      repoRoot: tmpDir,
      mode: 'single',
      cardId: 'c-hi-base',
      dryRun: false,
      delayMs: 0,
      providerOverride: mockProvider,
      fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { GBP: 0.785 } }) }),
      nowMs: Date.UTC(2026, 11, 20)
    });
    assert.equal(seenCalls.length, 1);
    assert.deepEqual(seenCalls[0].ids, ['c-hi-base']);
    assert.equal(seenCalls[0].tier, 1);
    assert.equal(seenCalls[0].requireRationale, true);
    assert.equal(resSingle.evaluated, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
