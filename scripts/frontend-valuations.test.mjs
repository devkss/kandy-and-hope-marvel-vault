import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadAppContext(opts = {}) {
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'js', 'app.js'), 'utf8');
  const openIdx = appSrc.indexOf('(function () {');
  const closeIdx = appSrc.lastIndexOf('})();');
  assert.ok(openIdx !== -1 && closeIdx !== -1, 'app.js must be wrapped in an IIFE');
  const inner = appSrc.slice(openIdx + '(function () {'.length, closeIdx);

  const elements = new Map();
  function makeEl(id = '') {
    const classes = new Set();
    const listeners = new Map();
    return {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      checked: false,
      style: {},
      dataset: {},
      className: '',
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c)
      },
      setAttribute() {},
      getAttribute() { return ''; },
      removeAttribute() {},
      hasAttribute() { return false; },
      getClientRects() { return []; },
      focus() {},
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, evt = {}) {
        (listeners.get(type) || []).forEach(fn => fn(evt));
      },
      appendChild() {},
      insertBefore() {},
      remove() {},
      closest() { return null; },
      querySelector() { return makeEl(); },
      querySelectorAll() { return []; },
      hasChildNodes() { return false; }
    };
  }
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };

  const storage = new Map();
  const baseCards = opts.baseCards || [
    { id: 'c-missing', display: 1, owner: 'Hope', set: '2026 Topps Chrome Marvel', cardNum: '#138', character: 'Moon Girl', subset: 'Base', parallel: 'Red Refractor', serial: '/5', printRun: 5, format: 'Hobby', odds: '1:500', valLow: 0, valHigh: 0, grade: null, tags: [], orientation: 'portrait', folder: 'display-1-moon-girl', baseFilename: 'mg_red', recommendedPath: 'assets/cards/display-1-moon-girl/mg_red.jpg', missing: true },
    { id: 'c-legacy-zero', display: 101, owner: 'Kandy', set: '2026 Topps Chrome Marvel', cardNum: '#FF-02', character: 'Human Torch', subset: 'Future Foundation', parallel: 'Future Foundation', serial: 'Unnumbered', printRun: null, format: 'All', odds: 'Insert', valLow: 0, valHigh: 0, grade: null, tags: ['Insert'], orientation: 'portrait', folder: 'display-4-chrome-inserts', baseFilename: 'ff02', recommendedPath: 'assets/cards/display-4-chrome-inserts/ff02.jpg', missing: true },
    { id: 'c-base-priced', display: 3, owner: 'Kandy', set: '2026 Topps Chrome Marvel', cardNum: '#199', character: 'Wolverine', subset: 'Base', parallel: 'Gold Wave Refractor', serial: '12/50', printRun: 50, format: 'Hobby', odds: '1:120', valLow: 250, valHigh: 350, grade: 'ACE 10 Gem Mint', tags: ['ACE 10'], orientation: 'portrait', folder: 'display-3-chrome-hits', baseFilename: 'wolv_gold', recommendedPath: 'assets/cards/display-3-chrome-hits/wolv_gold.jpg', missing: false }
  ];

  const docListeners = new Map();
  const sandbox = {
    console,
    Date,
    Math,
    Set,
    Map,
    Array,
    Object,
    JSON,
    URL,
    TextEncoder,
    btoa,
    encodeURIComponent,
    parseInt,
    parseFloat,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Promise,
    HTMLElement: class HTMLElement {},
    Image: opts.ImageImpl || class Image {},
    Blob: opts.BlobImpl || Blob,
    FileReader: opts.FileReaderImpl || class FileReader {
      readAsDataURL() {
        this.result = 'data:image/jpeg;base64,MOCK_JPG_B64';
        if (this.onloadend) this.onloadend();
      }
    },
    setTimeout: opts.setTimeoutImpl || setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    cancelAnimationFrame() {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    document: {
      body: makeEl('body'),
      activeElement: null,
      getElementById: getEl,
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      createElement: () => makeEl(),
      createDocumentFragment: () => ({ appendChild() {} }),
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
      fireDomReady() {
        (docListeners.get('DOMContentLoaded') || []).forEach(fn => fn());
      },
      contains: () => true
    },
    window: {
      VAULT_CARDS: baseCards,
      VAULT_DISPLAYS: [
        { id: 1, owner: 'Hope', title: 'Moon Girl Rainbow', shortTitle: 'Moon Girl' },
        { id: 3, owner: 'Kandy', title: 'Chrome Base', shortTitle: 'Chrome Base' },
        { id: 5, owner: 'Kandy', title: 'Neon Base', shortTitle: 'Neon Base' },
        { id: 101, owner: 'Kandy', title: 'Future Foundation', shortTitle: 'Future Foundation', isChromeInsert: true }
      ],
      VAULT_SETS: [],
      VAULT_ODDS: [],
      VAULT_CHASES: [],
      VAULT_CHARACTER_BIOS: {},
      location: { hash: '' },
      matchMedia: () => ({ matches: false }),
      addEventListener() {}
    },
    history: { replaceState() {} },
    fetch: opts.fetchImpl || (async () => ({ ok: false, status: 404 }))
  };
  sandbox.globalThis = sandbox;

  const instrumented = `${inner}
  globalThis.__testExports = {
    state,
    getCardValMeta: typeof getCardValMeta === 'function' ? getCardValMeta : null,
    getCardValBounds,
    getCardFullImagePath: typeof getCardFullImagePath === 'function' ? getCardFullImagePath : null,
    clearFailedImageCacheForCard: typeof clearFailedImageCacheForCard === 'function' ? clearFailedImageCacheForCard : null,
    attachSmartImage: typeof attachSmartImage === 'function' ? attachSmartImage : null,
    failedCardImageUrls: typeof failedCardImageUrls !== 'undefined' ? failedCardImageUrls : null,
    ghKnownShas: typeof ghKnownShas !== 'undefined' ? ghKnownShas : null,
    ghWriteQueues: typeof ghWriteQueues !== 'undefined' ? ghWriteQueues : null,
    getShaCacheKey: typeof getShaCacheKey === 'function' ? getShaCacheKey : null,
    getCards: () => CARDS,
    getBridge: () => window.VAULT_IMPORT_BRIDGE || null,
    buildCompSearchLinks: typeof buildCompSearchLinks === 'function' ? buildCompSearchLinks : null,
    loadRemoteValuations: typeof loadRemoteValuations === 'function' ? loadRemoteValuations : null,
    openCardModal,
    applyPendingCardStatus,
    syncCardsArray,
    isOverrideMatchingBase,
    buildValuationSummaryText: typeof buildValuationSummaryText === 'function' ? buildValuationSummaryText : null,
    dispatchValuationWorkflow: typeof dispatchValuationWorkflow === 'function' ? dispatchValuationWorkflow : null,
    pollValuationWorkflowRun: typeof pollValuationWorkflowRun === 'function' ? pollValuationWorkflowRun : null,
    openValInfoModal: typeof openValInfoModal === 'function' ? openValInfoModal : null,
    getEl: (id) => document.getElementById(id),
    fireDomReady: () => document.fireDomReady(),
    isPolling: () => (typeof valWorkflowPolling !== 'undefined' ? valWorkflowPolling : false),
    setPendingValReset: (v) => { if (typeof pendingValReset !== 'undefined') pendingValReset = v; }
  };`;

  vm.runInNewContext(instrumented, sandbox);
  return sandbox.__testExports;
}

test('getCardValMeta resolves 4-tier precedence and unlocks legacy zero-valued collection-status entries', () => {
  const ctx = loadAppContext();
  assert.equal(typeof ctx.getCardValMeta, 'function', 'getCardValMeta must be defined in js/app.js');

  const missingCard = { id: 'c-missing', missing: true, valLow: 0, valHigh: 0 };
  const legacyZeroCard = { id: 'c-legacy-zero', missing: true, valLow: 0, valHigh: 0 };
  const customStarterCard = { id: 'c-custom-1', isCustom: true, missing: false, valLow: 30, valHigh: 45 };

  ctx.state.statusOverrides['c-legacy-zero'] = { missing: false, serial: 'Unnumbered', valLow: 0, valHigh: 0, updatedAt: 1000 };
  ctx.state.valuations = {
    version: 1,
    asOfDate: '2026-12-20',
    fxRateUsdToGbp: 0.785,
    cards: {
      'c-legacy-zero': { low: 8, high: 12, basis: 'tier-comp', note: 'Future Foundation insert comps', sourceTitle: 'PriceCharting', updatedAt: 2000 },
      'c-missing': { low: 500, high: 700, basis: 'verified-comp', note: 'Should not show for missing card', updatedAt: 2000 }
    }
  };

  // 1. Missing card stays £0 even if valuations.json has an entry
  const missMeta = ctx.getCardValMeta(missingCard);
  assert.equal(missMeta.source, 'missing');
  assert.deepEqual({ ...ctx.getCardValBounds(missingCard) }, { low: 0, high: 0 });

  // 2. Legacy zero-valued collection-status entry falls through to valuations.json
  const legacyMeta = ctx.getCardValMeta(legacyZeroCard);
  assert.equal(legacyMeta.source, 'agent');
  assert.equal(legacyMeta.low, 8);
  assert.equal(legacyMeta.high, 12);
  assert.equal(legacyMeta.mid, 10);
  assert.equal(legacyMeta.basis, 'tier-comp');
  assert.deepEqual({ ...ctx.getCardValBounds(legacyZeroCard) }, { low: 8, high: 12 });

  // 3. Option 1: Add Card starting estimate works before valuations.json, then yields to valuations.json
  const starterBefore = ctx.getCardValMeta(customStarterCard);
  assert.equal(starterBefore.source, 'base');
  assert.deepEqual({ low: starterBefore.low, high: starterBefore.high }, { low: 30, high: 45 });

  ctx.state.valuations.cards['c-custom-1'] = { low: 55, high: 75, basis: 'verified-comp', note: 'eBay sold comps', updatedAt: 3000 };
  const starterAfter = ctx.getCardValMeta(customStarterCard);
  assert.equal(starterAfter.source, 'agent');
  assert.deepEqual({ low: starterAfter.low, high: starterAfter.high }, { low: 55, high: 75 });

  // 4. Explicit valManual override wins over valuations.json
  ctx.state.statusOverrides['c-custom-1'] = { missing: false, serial: '08/10', valLow: 90, valHigh: 110, valManual: true, valUpdatedAt: 4000, updatedAt: 4000 };
  const manualMeta = ctx.getCardValMeta(customStarterCard);
  assert.equal(manualMeta.source, 'manual');
  assert.equal(manualMeta.hasAutoEstimate, true);
  assert.deepEqual({ low: manualMeta.low, high: manualMeta.high }, { low: 90, high: 110 });
});

test('applyPendingCardStatus only locks valManual when Low/High £ inputs actually changed (serial-only edit stays unlocked)', () => {
  const ctx = loadAppContext();
  const card = {
    id: 'c-base-priced',
    display: 3,
    owner: 'Kandy',
    set: '2026 Topps Chrome Marvel',
    cardNum: '#199',
    character: 'Wolverine',
    subset: 'Base',
    parallel: 'Gold Wave Refractor',
    serial: '12/50',
    printRun: 50,
    format: 'Hobby',
    odds: '1:120',
    valLow: 250,
    valHigh: 350,
    grade: 'ACE 10 Gem Mint',
    tags: [],
    recommendedPath: 'assets/cards/display-3-chrome-hits/wolv_gold.jpg',
    missing: false
  };
  ctx.state.valuations = {
    version: 1,
    cards: {
      'c-base-priced': { low: 280, high: 360, basis: 'verified-comp', note: 'Sold comps', updatedAt: 2000 }
    }
  };

  // Open from Estimated Values tab, change ONLY serial #, keep Low/High untouched
  ctx.openCardModal(card, true);
  ctx.getEl('status-serial-input').value = '01/50';
  ctx.applyPendingCardStatus(card);

  const afterSerialOnly = ctx.state.statusOverrides['c-base-priced'];
  assert.equal(afterSerialOnly.serial, '01/50');
  assert.notEqual(afterSerialOnly.valManual, true, 'Serial-only edit must not lock valManual');
  assert.equal(ctx.getCardValMeta(card).source, 'agent', 'Automated valuation must still apply after serial-only edit');

  // Now change Low/High £ explicitly -> must set valManual: true
  ctx.openCardModal(card, true);
  ctx.getEl('status-val-low-input').value = '400';
  ctx.getEl('status-val-high-input').value = '500';
  ctx.applyPendingCardStatus(card);

  const afterManualEdit = ctx.state.statusOverrides['c-base-priced'];
  assert.equal(afterManualEdit.valManual, true);
  assert.equal(afterManualEdit.valLow, 400);
  assert.equal(afterManualEdit.valHigh, 500);
  assert.equal(ctx.getCardValMeta(card).source, 'manual');

  // Staged reset clears valManual and restores agent estimate
  ctx.openCardModal(card, true);
  ctx.setPendingValReset(true);
  ctx.applyPendingCardStatus(card);
  assert.notEqual(ctx.state.statusOverrides['c-base-priced'].valManual, true);
  assert.equal(ctx.getCardValMeta(card).source, 'agent');
  assert.deepEqual({ ...ctx.getCardValBounds(card) }, { low: 280, high: 360 });
});

test('buildCompSearchLinks builds clean eBay UK Sold, PriceCharting, and 130point URLs', () => {
  const ctx = loadAppContext();
  assert.equal(typeof ctx.buildCompSearchLinks, 'function', 'buildCompSearchLinks must be defined in js/app.js');

  const links = ctx.buildCompSearchLinks({
    set: '2026 Topps Neon Marvel',
    cardNum: '#19',
    character: 'Daredevil',
    parallel: 'Black Sparkle Foil',
    printRun: 10,
    grade: 'ACE 10 Gem Mint'
  });

  assert.match(links.ebayUkUrl, /^https:\/\/www\.ebay\.co\.uk\/sch\/i\.html\?.*LH_Sold=1.*LH_Complete=1/);
  assert.match(links.ebayUkUrl, /Daredevil/);
  assert.match(links.priceChartingUrl, /^https:\/\/www\.pricecharting\.com\/search-products\?q=.*&type=prices/);
  assert.match(links.point130Url, /^https:\/\/130point\.com\/sales\//);
  assert.ok(links.query.includes('Daredevil') && links.query.includes('/10'));
});

test('buildValuationSummaryText produces buyer-ready text with rationale or clean factual fallback', () => {
  const ctx = loadAppContext();
  assert.equal(typeof ctx.buildValuationSummaryText, 'function', 'buildValuationSummaryText must be defined in js/app.js');

  const card = {
    id: 'c-daredevil-10',
    display: 5,
    owner: 'Kandy',
    set: '2026 Topps Neon Marvel',
    cardNum: '#19',
    character: 'Daredevil',
    subset: 'Neon Parallel',
    parallel: 'Black Sparkle Foil',
    serial: '08/10',
    printRun: 10,
    odds: '1:625 Hobby',
    grade: null,
    valLow: 0,
    valHigh: 0,
    tags: [],
    missing: false
  };

  ctx.state.valuations = {
    version: 1,
    asOfDate: '2026-12-20',
    fxRateUsdToGbp: 0.785,
    cards: {
      'c-daredevil-10': {
        low: 140,
        high: 210,
        basis: 'verified-comp',
        note: 'Neon /10 comps',
        sourceTitle: 'PriceCharting · eBay Sold',
        rationale: 'Based on recent 2026 Neon /10 sales converted at £0.785/$1.',
        comps: ['2026 Neon /10 Black Sparkle: $210 USD'],
        updatedAt: Date.UTC(2026, 11, 20)
      }
    }
  };

  const text = ctx.buildValuationSummaryText(card);
  assert.match(text, /Daredevil/);
  assert.match(text, /£140/);
  assert.match(text, /£210/);
  assert.match(text, /£175/);
  assert.match(text, /Based on recent 2026 Neon \/10 sales/);
  assert.match(text, /PriceCharting/);
});

test('dispatchValuationWorkflow handles HTTP 403 missing Actions PAT permission gracefully without leaving button disabled', async () => {
  const ctx = loadAppContext({
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      json: async () => ({ message: 'Resource not accessible by personal access token' })
    })
  });
  assert.equal(typeof ctx.dispatchValuationWorkflow, 'function', 'dispatchValuationWorkflow must be defined in js/app.js');

  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'github_pat_fake', hasWrite: true };
  await ctx.dispatchValuationWorkflow('unpriced');

  const unpricedBtn = ctx.getEl('val-run-unpriced-btn');
  const fullBtn = ctx.getEl('val-run-full-btn');
  const statusEl = ctx.getEl('val-agent-status');
  assert.equal(unpricedBtn.disabled, false, 'Unpriced trigger button must re-enable after 403');
  assert.equal(fullBtn.disabled, false, 'Full trigger button must re-enable after 403');
  assert.match(statusEl.innerHTML, /Actions: Read and write/i);
  assert.match(statusEl.innerHTML, /revalue-vault\.yml/);
});

test('openCardModal keeps #modal-val-meta strictly hidden outside Estimated Values context', () => {
  const ctx = loadAppContext();
  const card = {
    id: 'c-base-priced',
    display: 3,
    owner: 'Kandy',
    set: '2026 Topps Chrome Marvel',
    cardNum: '#199',
    character: 'Wolverine',
    subset: 'Base',
    parallel: 'Gold Wave Refractor',
    serial: '12/50',
    printRun: 50,
    format: 'Hobby',
    odds: '1:120',
    valLow: 250,
    valHigh: 350,
    grade: 'ACE 10 Gem Mint',
    tags: [],
    recommendedPath: 'assets/cards/display-3-chrome-hits/wolv_gold.jpg',
    missing: false
  };

  ctx.state.activeTab = 'chrome';
  ctx.openCardModal(card, false);
  assert.equal(ctx.getEl('modal-val-meta').hidden, true);
  assert.equal(ctx.getEl('modal-val-meta').innerHTML, '');

  ctx.openCardModal(card, true);
  assert.equal(ctx.getEl('modal-val-meta').hidden, false);
  assert.match(ctx.getEl('modal-val-meta').innerHTML, /eBay UK Sold/);
  assert.match(ctx.getEl('modal-val-meta').innerHTML, /Full Breakdown/);
});

test('typing into Low/High £ after clicking Reset cancels pendingValReset and saves typed value, without "Marked as Collected" copy on already-owned card', () => {
  const ctx = loadAppContext();
  ctx.fireDomReady();
  const card = {
    id: 'c-base-priced',
    display: 3,
    owner: 'Kandy',
    set: '2026 Topps Chrome Marvel',
    cardNum: '#199',
    character: 'Wolverine',
    subset: 'Base',
    parallel: 'Gold Wave Refractor',
    serial: '12/50',
    printRun: 50,
    format: 'Hobby',
    odds: '1:120',
    valLow: 250,
    valHigh: 350,
    grade: 'ACE 10 Gem Mint',
    tags: [],
    recommendedPath: 'assets/cards/display-3-chrome-hits/wolv_gold.jpg',
    missing: false
  };
  ctx.state.valuations = {
    version: 1,
    cards: { 'c-base-priced': { low: 280, high: 360, basis: 'verified-comp', note: 'Auto', updatedAt: 2000 } }
  };
  ctx.state.statusOverrides['c-base-priced'] = { missing: false, serial: '12/50', valLow: 400, valHigh: 500, valManual: true, updatedAt: 3000 };

  ctx.openCardModal(card, true);
  ctx.getEl('status-reset-val-btn').dispatch('click');
  // User changes mind and types a new manual value instead of saving the reset
  ctx.getEl('status-val-low-input').value = '420';
  ctx.getEl('status-val-low-input').dispatch('input');
  ctx.getEl('status-val-high-input').value = '480';
  ctx.getEl('status-val-high-input').dispatch('input');
  ctx.getEl('status-save-local-btn').dispatch('click');

  const saved = ctx.state.statusOverrides['c-base-priced'];
  assert.equal(saved.valManual, true, 'Typing new Low/High after Reset must cancel pendingValReset and save manual value');
  assert.equal(saved.valLow, 420);
  assert.equal(saved.valHigh, 480);
  assert.doesNotMatch(ctx.getEl('modal-status-msg').textContent, /Marked as Collected/i, 'Already-owned value edit must not announce Marked as Collected');
});

test('pollValuationWorkflowRun stops polling and re-enables buttons on HTTP 403/401', async () => {
  const scheduled = [];
  const ctx = loadAppContext({
    setTimeoutImpl: (fn) => { scheduled.push(fn); return scheduled.length; },
    fetchImpl: async (url) => {
      if (String(url).includes('/dispatches')) return { ok: true, status: 204 };
      return { ok: false, status: 403, json: async () => ({ message: 'Forbidden' }) };
    }
  });
  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'github_pat_fake', hasWrite: true };

  await ctx.dispatchValuationWorkflow('unpriced');
  assert.equal(ctx.isPolling(), true);
  assert.ok(scheduled.length > 0, 'Initial poll tick should be scheduled');

  // Run the first poll tick -> receives HTTP 403 -> must stop polling & re-enable buttons
  await scheduled[0]();
  assert.equal(ctx.isPolling(), false, 'Polling must stop immediately on HTTP 403');
  assert.equal(ctx.getEl('val-run-unpriced-btn').disabled, false);
  assert.equal(ctx.getEl('val-run-full-btn').disabled, false);
  assert.match(ctx.getEl('val-agent-status').innerHTML, /403|Actions/i);
});

test('dispatchValuationWorkflow supports high-value and single card_id modes and refreshes open #val-info-modal on completion', async () => {
  const scheduled = [];
  const sentBodies = [];
  const ctx = loadAppContext({
    setTimeoutImpl: (fn) => { scheduled.push(fn); return scheduled.length; },
    fetchImpl: async (url, opts) => {
      const u = String(url);
      if (u.includes('/dispatches')) {
        sentBodies.push(JSON.parse(opts.body));
        return { ok: true, status: 204 };
      }
      if (u.includes('/runs?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            workflow_runs: [{
              status: 'completed',
              conclusion: 'success',
              created_at: new Date().toISOString(),
              html_url: 'https://github.com/devkss/kandy-and-hope-marvel-vault/actions/runs/999'
            }]
          })
        };
      }
      if (u.includes('valuations.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            version: 1,
            asOfDate: '2026-12-20',
            fxRateUsdToGbp: 0.7815,
            stats: { verifiedComps: 1, tierComps: 0 },
            cards: {
              'd4-r5c4': {
                low: 410,
                high: 590,
                basis: 'verified-comp',
                note: 'Fresh Wolverine /50 comp',
                sourceTitle: 'Google Search Grounding',
                rationale: 'Updated live sold comp rationale for Wolverine 40/50.',
                comps: ['2026 Chrome Wolverine /50 Gold Speckle: $640 USD — eBay'],
                updatedAt: Date.UTC(2026, 11, 20)
              }
            }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  ctx.fireDomReady();
  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'github_pat_fake', hasWrite: true };

  // 1. high-value batch dispatch
  await ctx.dispatchValuationWorkflow('high-value');
  assert.deepEqual(sentBodies[0], { ref: 'main', inputs: { mode: 'high-value' } });
  assert.equal(ctx.getEl('val-run-highval-btn').disabled, true);
  assert.equal(ctx.getEl('val-info-reaudit-btn').disabled, true);
  await scheduled.pop()();
  assert.equal(ctx.getEl('val-run-highval-btn').disabled, false);

  // 2. single-card dispatch while #val-info-modal is open for that card
  ctx.state.valuations = { version: 1, cards: {} };
  const wolvCard = {
    id: 'd4-r5c4',
    display: 4,
    owner: 'Kandy',
    set: '2026 Topps Chrome Marvel',
    cardNum: '#FF-49',
    character: 'Wolverine',
    subset: 'Fanfare',
    parallel: 'Gold Speckle Refractor',
    serial: '40/50',
    printRun: 50,
    odds: '1:591 Hobby',
    valLow: 380,
    valHigh: 560,
    tags: [],
    missing: false
  };
  ctx.openValInfoModal(wolvCard);
  assert.doesNotMatch(ctx.getEl('val-info-rationale').textContent, /Updated live sold comp rationale/);

  await ctx.dispatchValuationWorkflow('single', { cardId: wolvCard.id, cardLabel: 'Wolverine (40/50)' });
  assert.deepEqual(sentBodies[1], { ref: 'main', inputs: { mode: 'single', card_id: 'd4-r5c4' } });
  assert.equal(ctx.getEl('val-info-reaudit-status').hidden, false);

  await scheduled.pop()();
  assert.match(ctx.getEl('val-info-rationale').textContent, /Updated live sold comp rationale/, 'Open #val-info-modal must refresh in-place when single-card audit completes');
  assert.match(ctx.getEl('val-info-prices').innerHTML, /£410/);
  assert.equal(ctx.getEl('val-info-reaudit-btn').disabled, false);
});

// ============================================================================
// Task 6: Shared .webp Image Helper, Photo Swap Cleanup & VAULT_IMPORT_BRIDGE
// ============================================================================

test('getCardFullImagePath resolves legacy .jpg, custom .webp, and filled slot photoExt .webp without extra 404s', () => {
  const ctx = loadAppContext();
  assert.equal(typeof ctx.getCardFullImagePath, 'function', 'getCardFullImagePath must be defined in js/app.js');

  const legacyJpgCard = {
    id: 'c-base-priced',
    folder: 'display-3-chrome-hits',
    baseFilename: 'wolv_gold',
    recommendedPath: 'assets/cards/display-3-chrome-hits/wolv_gold.jpg',
    missing: false
  };
  const customWebpCard = {
    id: 'custom-99',
    isCustom: true,
    folder: 'display-3-chrome-hits',
    baseFilename: 'custom_99',
    recommendedPath: 'assets/cards/display-3-chrome-hits/custom_99.webp',
    missing: false
  };
  const filledSlotCard = {
    id: 'c-missing',
    folder: 'display-1-moon-girl',
    baseFilename: 'mg_red',
    recommendedPath: 'assets/cards/display-1-moon-girl/mg_red.jpg',
    missing: true
  };

  assert.equal(ctx.getCardFullImagePath(legacyJpgCard), 'assets/cards/display-3-chrome-hits/wolv_gold.jpg');
  assert.equal(ctx.getCardFullImagePath(customWebpCard), 'assets/cards/display-3-chrome-hits/custom_99.webp');

  ctx.state.statusOverrides['c-missing'] = { missing: false, serial: '02/5', photoExt: 'webp', updatedAt: 1000 };
  assert.equal(ctx.getCardFullImagePath(filledSlotCard), 'assets/cards/display-1-moon-girl/mg_red.webp');

  // isOverrideMatchingBase must NOT prune photoExt: 'webp' overrides on owned .jpg base cards
  ctx.state.statusOverrides['c-base-priced'] = { missing: false, serial: '12/50', photoExt: 'webp', updatedAt: 1000 };
  assert.equal(ctx.isOverrideMatchingBase('c-base-priced', ctx.state.statusOverrides['c-base-priced']), false);

  // clearFailedImageCacheForCard must clear .webp, .jpg, and thumb .webp entries
  ctx.failedCardImageUrls.add('assets/cards/display-1-moon-girl/mg_red.webp');
  ctx.failedCardImageUrls.add('assets/cards/display-1-moon-girl/mg_red.webp?v=123');
  ctx.failedCardImageUrls.add('assets/cards/display-1-moon-girl/mg_red.jpg');
  ctx.failedCardImageUrls.add('assets/thumbs/display-1-moon-girl/mg_red.webp');
  ctx.clearFailedImageCacheForCard(filledSlotCard);
  assert.equal(ctx.failedCardImageUrls.size, 0, 'clearFailedImageCacheForCard must clear .webp, .jpg, and thumb URLs');

  // attachSmartImage must load .webp for filled slot and .jpg directly for legacy card (no extra 404 probe)
  const webpImg = { src: '', onload: null, onerror: null };
  ctx.attachSmartImage(webpImg, filledSlotCard, null, false);
  assert.equal(webpImg.src, 'assets/cards/display-1-moon-girl/mg_red.webp');

  ctx.state.statusOverrides['c-base-priced'] = undefined;
  const legacyImg = { src: '', onload: null, onerror: null };
  ctx.attachSmartImage(legacyImg, legacyJpgCard, null, false);
  assert.equal(legacyImg.src, 'assets/cards/display-3-chrome-hits/wolv_gold.jpg');

  // Editing serial on filled .webp slot via applyPendingCardStatus must preserve photoExt: 'webp'
  ctx.openCardModal(filledSlotCard, false);
  ctx.getEl('status-serial-input').value = '03/5';
  ctx.applyPendingCardStatus(filledSlotCard);
  assert.equal(ctx.state.statusOverrides['c-missing'].photoExt, 'webp');
  assert.equal(ctx.state.statusOverrides['c-missing'].serial, '03/5');
});

test('window.VAULT_IMPORT_BRIDGE exposes full contract with zero GBP helpers and updates state cleanly', async () => {
  const sentDispatches = [];
  const ctx = loadAppContext({
    fetchImpl: async (url, opts) => {
      const u = String(url);
      if (u.includes('import-manifest.json')) {
        return { ok: false, status: 404 };
      }
      if (u.includes('checklist-ref.json')) {
        return { ok: true, status: 200, json: async () => ({ base: {}, baseParallels: {}, insertParallels: {} }) };
      }
      if (u.includes('/dispatches')) {
        sentDispatches.push(JSON.parse(opts.body));
        return { ok: true, status: 204 };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_owner', hasWrite: true };
  ctx.state.animationsPaused = true;

  const bridge = ctx.getBridge();
  assert.ok(bridge, 'window.VAULT_IMPORT_BRIDGE must be defined');

  const requiredFns = [
    'getCatalogSnapshot',
    'loadImportManifest',
    'hasGitHubEditPermissions',
    'getGitHubConfig',
    'applyCommittedBatch',
    'dispatchUnpricedRevaluation',
    'openModalDialog',
    'closeModalDialog',
    'showToast',
    'burstConfetti',
    'getCardFullImagePath',
    'getThumbRepoPath',
    'getCardSerial',
    'isCardMissing',
    'attachSmartImage',
    'ensureChecklistRefLoaded'
  ];
  for (const name of requiredFns) {
    assert.equal(typeof bridge[name], 'function', `Missing bridge method: ${name}`);
  }

  // Strict money-free separation
  for (const forbidden of ['fmtGBP', 'getCardValMeta', 'getCardValBounds', 'cardVal', 'sumVals']) {
    assert.equal(forbidden in bridge, false, `Bridge must not expose money helper ${forbidden}`);
  }

  // Shallow config copy
  const cfg = bridge.getGitHubConfig();
  assert.deepEqual({ ...cfg }, { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_owner' });
  cfg.token = 'mutated';
  assert.equal(ctx.state.gh.token, 'ghp_owner');

  // 404 import manifest returns clean empty manifest
  const manifest = await bridge.loadImportManifest();
  assert.deepEqual(JSON.parse(JSON.stringify(manifest)), { version: 1, updatedAt: 0, sourceHashes: {}, cropDHashes: {} });

  // Catalog snapshot
  const snap = await bridge.getCatalogSnapshot();
  assert.ok(snap.checklistRef);
  assert.ok(Array.isArray(snap.displays));
  assert.ok(Array.isArray(snap.baseCards));
  assert.ok(Array.isArray(snap.cards));

  // applyCommittedBatch clears ghKnownShas, marks recentUploads, syncs CARDS
  const shaKeyCustom = ctx.getShaCacheKey('devkss', 'kandy-and-hope-marvel-vault', 'main', 'js/custom-cards.json');
  const shaKeyStatus = ctx.getShaCacheKey('devkss', 'kandy-and-hope-marvel-vault', 'main', 'js/collection-status.json');
  const shaKeyManifest = ctx.getShaCacheKey('devkss', 'kandy-and-hope-marvel-vault', 'main', 'js/import-manifest.json');
  ctx.ghKnownShas[shaKeyCustom] = 'old-1';
  ctx.ghKnownShas[shaKeyStatus] = 'old-2';
  ctx.ghKnownShas[shaKeyManifest] = 'old-3';

  const newCustom = {
    id: 'custom-new-1',
    display: 3,
    owner: 'Kandy',
    set: '2026 Topps Chrome Marvel',
    cardNum: '#13',
    character: 'Black Cat',
    parallel: 'Purple X-Fractor',
    serial: '72/75',
    printRun: 75,
    tags: [],
    folder: 'display-3-chrome-hits',
    baseFilename: 'custom_bc',
    recommendedPath: 'assets/cards/display-3-chrome-hits/custom_bc.webp',
    missing: false,
    isCustom: true
  };
  await bridge.applyCommittedBatch({
    updatedCustomStore: { cards: [newCustom], deletedIds: [] },
    updatedStatusOverrides: { 'c-missing': { missing: false, serial: '01/5', photoExt: 'webp', updatedAt: 999 } },
    uploadedImagePaths: ['assets/cards/display-3-chrome-hits/custom_bc.webp', 'assets/thumbs/display-3-chrome-hits/custom_bc.webp']
  });

  assert.equal(ctx.ghKnownShas[shaKeyCustom], undefined);
  assert.equal(ctx.ghKnownShas[shaKeyStatus], undefined);
  assert.equal(ctx.ghKnownShas[shaKeyManifest], undefined);
  assert.ok(ctx.state.recentUploads['assets/cards/display-3-chrome-hits/custom_bc.webp'] > 0);
  assert.ok(ctx.getCards().some(c => c.id === 'custom-new-1'));
  assert.equal(ctx.state.statusOverrides['c-missing'].photoExt, 'webp');

  // dispatchUnpricedRevaluation triggers revalue-vault.yml with mode: 'unpriced'
  await bridge.dispatchUnpricedRevaluation();
  assert.deepEqual(JSON.parse(JSON.stringify(sentDispatches[0])), { ref: 'main', inputs: { mode: 'unpriced' } });
});

test('single-card Photo Swap clears stale photoExt webp when saving .jpg on a filled data.js slot', async () => {
  const putCalls = [];
  class MockImage {
    set src(_v) {
      queueMicrotask(() => { if (typeof this.onerror === 'function') this.onerror(); });
    }
  }
  const ctx = loadAppContext({
    ImageImpl: MockImage,
    fetchImpl: async (url, opts) => {
      const u = String(url);
      if (opts && opts.method === 'PUT') {
        putCalls.push({ url: u, body: JSON.parse(opts.body) });
        return { ok: true, status: 200, json: async () => ({ content: { sha: 'new-sha' } }) };
      }
      if (u.includes('/contents/')) {
        return { ok: true, status: 200, json: async () => ([{ path: 'js/collection-status.json', sha: 'old-status-sha' }]) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  ctx.fireDomReady();
  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_owner', hasWrite: true };
  ctx.state.animationsPaused = true;
  ctx.state.statusOverrides['c-missing'] = { missing: false, serial: '01/5', photoExt: 'webp', updatedAt: 100 };

  const filledSlot = {
    id: 'c-missing',
    display: 1,
    owner: 'Hope',
    set: '2026 Topps Chrome Marvel',
    cardNum: '#138',
    character: 'Moon Girl',
    subset: 'Base',
    parallel: 'Red Refractor',
    serial: '/5',
    printRun: 5,
    tags: [],
    folder: 'display-1-moon-girl',
    baseFilename: 'mg_red',
    recommendedPath: 'assets/cards/display-1-moon-girl/mg_red.jpg',
    missing: true
  };
  ctx.openCardModal(filledSlot, false);
  assert.equal(ctx.getEl('modal-filepath').textContent, 'assets/cards/display-1-moon-girl/mg_red.webp');

  ctx.state.stagedCardPhoto = {
    rawBlob: new Blob(['fake'], { type: 'image/jpeg' }),
    previewUrl: '',
    outBlob: new Blob(['jpg-bytes'], { type: 'image/jpeg' }),
    outBase64: 'SlBHLUJZVEVT'
  };

  await ctx.getEl('modal-save-gh-btn').dispatch('click');
  // Allow async click handler to settle
  await new Promise(r => setTimeout(r, 30));

  assert.equal('photoExt' in (ctx.state.statusOverrides['c-missing'] || {}), false, `Stale photoExt: webp must be cleared after single-card .jpg swap (status=${ctx.getEl('modal-upload-status').textContent})`);
  const statusPut = putCalls.find(c => c.url.includes('js/collection-status.json'));
  assert.ok(statusPut, 'js/collection-status.json must be synced to clear stale photoExt: webp');
  const decodedStatus = JSON.parse(Buffer.from(statusPut.body.content, 'base64').toString('utf8'));
  assert.equal('photoExt' in (decodedStatus['c-missing'] || {}), false);
  assert.equal(ctx.getEl('modal-filepath').textContent, 'assets/cards/display-1-moon-girl/mg_red.jpg');
});

test('applyCommittedBatch preserves unsynced local custom card and status override and exposes hasPendingLocalDrift', async () => {
  const ctx = loadAppContext();
  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_owner', hasWrite: true };
  ctx.state.animationsPaused = true;

  // Seed loaded remote state and unsynced local edits on unrelated cards
  ctx.state.remoteCustomStore = { cards: [], deletedIds: [] };
  ctx.state.remoteCustomLoaded = true;
  ctx.state.customStore = {
    cards: [
      {
        id: 'custom-local-only',
        display: 3,
        owner: 'Kandy',
        set: '2026 Topps Chrome Marvel',
        cardNum: '#25',
        character: 'Nightcrawler',
        parallel: 'Blue Refractor',
        serial: '10/150',
        printRun: 150,
        tags: [],
        folder: 'display-3-chrome-hits',
        baseFilename: 'custom_nc',
        recommendedPath: 'assets/cards/display-3-chrome-hits/custom_nc.jpg',
        missing: false,
        isCustom: true,
        updatedAt: 500
      }
    ],
    deletedIds: []
  };
  ctx.state.remoteStatusOverrides = {
    'c-legacy-zero': { missing: false, serial: 'Unnumbered', updatedAt: 100 }
  };
  ctx.state.remoteStatusLoaded = true;
  ctx.state.statusOverrides = {
    'c-legacy-zero': { missing: false, serial: 'Unnumbered', updatedAt: 100 },
    'c-base-priced': { missing: false, serial: '01/50', updatedAt: 550 }
  };

  const bridge = ctx.getBridge();
  assert.equal(typeof bridge.hasPendingLocalDrift, 'function', 'hasPendingLocalDrift must be exposed on VAULT_IMPORT_BRIDGE');
  assert.equal(bridge.hasPendingLocalDrift(), true);

  await bridge.applyCommittedBatch({
    updatedCustomStore: {
      cards: [
        {
          id: 'custom-batch-committed',
          display: 3,
          owner: 'Kandy',
          set: '2026 Topps Chrome Marvel',
          cardNum: '#13',
          character: 'Black Cat',
          parallel: 'Purple X-Fractor',
          serial: '72/75',
          printRun: 75,
          tags: [],
          folder: 'display-3-chrome-hits',
          baseFilename: 'custom_bc',
          recommendedPath: 'assets/cards/display-3-chrome-hits/custom_bc.webp',
          missing: false,
          isCustom: true,
          updatedAt: 900
        }
      ],
      deletedIds: []
    },
    updatedStatusOverrides: {
      'c-legacy-zero': { missing: false, serial: 'Unnumbered', updatedAt: 100 },
      'c-missing': { missing: false, serial: '03/5', photoExt: 'webp', updatedAt: 900 }
    },
    uploadedImagePaths: ['assets/cards/display-3-chrome-hits/custom_bc.webp']
  });

  // Batch items applied cleanly
  const customIds = ctx.state.customStore.cards.map(c => c.id);
  assert.ok(customIds.includes('custom-batch-committed'));
  assert.equal(ctx.state.statusOverrides['c-missing'].photoExt, 'webp');

  // Unsynced local-only items preserved in local state while remote snapshots match committed remote
  assert.ok(customIds.includes('custom-local-only'), 'Unsynced local-only custom card must be preserved');
  assert.equal(ctx.state.statusOverrides['c-base-priced'].serial, '01/50', 'Unsynced local status override must be preserved');
  assert.equal(ctx.state.remoteCustomStore.cards.some(c => c.id === 'custom-local-only'), false);
  assert.equal('c-base-priced' in ctx.state.remoteStatusOverrides, false);
  assert.equal(bridge.hasPendingLocalDrift(), true);
});

test('re-entrant withRepoCommitLock around applyCommittedBatch completes without deadlock and clears ghKnownShas', async () => {
  const ctx = loadAppContext();
  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_owner', hasWrite: true };
  ctx.state.animationsPaused = true;

  const shaKeyCustom = ctx.getShaCacheKey('devkss', 'kandy-and-hope-marvel-vault', 'main', 'js/custom-cards.json');
  const shaKeyStatus = ctx.getShaCacheKey('devkss', 'kandy-and-hope-marvel-vault', 'main', 'js/collection-status.json');
  const shaKeyManifest = ctx.getShaCacheKey('devkss', 'kandy-and-hope-marvel-vault', 'main', 'js/import-manifest.json');
  ctx.ghKnownShas[shaKeyCustom] = 'sha-c';
  ctx.ghKnownShas[shaKeyStatus] = 'sha-s';
  ctx.ghKnownShas[shaKeyManifest] = 'sha-m';

  const bridge = ctx.getBridge();
  const order = [];
  const lockPromise = bridge.withRepoCommitLock(async () => {
    order.push('lock-enter');
    await bridge.applyCommittedBatch({
      updatedCustomStore: { cards: [], deletedIds: [] },
      updatedStatusOverrides: {},
      uploadedImagePaths: []
    });
    order.push('after-apply');
    return 'ok';
  });

  const result = await Promise.race([
    lockPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Deadlock detected in re-entrant withRepoCommitLock')), 250))
  ]);
  assert.equal(result, 'ok');
  assert.deepEqual(order, ['lock-enter', 'after-apply']);
  assert.equal(ctx.ghKnownShas[shaKeyCustom], undefined);
  assert.equal(ctx.ghKnownShas[shaKeyStatus], undefined);
  assert.equal(ctx.ghKnownShas[shaKeyManifest], undefined);

  // Standalone applyCommittedBatch auto-acquires lock and waits behind an active ghWriteQueues entry
  let releaseGate;
  let applyFinished = false;
  ctx.ghKnownShas[shaKeyStatus] = 'sha-pending';
  ctx.ghWriteQueues['js/collection-status.json'] = new Promise(resolve => { releaseGate = resolve; });
  const standalonePromise = bridge.applyCommittedBatch({
    updatedCustomStore: { cards: [], deletedIds: [] },
    updatedStatusOverrides: {},
    uploadedImagePaths: []
  }).then(() => { applyFinished = true; });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(applyFinished, false, 'Standalone applyCommittedBatch must wait for active overlay write queue');
  releaseGate();
  await standalonePromise;
  assert.equal(applyFinished, true);
  assert.equal(ctx.ghKnownShas[shaKeyStatus], undefined);
});

test('single-card Photo Swap surfaces saveCustomCardsToGitHub failure when recommendedPath changes from .webp to .jpg', async () => {
  class MockImage {
    set src(_v) {
      queueMicrotask(() => { if (typeof this.onerror === 'function') this.onerror(); });
    }
  }
  const ctx = loadAppContext({
    ImageImpl: MockImage,
    fetchImpl: async (url, opts) => {
      const u = String(url);
      if (opts && opts.method === 'PUT') {
        if (u.includes('js/custom-cards.json')) {
          return { ok: false, status: 500, json: async () => ({ message: 'custom-cards.json sync boom' }) };
        }
        return { ok: true, status: 200, json: async () => ({ content: { sha: 'new-sha' } }) };
      }
      if (u.includes('/contents/')) {
        return { ok: true, status: 200, json: async () => ([{ path: 'js/custom-cards.json', sha: 'old-custom-sha' }]) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  ctx.fireDomReady();
  ctx.state.gh = { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_owner', hasWrite: true };
  ctx.state.animationsPaused = true;

  const customWebp = {
    id: 'custom-webp-swap',
    display: 3,
    owner: 'Kandy',
    set: '2026 Topps Chrome Marvel',
    cardNum: '#13',
    character: 'Black Cat',
    subset: 'Base Parallel',
    parallel: 'Purple X-Fractor',
    serial: '72/75',
    printRun: 75,
    tags: [],
    folder: 'display-3-chrome-hits',
    baseFilename: 'custom_bc',
    recommendedPath: 'assets/cards/display-3-chrome-hits/custom_bc.webp',
    hasPhoto: true,
    missing: false,
    isCustom: true
  };
  ctx.state.customStore = { cards: [customWebp], deletedIds: [] };
  ctx.syncCardsArray();
  ctx.openCardModal(customWebp, false);

  ctx.state.stagedCardPhoto = {
    rawBlob: new Blob(['fake'], { type: 'image/jpeg' }),
    previewUrl: '',
    outBlob: new Blob(['jpg-bytes'], { type: 'image/jpeg' }),
    outBase64: 'SlBHLUJZVEVT'
  };

  await ctx.getEl('modal-save-gh-btn').dispatch('click');
  await new Promise(r => setTimeout(r, 30));

  const statusEl = ctx.getEl('modal-upload-status');
  assert.match(statusEl.textContent, /Upload failed.*custom-cards\.json sync boom/i, 'Failure syncing recommendedPath change must surface to modal-upload-status');
  assert.match(statusEl.className, /\berr\b/);
});

// ============================================================================
// Task 7: Import Studio Review Queue UI, .gh-only Gating, Zero-GBP & V1.24 Bump
// ============================================================================

test('index.html gates #open-import-studio-btn with .gh-only, keeps Load Folder, lazy-loads importer, and isolates #import-studio-modal from GBP', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

  // 1. Owner-only button next to #add-card-btn inside .top-actions
  const btnMatch = html.match(/<button\b[^>]*id="open-import-studio-btn"[^>]*>/i);
  assert.ok(btnMatch, '#open-import-studio-btn must exist in index.html');
  assert.match(btnMatch[0], /class="[^"]*\bgh-only\b[^"]*"/, '#open-import-studio-btn must carry class gh-only');
  const addIdx = html.indexOf('id="add-card-btn"');
  const impIdx = html.indexOf('id="open-import-studio-btn"');
  assert.ok(addIdx !== -1 && impIdx > addIdx && impIdx - addIdx < 260, '#open-import-studio-btn must appear right next to #add-card-btn');
  assert.ok(html.includes('id="load-folder-btn"'), 'Existing #load-folder-btn must remain intact');

  // 2. Zero eager importer JS or OpenCV.js script tags in index.html
  assert.doesNotMatch(html, /<script\b[^>]*src="[^"]*js\/importer\//i, 'index.html must not eagerly load js/importer/*');
  assert.doesNotMatch(html, /<script\b[^>]*src="[^"]*opencv/i, 'index.html must not eagerly load OpenCV.js');

  // 3. #import-studio-modal exists with strict money-free isolation
  const modalStart = html.indexOf('id="import-studio-modal"');
  assert.ok(modalStart !== -1, '#import-studio-modal must exist in index.html');
  const nextTopBtnIdx = html.indexOf('id="back-to-top-btn"', modalStart);
  const modalSlice = html.slice(modalStart, nextTopBtnIdx !== -1 ? nextTopBtnIdx : html.length);
  assert.equal(modalSlice.includes('£'), false, '#import-studio-modal markup must contain zero £ currency strings');
  assert.doesNotMatch(modalSlice, /val-low|val-high|val-kpi|val-basis/i, '#import-studio-modal must contain zero valuation fields or badges');
  assert.ok(modalSlice.includes('id="import-choose-folder-btn"'), 'Missing Choose Folder button');
  assert.ok(modalSlice.includes('id="import-choose-files-btn"'), 'Missing Choose Files button');
  assert.ok(modalSlice.includes('id="import-set-select"'), 'Missing Default Set Selector');
  assert.ok(modalSlice.includes('id="import-write-local-chk"'), 'Missing optional local write-back checkbox');
  assert.match(modalSlice, /id="import-write-local-chk"(?![^>]*\bchecked\b)/i, 'Local write-back checkbox must be unchecked by default');
  assert.ok(modalSlice.includes('id="import-commit-btn"'), 'Missing Commit CTA button');
  assert.ok(modalSlice.includes('id="import-export-xml-btn"'), 'Missing Export XML Manifest button');
  assert.ok(modalSlice.includes('id="import-price-new-btn"'), 'Missing post-commit Price Newly Imported Cards button');
});

test('js/importer/studio.js enforces strict money-free isolation, top-level filtering, commit lock, and baseCards manifest pruning', () => {
  const studioPath = path.join(process.cwd(), 'js', 'importer', 'studio.js');
  assert.equal(fs.existsSync(studioPath), true, 'js/importer/studio.js must exist');
  const src = fs.readFileSync(studioPath, 'utf8');

  assert.match(src, /export\s+async\s+function\s+openImportStudio\s*\(/, 'studio.js must export async function openImportStudio()');
  assert.equal(src.includes('£'), false, 'studio.js must contain zero £ currency strings');
  for (const forbidden of ['fmtGBP', 'getCardValMeta', 'getCardValBounds', 'cardVal(', 'sumVals(']) {
    assert.equal(src.includes(forbidden), false, `studio.js must not reference ${forbidden}`);
  }
  assert.ok(src.includes('isTopLevelFileEntry'), 'studio.js must enforce top-level file filtering via isTopLevelFileEntry');
  assert.ok(src.includes('withRepoCommitLock'), 'studio.js must wrap commitImportBatch + applyCommittedBatch inside withRepoCommitLock');
  assert.ok(src.includes('baseCards:'), 'studio.js must pass baseCards to commitImportBatch for manifest pruning');
  assert.ok(src.includes('hasPendingLocalDrift'), 'studio.js must check bridge.hasPendingLocalDrift()');
  assert.ok(src.includes('dispatchUnpricedRevaluation'), 'studio.js must wire post-commit button to dispatchUnpricedRevaluation()');
});

test('All V1.24 release version markers match across index.html (7), js/app.js (2), and DESIGN.md', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(process.cwd(), 'js', 'app.js'), 'utf8');
  const designMd = fs.readFileSync(path.join(process.cwd(), 'DESIGN.md'), 'utf8');

  // 7 markers in index.html
  assert.match(html, /SPA Shell \(V1\.24\)/, 'index.html header comment must be V1.24');
  assert.match(html, /href="css\/styles\.css\?v=1\.24"/, 'css/styles.css query must be ?v=1.24');
  assert.match(html, /src="js\/data\.js\?v=1\.24"/, 'js/data.js query must be ?v=1.24');
  assert.match(html, /src="js\/bios\.js\?v=1\.24"/, 'js/bios.js query must be ?v=1.24');
  assert.match(html, /src="js\/app\.js\?v=1\.24"/, 'js/app.js query must be ?v=1.24');
  assert.match(html, /id="app-version-pill"[^>]*>V1\.24</, '#app-version-pill must show V1.24');
  assert.match(html, /id="about-version-num"[^>]*>V1\.24</, '#about-version-num must show V1.24');

  // 2 markers in js/app.js
  assert.match(appJs, /Main Application Engine \(V1\.24\)/, 'js/app.js header comment must be V1.24');
  assert.match(appJs, /const APP_VERSION = 'V1\.24';/, 'APP_VERSION must be V1.24');

  // DESIGN.md marker & updated architecture references
  assert.match(designMd, /\*\*Current Version:\*\* `V1\.24`/, 'DESIGN.md current version must be V1.24');
  assert.ok(designMd.includes('#import-studio-modal'), 'DESIGN.md must document Modal 8 (#import-studio-modal)');
  assert.ok(designMd.includes('src/worker.js'), 'DESIGN.md must document src/worker.js');
  assert.ok(designMd.includes('js/importer/'), 'DESIGN.md must document js/importer/');
  assert.ok(designMd.includes('js/import-manifest.json'), 'DESIGN.md must document js/import-manifest.json');
  assert.ok(designMd.includes('scripts/build-cf-output.mjs'), 'DESIGN.md must document scripts/build-cf-output.mjs');
});

test('Task 7 review fixes: relative studio import, real-vault-card guard, rotated serialBox, soft-skip precedence, reprocess timer cleanup, and WCAG active tab contrast', () => {
  const appJs = fs.readFileSync(path.join(process.cwd(), 'js', 'app.js'), 'utf8');
  const studioJs = fs.readFileSync(path.join(process.cwd(), 'js', 'importer', 'studio.js'), 'utf8');
  const css = fs.readFileSync(path.join(process.cwd(), 'css', 'styles.css'), 'utf8');

  // 1. Dynamic import inside js/app.js resolves relative to js/app.js (not index.html)
  assert.ok(appJs.includes("import('./importer/studio.js?v='"), 'js/app.js must import ./importer/studio.js?v=');
  assert.equal(appJs.includes('./js/importer/studio.js'), false, 'js/app.js must not import ./js/importer/studio.js');

  // 2. isRealVaultCard guard + within-batch sets matchedCard = null
  assert.match(studioJs, /function\s+isRealVaultCard\s*\(\s*card\s*\)\s*\{\s*return\s+Boolean\(\s*card\s*&&\s*card\.id\s*&&\s*card\.folder\s*&&\s*card\.baseFilename\s*\)/);
  assert.match(studioJs, /matchedCard\s*=\s*layer3\.tier\s*===\s*'within-batch'\s*\?\s*null\s*:/);
  assert.match(studioJs, /function\s+populateExistingMatchPanel[\s\S]{0,200}isRealVaultCard\(item\.matchedCard\)/);
  assert.match(studioJs, /function\s+syncActionSelectOptions[\s\S]{0,200}isRealVaultCard\(item\.matchedCard\)/);
  assert.match(studioJs, /function\s+renderSkippedPane[\s\S]{0,600}isRealVaultCard\(it\.matchedCard\)/);

  // 3. Rotated serialBoxNorm passed to mountCropEditorCanvas
  assert.match(studioJs, /import\s*\{[^}]*\btransformNormalizedBox\b[^}]*\}\s*from\s*'\.\/vision-crop\.js'/);
  assert.match(studioJs, /serialBoxNorm:\s*transformNormalizedBox\(item\.aiResult\?\.serialBox,\s*item\.rotationDeg\s*\|\|\s*0\)/);

  // 4. Tier D does not override graded-slab or unnumbered-kandy-base soft-skip defaults
  assert.match(
    studioJs,
    /if\s*\(layer3\.tier\s*===\s*'D'\)\s*\{[\s\S]{0,260}graded-slab[\s\S]{0,120}unnumbered-kandy-base[\s\S]{0,120}if\s*\(!isSoftSkip\)\s*\{\s*action\s*=\s*'fill-slot';\s*\}/
  );

  // 5. promoteSkippedItemToReview cancels pending crop editor / debounce timer before awaiting reprocessItemImage
  assert.match(
    studioJs,
    /async\s+function\s+promoteSkippedItemToReview[\s\S]{0,260}destroyCropEditor\(\);[\s\S]*?await\s+reprocessItemImage\(item\)/
  );

  // 6. Active queue tab gradient uses #0e7490 (WCAG AA >= 4.5:1 on white)
  const activeTabRule = css.match(/\.import-qtab\.active\s*\{[^}]*\}/);
  assert.ok(activeTabRule, '.import-qtab.active rule must exist in css/styles.css');
  assert.ok(activeTabRule[0].includes('#0e7490'), '.import-qtab.active must use #0e7490');
  assert.equal(activeTabRule[0].includes('#0891b2'), false, '.import-qtab.active must not use #0891b2');
});
