import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { createWorkerHandler } from '../src/worker.js';
import { buildCloudflareOutput } from './build-cf-output.mjs';
import {
  normalizeNameKey,
  parseSerialText,
  extractFilenameHints,
  resolveCardMatch
} from '../js/importer/catalog-matcher.js';
import {
  isTopLevelFileEntry,
  checkLayer0Skip,
  computeSha256Hex,
  hammingDistanceHex64,
  buildVaultDedupeIndex,
  checkLayer1Sha256,
  checkLayer2DHash,
  checkLayer3And4Canonical,
  pruneImportManifest
} from '../js/importer/dedupe.js';
import {
  getSetAbbreviation,
  sanitizeCharacterForFilename,
  formatSafeSerial,
  buildStandardExportFilename,
  escapeXml,
  buildImportXmlManifest,
  formatManifestFilename,
  downloadXmlManifest,
  writeApprovedOutputsToFolder
} from '../js/importer/xml-export.js';
import {
  transformNormalizedBox,
  transformNormalizedQuad,
  expandNormalizedBox,
  detectAlreadyCropped,
  validateQuadGeometry,
  computeHomographyMatrix,
  warpRgbaPureJs,
  computeDHashFromRgba,
  applyPureJsEnhancement,
  resolveWarpMode
} from '../js/importer/vision-crop.js';
import { commitImportBatch } from '../js/importer/github-batch.js';

const TEST_PAT = 'ghp_secretTestOwnerToken1234567890';
const TEST_GEMINI_KEY = 'AIzaSyFakeSecretGeminiKeyValue987654321';
const ALLOWED_REPO = 'devkss/kandy-and-hope-marvel-vault';

const SAMPLE_IDENTIFY_RESULT = {
  setName: '2026 Topps Chrome Marvel',
  displayId: 101,
  subsetName: 'Fanfare',
  character: 'Wolverine',
  artist: null,
  parallelGuess: 'Fanfare — Gold Speckle Refractor',
  serialText: '40/50',
  printRun: 50,
  orientation: 'portrait',
  rotationDegrees: 0,
  caseType: 'penny-sleeve',
  cardBox: [112, 248, 938, 725],
  cardQuad: [[112, 248], [116, 722], [938, 725], [934, 245]],
  serialBox: [178, 286, 224, 370],
  confidence: {
    set: 0.99,
    subset: 0.98,
    character: 0.99,
    parallel: 0.94,
    serial: 0.97
  },
  notes: 'Gold speckle chrome border, FANFARE badge top-right, stamped 40/50 under MARVEL.'
};

function makeJsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

function makeIdentifyRequest({
  method = 'POST',
  url = 'https://marvel.biddyboo.co.uk/api/identify-card',
  token = TEST_PAT,
  body = { imageBase64: 'UklGRg==', mimeType: 'image/webp', sourceFilename: 'Fanfare Wolverine 40_50.JPG', folderHint: 'Chrome' },
  rawBody = null,
  extraHeaders = {}
} = {}) {
  const headers = new Headers(extraHeaders);
  if (token !== null && token !== undefined) {
    headers.set('Authorization', token.startsWith('Basic ') ? token : `Bearer ${token}`);
  }
  if (method === 'POST' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = rawBody !== null ? rawBody : JSON.stringify(body);
  }
  return new Request(url, init);
}

function createMockFetch({
  ghHandler = null,
  geminiHandler = null
} = {}) {
  const state = {
    ghCalls: 0,
    geminiCalls: 0,
    lastGhUrl: null,
    lastGhHeaders: null,
    lastGeminiUrl: null,
    lastGeminiHeaders: null,
    lastGeminiBody: null
  };

  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = new Headers(init.headers || {});

    if (url.startsWith('https://api.github.com/repos/')) {
      state.ghCalls++;
      state.lastGhUrl = url;
      state.lastGhHeaders = headers;
      if (ghHandler) return ghHandler(url, init, state.ghCalls);
      return makeJsonResponse({ full_name: ALLOWED_REPO, permissions: { pull: true, push: true } });
    }

    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      state.geminiCalls++;
      state.lastGeminiUrl = url;
      state.lastGeminiHeaders = headers;
      state.lastGeminiBody = init.body ? JSON.parse(init.body) : null;
      if (geminiHandler) return geminiHandler(url, init, state.geminiCalls);
      return makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(SAMPLE_IDENTIFY_RESULT) }]
            }
          }
        ]
      });
    }

    throw new Error(`Unexpected fetch URL in test: ${url}`);
  };

  return { fetchImpl, state };
}

const DEFAULT_ENV = {
  GEMINI_API_KEY: TEST_GEMINI_KEY,
  ALLOWED_REPO,
  ASSETS: {
    fetch: async (req) => new Response(`ASSET:${new URL(req.url).pathname}`, { status: 200 })
  }
};

test('POST /api/identify-card rejects non-POST requests with 405 and zero Gemini calls', async () => {
  const { fetchImpl, state } = createMockFetch();
  const worker = createWorkerHandler({ fetchImpl });

  const res = await worker.fetch(makeIdentifyRequest({ method: 'GET' }), DEFAULT_ENV, {});
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'POST');
  assert.equal(state.ghCalls, 0);
  assert.equal(state.geminiCalls, 0);
});

test('POST /api/identify-card rejects missing, malformed, and invalid PATs with 401 without echoing secrets', async () => {
  const { fetchImpl, state } = createMockFetch({
    ghHandler: () => makeJsonResponse({ message: `Bad credentials ${TEST_PAT}` }, 401)
  });
  const worker = createWorkerHandler({ fetchImpl });

  const missingRes = await worker.fetch(makeIdentifyRequest({ token: null }), DEFAULT_ENV, {});
  assert.equal(missingRes.status, 401);
  assert.equal(state.ghCalls, 0);
  assert.equal(state.geminiCalls, 0);

  const malformedRes = await worker.fetch(makeIdentifyRequest({ token: `Basic ${TEST_PAT}` }), DEFAULT_ENV, {});
  assert.equal(malformedRes.status, 401);
  const malformedText = await malformedRes.text();
  assert.equal(malformedText.includes(TEST_PAT), false);
  assert.equal(state.ghCalls, 0);
  assert.equal(state.geminiCalls, 0);

  const badPatRes = await worker.fetch(makeIdentifyRequest({ token: TEST_PAT }), DEFAULT_ENV, {});
  assert.equal(badPatRes.status, 401);
  const badPatText = await badPatRes.text();
  assert.equal(badPatText.includes(TEST_PAT), false);
  assert.equal(badPatText.includes(TEST_GEMINI_KEY), false);
  assert.equal(state.ghCalls, 1);
  assert.equal(state.geminiCalls, 0);
});

test('POST /api/identify-card rejects read-only and non-push PATs with 403 and zero Gemini calls', async () => {
  const { fetchImpl, state } = createMockFetch({
    ghHandler: () => makeJsonResponse({ full_name: ALLOWED_REPO, permissions: { pull: true, push: false } }, 200)
  });
  const worker = createWorkerHandler({ fetchImpl });

  const res = await worker.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res.status, 403);
  const text = await res.text();
  assert.equal(text.includes(TEST_PAT), false);
  assert.equal(text.includes(TEST_GEMINI_KEY), false);
  assert.equal(state.ghCalls, 1);
  assert.equal(state.geminiCalls, 0);
});

test('POST /api/identify-card rejects payloads over 2 MB with 413 and zero Gemini calls', async () => {
  const { fetchImpl, state } = createMockFetch();
  const worker = createWorkerHandler({ fetchImpl });

  const oversized = JSON.stringify({ imageBase64: 'A'.repeat(2 * 1024 * 1024 + 64), mimeType: 'image/webp' });
  const res = await worker.fetch(makeIdentifyRequest({ rawBody: oversized }), DEFAULT_ENV, {});
  assert.equal(res.status, 413);
  assert.equal(state.geminiCalls, 0);

  const headerRes = await worker.fetch(
    makeIdentifyRequest({
      body: { imageBase64: 'UklGRg==', mimeType: 'image/webp' },
      extraHeaders: { 'Content-Length': String(2 * 1024 * 1024 + 1) }
    }),
    DEFAULT_ENV,
    {}
  );
  assert.equal(headerRes.status, 413);
  assert.equal(state.geminiCalls, 0);
});

test('POST /api/identify-card rejects invalid JSON, missing imageBase64, and bad mimeType with 400', async () => {
  const { fetchImpl, state } = createMockFetch();
  const worker = createWorkerHandler({ fetchImpl });

  const badJsonRes = await worker.fetch(makeIdentifyRequest({ rawBody: '{not json' }), DEFAULT_ENV, {});
  assert.equal(badJsonRes.status, 400);

  const missingImgRes = await worker.fetch(makeIdentifyRequest({ body: { mimeType: 'image/webp' } }), DEFAULT_ENV, {});
  assert.equal(missingImgRes.status, 400);

  const badMimeRes = await worker.fetch(makeIdentifyRequest({ body: { imageBase64: 'UklGRg==', mimeType: 'image/svg+xml' } }), DEFAULT_ENV, {});
  assert.equal(badMimeRes.status, 400);

  assert.equal(state.geminiCalls, 0);
});

test('POST /api/identify-card returns 503 when GEMINI_API_KEY is missing and never calls Gemini', async () => {
  const { fetchImpl, state } = createMockFetch();
  const worker = createWorkerHandler({ fetchImpl });

  const envWithoutKey = { ALLOWED_REPO, ASSETS: DEFAULT_ENV.ASSETS };
  const res = await worker.fetch(makeIdentifyRequest(), envWithoutKey, {});
  assert.equal(res.status, 503);
  const text = await res.text();
  assert.equal(text.includes(TEST_PAT), false);
  assert.equal(state.geminiCalls, 0);
});

test('POST /api/identify-card returns §7.3 JSON, embeds §7.2 Visual Field Guide, uses x-goog-api-key, and caches validated PAT for 10 minutes', async () => {
  let now = Date.UTC(2026, 11, 25, 10, 0, 0);
  const { fetchImpl, state } = createMockFetch();
  const worker = createWorkerHandler({ fetchImpl, nowFn: () => now });

  const res1 = await worker.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get('Cache-Control'), 'no-store');
  const data1 = await res1.json();
  assert.deepEqual(data1, SAMPLE_IDENTIFY_RESULT);
  assert.equal(state.ghCalls, 1);
  assert.equal(state.geminiCalls, 1);
  assert.equal(state.lastGhUrl, `https://api.github.com/repos/${ALLOWED_REPO}`);
  assert.equal(state.lastGeminiHeaders.get('x-goog-api-key'), TEST_GEMINI_KEY);
  assert.equal(state.lastGeminiUrl.includes(TEST_GEMINI_KEY), false);
  assert.equal(state.lastGeminiBody.generationConfig.temperature, 0.1);
  assert.equal(state.lastGeminiBody.generationConfig.responseMimeType, 'application/json');
  assert.ok(state.lastGeminiBody.generationConfig.responseSchema?.properties?.cardBox);
  assert.ok(state.lastGeminiBody.generationConfig.responseSchema?.properties?.serialBox);
  assert.ok(state.lastGeminiBody.generationConfig.responseSchema?.properties?.confidence);

  const sysText = state.lastGeminiBody.systemInstruction?.parts?.[0]?.text || '';
  for (const landmark of [
    '2026 Topps Chrome Marvel',
    '2026 Topps Neon Marvel',
    '2026 Topps Chrome Marvel Sapphire',
    'Fanfare',
    'Varied Visage',
    'Manga Madness',
    '1-UP',
    'Glow Up',
    'Artist Autographs',
    'Moon Girl',
    'Devil Dinosaur',
    'Spider-Web',
    'Marvel Logofractor',
    'Clawed Chrome',
    'Chrome Neon Etch'
  ]) {
    assert.ok(sysText.includes(landmark), `System prompt missing visual guide landmark: ${landmark}`);
  }

  // Second call within 10 minutes hits cache
  now += 9 * 60 * 1000 + 59 * 1000;
  const res2 = await worker.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res2.status, 200);
  assert.equal(state.ghCalls, 1);
  assert.equal(state.geminiCalls, 2);

  // Third call past 10 minutes re-checks GitHub
  now += 2000;
  const res3 = await worker.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res3.status, 200);
  assert.equal(state.ghCalls, 2);
  assert.equal(state.geminiCalls, 3);
});

test('POST /api/identify-card caps PAT cache at 50 entries and evicts oldest', async () => {
  const { fetchImpl, state } = createMockFetch();
  const worker = createWorkerHandler({ fetchImpl });

  for (let i = 0; i < 51; i++) {
    const res = await worker.fetch(makeIdentifyRequest({ token: `ghp_token_${i}` }), DEFAULT_ENV, {});
    assert.equal(res.status, 200);
  }
  assert.equal(state.ghCalls, 51);

  // Token 50 (newest) should still be cached
  await worker.fetch(makeIdentifyRequest({ token: 'ghp_token_50' }), DEFAULT_ENV, {});
  assert.equal(state.ghCalls, 51);

  // Token 0 (oldest) should have been evicted and re-checked
  await worker.fetch(makeIdentifyRequest({ token: 'ghp_token_0' }), DEFAULT_ENV, {});
  assert.equal(state.ghCalls, 52);
});

test('POST /api/identify-card retries once on Gemini 429/503 and scrubs secrets from upstream errors', async () => {
  let attempt429 = 0;
  const mock429 = createMockFetch({
    geminiHandler: () => {
      attempt429++;
      if (attempt429 === 1) return makeJsonResponse({ error: 'rate limited' }, 429);
      return makeJsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(SAMPLE_IDENTIFY_RESULT) }] } }] });
    }
  });
  const worker429 = createWorkerHandler({ fetchImpl: mock429.fetchImpl });
  const res429 = await worker429.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res429.status, 200);
  assert.equal(mock429.state.geminiCalls, 2);

  let attempt503 = 0;
  const mock503 = createMockFetch({
    geminiHandler: () => {
      attempt503++;
      if (attempt503 === 1) return new Response('unavailable', { status: 503 });
      return makeJsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(SAMPLE_IDENTIFY_RESULT) }] } }] });
    }
  });
  const worker503 = createWorkerHandler({ fetchImpl: mock503.fetchImpl });
  const res503 = await worker503.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res503.status, 200);
  assert.equal(mock503.state.geminiCalls, 2);

  const mockErr = createMockFetch({
    geminiHandler: () => new Response(`leaked ${TEST_GEMINI_KEY} and ${TEST_PAT}`, { status: 500 })
  });
  const workerErr = createWorkerHandler({ fetchImpl: mockErr.fetchImpl });
  const resErr = await workerErr.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(resErr.status, 502);
  const errBody = await resErr.text();
  assert.equal(errBody.includes(TEST_GEMINI_KEY), false);
  assert.equal(errBody.includes(TEST_PAT), false);
});

test('non-API paths fall through to env.ASSETS.fetch or 404 when ASSETS is absent', async () => {
  const { fetchImpl, state } = createMockFetch();
  const worker = createWorkerHandler({ fetchImpl });

  const assetRes = await worker.fetch(new Request('https://marvel.biddyboo.co.uk/js/app.js'), DEFAULT_ENV, {});
  assert.equal(assetRes.status, 200);
  assert.equal(await assetRes.text(), 'ASSET:/js/app.js');
  assert.equal(state.ghCalls, 0);
  assert.equal(state.geminiCalls, 0);

  const missingAssetsRes = await worker.fetch(new Request('https://marvel.biddyboo.co.uk/'), {}, {});
  assert.equal(missingAssetsRes.status, 404);
});

test('buildCloudflareOutput produces Build Output v1 with Worker bundle and excludes non-public directories', () => {
  const result = buildCloudflareOutput({ repoRoot: process.cwd() });
  assert.ok(result.assetCount > 0);
  assert.ok(result.skippedCount > 0);

  const configPath = path.join(result.outputRoot, 'config.json');
  const rootConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.deepEqual(rootConfig, {
    producer: { name: 'build-cf-output', version: '1.0.0' },
    buildContext: { isPreview: false }
  });

  const workerConfig = JSON.parse(fs.readFileSync(result.workerConfigPath, 'utf8'));
  assert.equal(workerConfig.name, 'marvel-vault');
  assert.equal(workerConfig.compatibilityDate, '2026-12-25');
  assert.deepEqual(workerConfig.assets, { runWorkerFirst: ['/api/*'] });
  assert.deepEqual(workerConfig.observability, { enabled: true, traces: { enabled: true } });
  assert.equal(workerConfig.env.ASSETS.type, 'assets');
  assert.equal(workerConfig.env.GEMINI_API_KEY.type, 'secret');
  assert.equal(workerConfig.manifest.mainModule, 'worker.js');

  const workerDir = path.join(result.outputRoot, 'workers', 'default');
  assert.equal(fs.existsSync(path.join(workerDir, 'bundle', 'worker.js')), true);

  const assetsDir = path.join(workerDir, 'assets');
  assert.equal(fs.existsSync(path.join(assetsDir, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(assetsDir, '_headers')), true);
  assert.equal(fs.existsSync(path.join(assetsDir, 'js', 'import-manifest.json')), true);

  for (const excluded of ['src', 'scripts', 'docs', '.github', '.worktrees', '.superpowers', '.git', '.cloudflare']) {
    assert.equal(fs.existsSync(path.join(assetsDir, excluded)), false, `Expected ${excluded} to be excluded from assets`);
  }
});

// ============================================================================
// Task 2: Deterministic Checklist & Routing Matcher (js/importer/catalog-matcher.js)
// ============================================================================

function loadRealVaultCatalog() {
  const repoRoot = process.cwd();
  const checklistRef = JSON.parse(fs.readFileSync(path.join(repoRoot, 'js', 'checklist-ref.json'), 'utf8'));
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(repoRoot, 'js', 'data.js'), 'utf8'), ctx);
  return {
    checklistRef,
    displays: ctx.window.VAULT_DISPLAYS,
    baseCards: ctx.window.VAULT_CARDS
  };
}

function makeAiResult(overrides = {}) {
  return {
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    subsetName: 'Base Parallel',
    character: 'Black Cat',
    artist: null,
    parallelGuess: 'Purple Shimmer Refractor',
    serialText: '72/75',
    printRun: 75,
    orientation: 'portrait',
    rotationDegrees: 0,
    caseType: 'penny-sleeve',
    cardBox: [100, 200, 900, 700],
    cardQuad: null,
    serialBox: null,
    confidence: {
      set: 0.99,
      subset: 0.98,
      character: 0.99,
      parallel: 0.95,
      serial: 0.97
    },
    notes: '',
    ...overrides
  };
}

test('normalizeNameKey handles aliases, punctuation, and whitespace deterministically', () => {
  assert.equal(normalizeNameKey('Doc Octopus'), normalizeNameKey('Doctor Octopus'));
  assert.equal(normalizeNameKey('Dr. Octopus'), normalizeNameKey('Doctor Octopus'));
  assert.equal(normalizeNameKey('SP//dr'), 'spdr');
  assert.equal(normalizeNameKey('SPDR'), 'spdr');
  assert.equal(normalizeNameKey('U.S. Agent'), 'us agent');
  assert.equal(normalizeNameKey('US Agent'), 'us agent');
  assert.equal(normalizeNameKey('M.O.D.O.K.'), 'modok');
  assert.equal(normalizeNameKey("Hallows'   Eve!"), 'hallows eve');
  assert.equal(normalizeNameKey('  Thor & Nova  '), 'thor and nova');
});

test('parseSerialText formats valid serials cleanly and handles Unnumbered', () => {
  assert.deepEqual(parseSerialText('72/75'), { serial: '72/75', numerator: 72, printRun: 75 });
  assert.deepEqual(parseSerialText('08/10'), { serial: '08/10', numerator: 8, printRun: 10 });
  assert.deepEqual(parseSerialText('8/10'), { serial: '08/10', numerator: 8, printRun: 10 });
  assert.deepEqual(parseSerialText('071/250'), { serial: '071/250', numerator: 71, printRun: 250 });
  assert.deepEqual(parseSerialText('71 / 250'), { serial: '071/250', numerator: 71, printRun: 250 });
  assert.deepEqual(parseSerialText('4/5'), { serial: '4/5', numerator: 4, printRun: 5 });
  assert.deepEqual(parseSerialText('1/1'), { serial: '1/1', numerator: 1, printRun: 1 });
  assert.deepEqual(parseSerialText('/25'), { serial: '/25', numerator: null, printRun: 25 });
  assert.deepEqual(parseSerialText(''), { serial: 'Unnumbered', numerator: null, printRun: null });
  assert.deepEqual(parseSerialText('Unnumbered'), { serial: 'Unnumbered', numerator: null, printRun: null });
  assert.deepEqual(parseSerialText(null), { serial: 'Unnumbered', numerator: null, printRun: null });
});

test('extractFilenameHints extracts serials, cardNum hints, and ignores camera timestamps', () => {
  const f1 = extractFilenameHints('Fanfare Wolverine 40_50.JPG');
  assert.equal(f1.serial, '40/50');
  assert.equal(f1.printRun, 50);
  assert.equal(f1.subsetHint, 'Fanfare');

  const f2 = extractFilenameHints('BlackCat_72_75.webp');
  assert.equal(f2.serial, '72/75');
  assert.equal(f2.printRun, 75);

  const f3 = extractFilenameHints('d3_r1c1_daredevil_04_10.jpg');
  assert.equal(f3.serial, '04/10');
  assert.equal(f3.printRun, 10);

  const f4 = extractFilenameHints('VV-01_EmmaFrost_01_25.jpg');
  assert.equal(f4.serial, '01/25');
  assert.equal(f4.cardNumHint, '#VV-01');

  const cam = extractFilenameHints('2020_0129_221009_105.JPG');
  assert.equal(cam.serial, null);
  assert.equal(cam.printRun, null);
  assert.equal(cam.cardNumHint, null);
});

test('resolveCardMatch disambiguates (setName, displayId) collisions and resolves base #IDs per set with aliases', () => {
  const catalog = loadRealVaultCatalog();

  // #MM-1 Manga Madness (D204) vs Marquee Motion (D211)
  const mmManga = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 204,
    subsetName: 'Manga Madness',
    character: 'Ghost-Spider',
    parallelGuess: 'Manga Madness',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(mmManga.displayId, 204);
  assert.equal(mmManga.cardNum, '#MM-1');
  assert.equal(mmManga.character, 'Ghost-Spider');
  assert.equal(mmManga.checklistMatch, true);
  assert.equal(mmManga.defaultAction, 'add-custom');
  assert.equal(mmManga.needsReview, false);

  const mmMarquee = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 211,
    subsetName: 'Marquee Motion',
    character: 'Spider-Man',
    parallelGuess: 'Marquee Motion',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(mmMarquee.displayId, 211);
  assert.equal(mmMarquee.cardNum, '#MM-1');
  assert.equal(mmMarquee.character, 'Spider-Man');
  assert.equal(mmMarquee.checklistMatch, true);

  // #TO-01 Topps Originals (D110) vs The One and Only (D121)
  const toOrig = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 110,
    subsetName: 'Topps Originals',
    character: 'Black Cat',
    parallelGuess: 'Topps Originals',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(toOrig.displayId, 110);
  assert.equal(toOrig.cardNum, '#TO-01');
  assert.equal(toOrig.character, 'Black Cat');
  assert.ok(toOrig.tags.includes('Case Hit'));

  const toOneOnly = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 121,
    subsetName: 'The One and Only',
    character: 'Sam Wilson',
    parallelGuess: 'The One and Only',
    serialText: '1/1',
    printRun: 1
  }), catalog);
  assert.equal(toOneOnly.displayId, 121);
  assert.equal(toOneOnly.cardNum, '#TO-01');
  assert.equal(toOneOnly.character, 'Sam Wilson');

  // Same character name maps to different #IDs across Chrome vs Neon
  const bcChrome = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Black Cat',
    serialText: '72/75',
    printRun: 75
  }), catalog);
  assert.equal(bcChrome.cardNum, '#13');

  const bcNeon = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 5,
    character: 'Black Cat',
    parallelGuess: 'Purple Foil',
    serialText: '72/75',
    printRun: 75
  }), catalog);
  assert.equal(bcNeon.cardNum, '#137');

  // Alias normalization in base checklist
  assert.equal(resolveCardMatch(makeAiResult({ character: 'Doc Octopus', serialText: '12/50', printRun: 50, parallelGuess: 'Gold Refractor' }), catalog).cardNum, '#29');
  assert.equal(resolveCardMatch(makeAiResult({ character: 'SPDR', serialText: '12/50', printRun: 50, parallelGuess: 'Gold Refractor' }), catalog).cardNum, '#140');
  assert.equal(resolveCardMatch(makeAiResult({ character: 'US Agent', serialText: '12/50', printRun: 50, parallelGuess: 'Gold Refractor' }), catalog).cardNum, '#182');
});

test('resolveCardMatch narrows parallels strictly by printRun for unique and shared denominators', () => {
  const catalog = loadRealVaultCatalog();

  // Unique /89 in Neon -> Jubilee's Yellow & Pink Fireworks Foil
  const neon89 = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 5,
    character: 'Apocalypse',
    parallelGuess: 'some vague foil',
    serialText: '09/89',
    printRun: 89
  }), catalog);
  assert.equal(neon89.parallel, "Jubilee's Yellow & Pink Fireworks Foil");
  assert.equal(neon89.parallelCandidates.length, 1);
  assert.equal(neon89.needsReview, false);
  assert.equal(neon89.format, 'All Formats');
  assert.match(neon89.odds, /1:780 Hobby/);

  // Unique /399 in Chrome -> Spider-Web Refractor
  const chrome399 = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Black Cat',
    parallelGuess: 'Silver Web',
    serialText: '01/399',
    printRun: 399
  }), catalog);
  assert.equal(chrome399.parallel, 'Spider-Web Refractor');
  assert.equal(chrome399.parallelCandidates.length, 1);
  assert.ok(chrome399.tags.includes('Alpha #1'));
  assert.equal(chrome399.needsReview, false);

  // Shared /75 in Chrome -> only the 4 /75 candidates; low parallel confidence flags review
  const chrome75Low = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Black Cat',
    parallelGuess: 'Purple X-Fractor',
    serialText: '72/75',
    printRun: 75,
    confidence: { set: 0.99, subset: 0.98, character: 0.99, parallel: 0.72, serial: 0.97 }
  }), catalog);
  assert.equal(chrome75Low.parallel, 'Purple X-Fractor');
  assert.equal(chrome75Low.parallelCandidates.length, 4);
  assert.ok(chrome75Low.parallelCandidates.every(p => p.printRun === 75));
  assert.equal(chrome75Low.parallelCandidates[0].name, 'Purple X-Fractor');
  assert.ok(chrome75Low.flags.includes('low-parallel-confidence'));
  assert.ok(chrome75Low.flags.includes('low-ai-confidence'));
  assert.equal(chrome75Low.needsReview, true);

  // Ambiguous shared /75 guess even with high confidence -> flags low-parallel-confidence
  const chrome75Ambig = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Black Cat',
    parallelGuess: 'Purple',
    serialText: '72/75',
    printRun: 75
  }), catalog);
  assert.equal(chrome75Ambig.parallelCandidates.length, 4);
  assert.ok(chrome75Ambig.flags.includes('low-parallel-confidence'));
  assert.equal(chrome75Ambig.needsReview, true);

  // Exact match 'SuperFractor' beats prefix-stripped 'Clawed Chrome — SuperFractor' on /1
  const chrome1of1 = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Black Cat',
    parallelGuess: 'SuperFractor',
    serialText: '1/1',
    printRun: 1
  }), catalog);
  assert.equal(chrome1of1.parallel, 'SuperFractor');
  assert.equal(chrome1of1.parallelCandidates.length, 2);
  assert.equal(chrome1of1.flags.includes('low-parallel-confidence'), false);
  assert.ok(chrome1of1.tags.includes('Alpha #1'));
  assert.ok(chrome1of1.tags.includes('Bookend'));
});

test('resolveCardMatch routes Hope Rainbows to D1/D2/D6 and applies Kandy (Numbered Only) soft gate on D3/D5/D7', () => {
  const catalog = loadRealVaultCatalog();

  // Hope Chrome #138 Moon Girl -> D1 (even unnumbered & even if AI passed displayId 3)
  const mgChrome = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Moon Girl',
    parallelGuess: 'Refractor',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(mgChrome.displayId, 1);
  assert.equal(mgChrome.owner, 'Hope');
  assert.equal(mgChrome.folder, 'display-1-moon-girl');
  assert.equal(mgChrome.cardNum, '#138');
  assert.equal(mgChrome.defaultAction, 'add-custom');
  assert.equal(mgChrome.needsReview, false);

  // Hope Chrome #110 Devil Dinosaur -> D2
  const ddChrome = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Devil Dinosaur',
    parallelGuess: 'Gold Refractor',
    serialText: '50/50',
    printRun: 50
  }), catalog);
  assert.equal(ddChrome.displayId, 2);
  assert.equal(ddChrome.owner, 'Hope');
  assert.equal(ddChrome.folder, 'display-2-devil-dinosaur');
  assert.equal(ddChrome.cardNum, '#110');
  assert.ok(ddChrome.tags.includes('Bookend'));
  assert.ok(ddChrome.tags.includes('Gold /50'));

  // Hope Neon Moon Girl -> D6 (#177, unnumbered Chrome Neon Etch accepted normally)
  const mgNeon = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 5,
    character: 'Moon Girl',
    parallelGuess: 'Chrome Neon Etch',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(mgNeon.displayId, 6);
  assert.equal(mgNeon.owner, 'Hope');
  assert.equal(mgNeon.folder, 'display-1-moon-girl');
  assert.equal(mgNeon.cardNum, '#177');
  assert.equal(mgNeon.subset, 'Base Chrome Neon Etch');
  assert.ok(mgNeon.tags.includes('Chrome Neon Etch'));
  assert.equal(mgNeon.defaultAction, 'add-custom');
  assert.equal(mgNeon.needsReview, false);

  // Hope Sapphire Devil Dinosaur -> D6 (#110)
  const ddSapphire = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel Sapphire',
    displayId: 7,
    character: 'Devil Dinosaur',
    parallelGuess: 'Base Sapphire',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(ddSapphire.displayId, 6);
  assert.equal(ddSapphire.owner, 'Hope');
  assert.equal(ddSapphire.folder, 'display-1-moon-girl');
  assert.equal(ddSapphire.cardNum, '#110');
  assert.equal(ddSapphire.defaultAction, 'add-custom');
  assert.equal(ddSapphire.needsReview, false);

  // Kandy (Numbered Only) soft gate on D3, D5, D7
  for (const [setName, displayId, character, parallelGuess] of [
    ['2026 Topps Chrome Marvel', 3, 'Wolverine', 'Refractor'],
    ['2026 Topps Neon Marvel', 5, 'Daredevil', 'Rainbow Foil'],
    ['2026 Topps Chrome Marvel Sapphire', 7, 'Spider-Man', 'Base Sapphire']
  ]) {
    const res = resolveCardMatch(makeAiResult({
      setName,
      displayId,
      character,
      parallelGuess,
      serialText: 'Unnumbered',
      printRun: null
    }), catalog);
    assert.equal(res.displayId, displayId);
    assert.equal(res.defaultAction, 'skip-unnumbered-base');
    assert.equal(res.needsReview, true);
    assert.ok(res.flags.includes('unnumbered-kandy-base'));
  }
});

test('resolveCardMatch matches Artist/Voice Autographs, landscape sets, NotKnown, graded slabs, filename conflicts, and keeps zero GBP fields', () => {
  const catalog = loadRealVaultCatalog();

  // Artist Autograph D125 Whilce Portacio -> #AA-WP Daredevil & Bullseye + deterministic Black /10
  const auto = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 125,
    subsetName: 'Authentic Marvel Comic Book Artist Autographs',
    character: 'Daredevil',
    artist: 'Whilce Portacio',
    parallelGuess: 'Black Refractor',
    serialText: '08/10',
    printRun: 10
  }), catalog);
  assert.equal(auto.cardNum, '#AA-WP');
  assert.equal(auto.character, 'Daredevil & Bullseye');
  assert.equal(auto.artist, 'Whilce Portacio');
  assert.equal(auto.parallel, 'Authentic Marvel Comic Book Artist Autographs — Black Refractor');
  assert.ok(auto.tags.includes('Autograph'));
  assert.ok(auto.tags.includes('Ultra Rare'));
  assert.ok(auto.tags.includes('/10 Hit'));
  assert.equal(auto.checklistMatch, true);

  // Manga Madness Autograph D212 (shared artist Rose Besch disambiguated by character Scarlet Witch)
  const mma = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 212,
    subsetName: 'Manga Madness Autograph Variation',
    character: 'Scarlet Witch',
    artist: 'Rose Besch',
    parallelGuess: 'Manga Madness Autograph Variation',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(mma.cardNum, '#MMA-3');
  assert.equal(mma.character, 'Scarlet Witch');
  assert.equal(mma.artist, 'Rose Besch');
  assert.equal(mma.checklistMatch, true);

  // Voice Actor Auto D213 Charlie Cox -> #SVA-CC Daredevil
  const sva = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 213,
    subsetName: 'Friendly Neighborhood Spider-Man Voice Actor Autos',
    character: '',
    artist: 'Charlie Cox',
    parallelGuess: 'Friendly Neighborhood Spider-Man Voice Actor Autos',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(sva.cardNum, '#SVA-CC');
  assert.equal(sva.character, 'Daredevil');
  assert.equal(sva.checklistMatch, true);

  // 1-UP D206 landscape + Horizontal & Case Hit tags
  const oneUp = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 206,
    subsetName: '1-UP',
    character: 'Thor & Nova',
    parallelGuess: '1-UP',
    serialText: 'Unnumbered',
    printRun: null,
    orientation: 'portrait' // even if AI missed orientation, D206 forces landscape
  }), catalog);
  assert.equal(oneUp.cardNum, '#1UP-9');
  assert.equal(oneUp.orientation, 'landscape');
  assert.ok(oneUp.tags.includes('Horizontal'));
  assert.ok(oneUp.tags.includes('Case Hit'));
  assert.ok(oneUp.tags.includes('Neon'));

  // Booklet D214 landscape
  const booklet = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 214,
    subsetName: 'Giant-Sized Booklet Autographs',
    character: 'Mister Fantastic',
    artist: 'Bella Rachlin',
    parallelGuess: 'Giant-Sized Booklet Autographs',
    serialText: 'Unnumbered',
    printRun: null,
    orientation: 'portrait'
  }), catalog);
  assert.equal(booklet.orientation, 'landscape');
  assert.ok(booklet.tags.includes('Horizontal'));
  assert.ok(booklet.tags.includes('Autograph'));

  // Unidentified character -> NotKnown, checklistMatch false, needsReview true
  const unknown = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Zorgblax The Nonexistent',
    serialText: '12/50',
    printRun: 50,
    parallelGuess: 'Gold Refractor'
  }), catalog);
  assert.equal(unknown.character, 'NotKnown');
  assert.equal(unknown.checklistMatch, false);
  assert.equal(unknown.needsReview, true);
  assert.ok(unknown.flags.includes('character-unidentified'));

  // Filename serial conflict: visual read preserved, conflict surfaced
  const conflict = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 101,
    subsetName: 'Fanfare',
    character: 'Wolverine',
    parallelGuess: 'Fanfare — Gold Speckle Refractor',
    serialText: '48/50',
    printRun: 50
  }), catalog, { sourceFilename: 'Fanfare Wolverine 40_50.JPG' });
  assert.equal(conflict.cardNum, '#FF-49');
  assert.equal(conflict.serial, '48/50');
  assert.equal(conflict.printRun, 50);
  assert.match(conflict.filenameConflict, /40\/50.*48\/50/);
  assert.ok(conflict.flags.includes('filename-conflict'));
  assert.equal(conflict.needsReview, true);

  // Graded slab -> skip-user + needsReview
  const slab = resolveCardMatch(makeAiResult({
    caseType: 'graded-slab',
    serialText: '12/50',
    printRun: 50,
    parallelGuess: 'Gold Refractor'
  }), catalog);
  assert.equal(slab.defaultAction, 'skip-user');
  assert.equal(slab.needsReview, true);
  assert.ok(slab.flags.includes('graded-slab'));

  // Strict money-free separation
  const serialized = JSON.stringify(conflict);
  assert.equal('valLow' in conflict, false);
  assert.equal('valHigh' in conflict, false);
  assert.equal(serialized.includes('£'), false);
});

test('Task 2 review fixes: D6 Devil Dinosaur narrowing/base fallback, Clawed Chrome prefix preservation, and date-stamped filenames', () => {
  const catalog = loadRealVaultCatalog();

  // Fix 1a: D6 Devil Dinosaur with Marvel Snap cue narrows to #MS-19 (not silently #PAA-1)
  const d6Snap = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 6,
    subsetName: 'Neon Insert',
    character: 'Devil Dinosaur',
    parallelGuess: 'Marvel Snap Die-Cut Foil',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.equal(d6Snap.cardNum, '#MS-19');
  assert.equal(d6Snap.character, 'Devil Dinosaur');
  assert.equal(d6Snap.checklistMatch, true);
  assert.equal(d6Snap.needsReview, false);
  assert.deepEqual(d6Snap.flags, []);

  // Fix 1b: D6 Devil Dinosaur without specific insert cue propagates ambiguous-checklist-match + needsReview
  const d6Ambig = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 6,
    subsetName: 'Neon Insert',
    character: 'Devil Dinosaur',
    parallelGuess: 'Neon Insert',
    serialText: 'Unnumbered',
    printRun: null
  }), catalog);
  assert.ok(d6Ambig.flags.includes('ambiguous-checklist-match'));
  assert.equal(d6Ambig.needsReview, true);

  // Fix 1c: Numbered Neon D6 base-parallel read keeps Neon baseParallels (no empty insertParallels['6'])
  const d6NumberedBase = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Neon Marvel',
    displayId: 6,
    subsetName: 'Neon Insert',
    character: 'Devil Dinosaur',
    parallelGuess: 'Gold Foil',
    serialText: '12/50',
    printRun: 50
  }), catalog);
  assert.equal(d6NumberedBase.parallel, 'Gold Foil');
  assert.equal(d6NumberedBase.parallelCandidates.length, 4);
  assert.ok(d6NumberedBase.parallelCandidates.every(p => p.printRun === 50));
  assert.equal(d6NumberedBase.flags.includes('parallel-printrun-mismatch'), false);

  // Fix 2: Base parallels preserve 'Clawed Chrome — ' prefix (no unconditional stripping)
  const clawed1of1 = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Wolverine',
    parallelGuess: 'Clawed Chrome SuperFractor',
    serialText: '1/1',
    printRun: 1
  }), catalog);
  assert.equal(clawed1of1.parallel, 'Clawed Chrome — SuperFractor');
  assert.equal(clawed1of1.flags.includes('low-parallel-confidence'), false);

  const clawed10 = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Wolverine',
    parallelGuess: 'Clawed Chrome',
    serialText: '05/10',
    printRun: 10
  }), catalog);
  assert.equal(clawed10.parallel, 'Clawed Chrome — Black Wolverine Adamantium');
  assert.equal(clawed10.flags.includes('low-parallel-confidence'), false);

  // Fix 3: Date-stamped filenames do not extract false serials or trigger filename conflicts
  assert.equal(extractFilenameHints('2026-01-05_Wolverine.jpg').serial, null);
  assert.equal(extractFilenameHints('05-10-2026_Wolverine.jpg').serial, null);
  assert.equal(extractFilenameHints('Wolverine_2020-01-25.jpg').serial, null);
  assert.equal(extractFilenameHints('2026-01-05_40_50_Wolverine.jpg').serial, '40/50');
  assert.equal(extractFilenameHints('04-10_Wolverine.jpg').serial, '04/10');
  assert.equal(extractFilenameHints('card_2026_05-10.jpg').serial, '05/10');

  const dateRes = resolveCardMatch(makeAiResult({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    character: 'Wolverine',
    parallelGuess: 'Gold Refractor',
    serialText: '12/50',
    printRun: 50
  }), catalog, { sourceFilename: '2026-01-05_Wolverine.jpg' });
  assert.equal(dateRes.filenameConflict, null);
  assert.equal(dateRes.flags.includes('filename-conflict'), false);
  assert.equal(dateRes.needsReview, false);
});

// ============================================================================
// Task 3: 4-Layer Cross-Directory Deduplication Engine (js/importer/dedupe.js)
// ============================================================================

test('isTopLevelFileEntry enforces flat folder scanning across FileSystemHandle, webkitRelativePath, and raw strings', () => {
  assert.equal(isTopLevelFileEntry({ kind: 'file', name: 'card.jpg' }), true);
  assert.equal(isTopLevelFileEntry({ kind: 'directory', name: 'Ace' }), false);
  assert.equal(isTopLevelFileEntry({ kind: 'file', webkitRelativePath: 'Chrome/Ace/1353881_front.webp' }), false);
  assert.equal(isTopLevelFileEntry({ webkitRelativePath: 'Chrome/card.jpg' }), true);
  assert.equal(isTopLevelFileEntry({ webkitRelativePath: 'Chrome/Ace/1353881_front.webp' }), false);
  assert.equal(isTopLevelFileEntry({ webkitRelativePath: 'Chrome\\Sub\\a.jpg' }), false);
  assert.equal(isTopLevelFileEntry({ name: 'bare.jpg', webkitRelativePath: '' }), true);
  assert.equal(isTopLevelFileEntry('Chrome/card.jpg'), true);
  assert.equal(isTopLevelFileEntry('card.jpg'), true);
  assert.equal(isTopLevelFileEntry('Chrome/Ace/1353881_front.webp'), false);
  assert.equal(isTopLevelFileEntry('Chrome\\Sub\\a.jpg'), false);
  assert.equal(isTopLevelFileEntry('Chrome/'), false);
  assert.equal(isTopLevelFileEntry(''), false);
  assert.equal(isTopLevelFileEntry(null), false);
});

test('checkLayer0Skip filters non-images, processed prefixes, and Ace back/background artifacts', () => {
  // Non-image files
  for (const name of ['manifest.xml', 'notes.txt', 'archive.zip', 'data.json', 'list.csv', 'README']) {
    const res = checkLayer0Skip(name);
    assert.equal(res.skip, true, `Expected skip for ${name}`);
    assert.equal(res.action, 'skip-user');
    assert.equal(res.reason, 'Skipped: Non-image file');
  }

  // Allowed image extensions pass
  for (const name of ['a.jpg', 'b.JPEG', 'c.png', 'd.webp', 'e.heic', 'f.heif', 'g.avif', 'h.bmp']) {
    assert.deepEqual(checkLayer0Skip(name), { skip: false });
  }

  // Already-processed prefixes (case-insensitive, followed by _, -, or space)
  for (const name of ['TCM26_13_BlackCat_72_75.webp', 'tnm26-MM-1-Ghost-Spider.jpg', 'TCS26 138 MoonGirl.png']) {
    const res = checkLayer0Skip(name);
    assert.equal(res.skip, true, `Expected prefix skip for ${name}`);
    assert.equal(res.action, 'skip-prefix');
    assert.equal(res.reason, 'Skipped: Already processed (prefix)');
  }
  assert.deepEqual(checkLayer0Skip('TCM260_photo.jpg'), { skip: false });

  // Ace back / background artifacts
  for (const name of ['1353881_back.webp', '1353881_back_crop.jpg', 'back.png', 'back_scan.jpg', '1353881_background.webp']) {
    const res = checkLayer0Skip(name);
    assert.equal(res.skip, true, `Expected back-artifact skip for ${name}`);
    assert.equal(res.action, 'skip-back-artifact');
    assert.equal(res.reason, 'Skipped: Back / Background file');
  }
  assert.deepEqual(checkLayer0Skip('Flashback_Spider-Man.jpg'), { skip: false });
  assert.deepEqual(checkLayer0Skip('1353881_front.webp'), { skip: false });
});

test('computeSha256Hex and hammingDistanceHex64 compute exact Web Crypto digest and 64-bit Hamming distance', async () => {
  const bytes = new TextEncoder().encode('abc');
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const digestFromUint8 = await computeSha256Hex(bytes);
  assert.equal(digestFromUint8, expected);
  assert.equal(await computeSha256Hex(bytes.buffer), expected);

  // Verify sliced Uint8Array with non-zero byteOffset hashes only the view slice
  const padded = new Uint8Array(bytes.length + 4);
  padded.set(bytes, 2);
  const sliced = padded.subarray(2, 2 + bytes.length);
  assert.equal(await computeSha256Hex(sliced), expected);

  // Known SHA-256 vector for empty bytes
  assert.equal(
    await computeSha256Hex(new Uint8Array(0)),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );

  // 64-bit Hamming distance
  assert.equal(hammingDistanceHex64('0000000000000000', '0000000000000000'), 0);
  assert.equal(hammingDistanceHex64('0000000000000000', 'ffffffffffffffff'), 64);
  assert.equal(hammingDistanceHex64('f0e1d2c3b4a59687', 'f0e1d2c3b4a59688'), 4);
  assert.equal(hammingDistanceHex64('0000000000000000', '000000000000003f'), 6);
  assert.equal(hammingDistanceHex64('0000000000000000', '000000000000007f'), 7);
  assert.equal(hammingDistanceHex64('short', '0000000000000000'), Infinity);
  assert.equal(hammingDistanceHex64('zzzzzzzzzzzzzzzz', '0000000000000000'), Infinity);
  assert.equal(hammingDistanceHex64(null, '0000000000000000'), Infinity);
});

test('Layer 1 SHA-256 matches active manifest entries, ignores deleted or missing cards, and detects within-batch dupes', () => {
  const cards = [
    { id: 'owned-1', display: 3, set: '2026 Topps Chrome Marvel', cardNum: '#13', character: 'Black Cat', parallel: 'Purple X-Fractor', serial: '72/75', missing: false },
    { id: 'deleted-1', display: 3, set: '2026 Topps Chrome Marvel', cardNum: '#39', character: 'Gambit', parallel: 'Gold Refractor', serial: '10/50', missing: false },
    { id: 'missing-1', display: 1, set: '2026 Topps Chrome Marvel', cardNum: '#138', character: 'Moon Girl', parallel: 'SuperFractor', serial: '/1', missing: true },
    { id: 'flipped-miss', display: 3, set: '2026 Topps Chrome Marvel', cardNum: '#10', character: 'Blade', parallel: 'Gold Refractor', serial: '22/50', missing: false }
  ];
  const manifest = {
    version: 1,
    updatedAt: 1798020000000,
    sourceHashes: {
      ['a'.repeat(64)]: { cardId: 'owned-1', importedAt: 100 },
      ['b'.repeat(64)]: { cardId: 'deleted-1', importedAt: 100 },
      ['c'.repeat(64)]: { cardId: 'missing-1', importedAt: 100 },
      ['d'.repeat(64)]: { cardId: 'ghost-nonexistent', importedAt: 100 },
      ['e'.repeat(64)]: { cardId: 'flipped-miss', importedAt: 100 }
    },
    cropDHashes: {}
  };
  const index = buildVaultDedupeIndex({
    cards,
    statusOverrides: { 'flipped-miss': { missing: true } },
    deletedIds: ['deleted-1'],
    manifest
  });

  // Active hit (case-insensitive hex)
  const hit = checkLayer1Sha256('A'.repeat(64), index);
  assert.equal(hit.matched, true);
  assert.equal(hit.duplicateStatus, 'exact-file-hash');
  assert.equal(hit.action, 'skip-sha256');
  assert.equal(hit.matchedCardId, 'owned-1');
  assert.equal(hit.matchedCard.id, 'owned-1');

  // Review Focus #1: deleted, missing, nonexistent, and status-overridden-to-missing entries are NOT blocked
  for (const ch of ['b', 'c', 'd', 'e']) {
    const miss = checkLayer1Sha256(ch.repeat(64), index);
    assert.equal(miss.matched, false, `Expected hash ${ch}... to be ignored`);
    assert.equal(miss.duplicateStatus, 'none');
  }

  // Within-batch duplicate
  const batchShaMap = new Map([['f'.repeat(64), { cardId: 'batch-1', sourceFilename: 'first.jpg' }]]);
  const batchHit = checkLayer1Sha256('F'.repeat(64), index, batchShaMap);
  assert.equal(batchHit.matched, true);
  assert.equal(batchHit.duplicateStatus, 'within-batch');
  assert.equal(batchHit.action, 'skip-duplicate');
});

test('Layer 2 dHash matches Hamming <= 6, misses at Hamming 7, ignores deleted/missing cards, and catches within-batch', () => {
  const baseHash = 'f0e1d2c3b4a59680';
  const ham6Hash = 'f0e1d2c3b4a596bf'; // 0x80 ^ 0xbf = 0x3f -> 6 bits
  const ham7Hash = 'f0e1d2c3b4a596ff'; // 0x80 ^ 0xff = 0x7f -> 7 bits
  const deletedHash = '1111111111111111';
  const batchHash = '2222222222222222';

  const cards = [
    { id: 'owned-1', display: 3, set: '2026 Topps Chrome Marvel', cardNum: '#13', character: 'Black Cat', parallel: 'Purple X-Fractor', serial: '72/75', missing: false },
    { id: 'deleted-1', display: 3, set: '2026 Topps Chrome Marvel', cardNum: '#39', character: 'Gambit', parallel: 'Gold Refractor', serial: '10/50', missing: false }
  ];
  const manifest = {
    version: 1,
    updatedAt: 1798020000000,
    sourceHashes: {},
    cropDHashes: {
      'owned-1': baseHash,
      'deleted-1': deletedHash
    }
  };
  const index = buildVaultDedupeIndex({ cards, deletedIds: ['deleted-1'], manifest });

  const hit6 = checkLayer2DHash(ham6Hash, index);
  assert.equal(hit6.matched, true);
  assert.equal(hit6.distance, 6);
  assert.equal(hit6.duplicateStatus, 'perceptual-dhash');
  assert.equal(hit6.matchedCardId, 'owned-1');
  assert.equal(hit6.matchedCard.id, 'owned-1');

  const miss7 = checkLayer2DHash(ham7Hash, index);
  assert.equal(miss7.matched, false);
  assert.equal(miss7.distance, 7);
  assert.equal(miss7.duplicateStatus, 'none');

  // Review Focus #1: deleted card dHash is ignored
  const deletedMiss = checkLayer2DHash(deletedHash, index);
  assert.equal(deletedMiss.matched, false);
  assert.equal(deletedMiss.duplicateStatus, 'none');

  // Within-batch perceptual match
  const batchHit = checkLayer2DHash('2222222222222223', index, [{ dHash: batchHash, cardId: 'batch-2' }]);
  assert.equal(batchHit.matched, true);
  assert.equal(batchHit.distance, 1);
  assert.equal(batchHit.duplicateStatus, 'within-batch');
  assert.equal(batchHit.matchedCardId, 'batch-2');
});

test('Layer 3 & 4 canonical matcher covers Tiers A-E, cross-display Tier A, serial/parallel normalization, and within-batch dupes', () => {
  const catalog = loadRealVaultCatalog();
  const extraCards = [
    ...catalog.baseCards,
    {
      id: 'custom-neon-bc-pink',
      display: 5,
      set: '2026 Topps Neon Marvel',
      cardNum: '#137',
      character: 'Black Cat',
      subset: 'Neon Parallel',
      parallel: 'Pink Foil',
      serial: '072/250',
      printRun: 250,
      missing: false
    },
    {
      id: 'custom-chrome-bc-other-display',
      display: 1,
      set: '2026 Topps Chrome Marvel',
      cardNum: '#13',
      character: 'Black Cat',
      subset: 'Base Parallel',
      parallel: 'Purple X-Fractor',
      serial: '044/75',
      printRun: 75,
      missing: false
    },
    {
      id: 'custom-chrome-mg-deleted',
      display: 1,
      set: '2026 Topps Chrome Marvel',
      cardNum: '#138',
      character: 'Moon Girl',
      subset: 'Base Parallel',
      parallel: 'Green Refractor',
      serial: '05/99',
      printRun: 99,
      missing: false
    }
  ];

  // Fill Fanfare #FF-02 via statusOverrides to verify override-driven ownership
  const statusOverrides = {
    'kc-101-ff-02-002': { missing: false, serial: 'Unnumbered' }
  };
  const index = buildVaultDedupeIndex({
    cards: extraCards,
    statusOverrides,
    deletedIds: ['custom-chrome-mg-deleted']
  });

  // Tier A — Real vault card match (d3-r5c5 Black Cat #13 Purple X-Fractor 72/75)
  const tierAReal = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    cardNum: '#13',
    character: 'Black Cat',
    parallel: 'Purple X-Fractor',
    serial: '072/75',
    printRun: 75
  }, index);
  assert.equal(tierAReal.tier, 'A');
  assert.equal(tierAReal.duplicateStatus, 'tier-a-exact');
  assert.equal(tierAReal.defaultAction, 'skip-duplicate');
  assert.equal(tierAReal.needsReview, false);
  assert.equal(tierAReal.matchedCard.id, 'd3-r5c5');

  // Tier A — Cross-display exact duplicate with serial padding normalization (44/75 == 044/75)
  const tierA = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3, // different display than custom-chrome-bc-other-display (D1)!
    cardNum: '#13',
    character: 'Black Cat',
    parallel: 'Purple X-Fractor',
    serial: '44/75',
    printRun: 75
  }, index);
  assert.equal(tierA.tier, 'A');
  assert.equal(tierA.duplicateStatus, 'tier-a-exact');
  assert.equal(tierA.defaultAction, 'skip-duplicate');
  assert.equal(tierA.needsReview, false);
  assert.equal(tierA.matchedCard.id, 'custom-chrome-bc-other-display');

  // Tier A — Alias equivalence: 'Pink' ≈ 'Pink Foil' and '72/250' == '072/250'
  const tierAAlias = checkLayer3And4Canonical({
    setName: '2026 Topps Neon Marvel',
    displayId: 5,
    cardNum: '#137',
    character: 'Black Cat',
    parallel: 'Pink',
    serial: '72/250',
    printRun: 250
  }, index);
  assert.equal(tierAAlias.tier, 'A');
  assert.equal(tierAAlias.duplicateStatus, 'tier-a-exact');
  assert.equal(tierAAlias.defaultAction, 'skip-duplicate');
  assert.equal(tierAAlias.needsReview, false);
  assert.equal(tierAAlias.matchedCard.id, 'custom-neon-bc-pink');

  // Tier B — Same set/cardNum/serial across displays, DIFFERENT parallel
  const tierB = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    cardNum: '#13',
    character: 'Black Cat',
    parallel: 'Purple Shimmer Refractor',
    serial: '44/75',
    printRun: 75
  }, index);
  assert.equal(tierB.tier, 'B');
  assert.equal(tierB.duplicateStatus, 'tier-b-serial-collision');
  assert.equal(tierB.defaultAction, 'skip-duplicate');
  assert.equal(tierB.needsReview, true);
  assert.equal(tierB.matchedCard.id, 'custom-chrome-bc-other-display');

  // Tier C — Unnumbered already owned (via statusOverrides making kc-101-ff-02-002 owned)
  const tierC = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 101,
    cardNum: '#FF-02',
    character: 'Agatha Harkness',
    parallel: 'Fanfare',
    serial: 'Unnumbered',
    printRun: null
  }, index);
  assert.equal(tierC.tier, 'C');
  assert.equal(tierC.duplicateStatus, 'tier-c-unnumbered-owned');
  assert.equal(tierC.defaultAction, 'skip-duplicate');
  assert.equal(tierC.needsReview, true);
  assert.equal(tierC.matchedCard.id, 'kc-101-ff-02-002');

  // Tier D — Existing missing rainbow slot (D1 SuperFractor vs Clawed Chrome — SuperFractor)
  const tierDRainbow = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 1,
    cardNum: '#138',
    character: 'Moon Girl',
    parallel: 'SuperFractor',
    serial: '1/1',
    printRun: 1
  }, index);
  assert.equal(tierDRainbow.tier, 'D');
  assert.equal(tierDRainbow.duplicateStatus, 'tier-d-fills-missing-slot');
  assert.equal(tierDRainbow.defaultAction, 'fill-slot');
  assert.equal(tierDRainbow.needsReview, false);
  assert.equal(tierDRainbow.infoPill, '✨ Fills Missing Slot');
  assert.equal(tierDRainbow.matchedCard.id, 'd1-miss-superfractor');

  const tierDClawed = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 1,
    cardNum: '#138',
    character: 'Moon Girl',
    parallel: 'Clawed Chrome — SuperFractor',
    serial: '1/1',
    printRun: 1
  }, index);
  assert.equal(tierDClawed.tier, 'D');
  assert.equal(tierDClawed.defaultAction, 'fill-slot');
  assert.equal(tierDClawed.matchedCard.id, 'd1-miss-clawed-superfractor');

  // Tier D — Existing missing unnumbered insert slot (D101 Fanfare #FF-01)
  const tierDInsert = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 101,
    cardNum: '#FF-01',
    character: 'Adam Warlock',
    parallel: 'Fanfare',
    serial: 'Unnumbered',
    printRun: null
  }, index);
  assert.equal(tierDInsert.tier, 'D');
  assert.equal(tierDInsert.duplicateStatus, 'tier-d-fills-missing-slot');
  assert.equal(tierDInsert.defaultAction, 'fill-slot');
  assert.equal(tierDInsert.needsReview, false);
  assert.equal(tierDInsert.infoPill, '✨ Fills Missing Slot');
  assert.equal(tierDInsert.matchedCard.id, 'kc-101-ff-01-001');

  // Tier E — Different serial of same parallel (Moon Girl #138 Yellow Refractor: vault owns 088/275 & 271/275)
  const tierE = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 1,
    cardNum: '#138',
    character: 'Moon Girl',
    parallel: 'Yellow Refractor',
    serial: '144/275',
    printRun: 275
  }, index);
  assert.equal(tierE.tier, 'E');
  assert.equal(tierE.duplicateStatus, 'tier-e-different-serial');
  assert.equal(tierE.defaultAction, 'add-custom');
  assert.equal(tierE.needsReview, false);
  assert.equal(tierE.infoPill, 'You also own 088/275');

  // Deleted card is ignored by canonical index
  const deletedAllowed = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 1,
    cardNum: '#138',
    character: 'Moon Girl',
    parallel: 'Green Refractor',
    serial: '5/99',
    printRun: 99
  }, index);
  assert.equal(deletedAllowed.tier, 'none');
  assert.equal(deletedAllowed.defaultAction, 'add-custom');

  // Layer 4 — Within-batch duplicate (numbered Tier A + unnumbered Tier C before Tier D)
  const batchMatchNumbered = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    cardNum: '#99',
    character: 'Iron Man',
    parallel: 'Gold Refractor',
    serial: '09/50',
    printRun: 50
  }, index, [{
    setName: '2026 Topps Chrome Marvel',
    displayId: 3,
    cardNum: '#99',
    character: 'Iron Man',
    parallel: 'Gold Refractor',
    serial: '9/50',
    printRun: 50
  }]);
  assert.equal(batchMatchNumbered.tier, 'within-batch');
  assert.equal(batchMatchNumbered.duplicateStatus, 'within-batch');
  assert.equal(batchMatchNumbered.defaultAction, 'skip-duplicate');
  assert.equal(batchMatchNumbered.needsReview, true);

  const batchMatchMissingSlot = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 101,
    cardNum: '#FF-01',
    character: 'Adam Warlock',
    parallel: 'Fanfare',
    serial: 'Unnumbered',
    printRun: null
  }, index, [{
    setName: '2026 Topps Chrome Marvel',
    displayId: 101,
    cardNum: '#FF-01',
    character: 'Adam Warlock',
    parallel: 'Fanfare',
    serial: 'Unnumbered',
    printRun: null
  }]);
  assert.equal(batchMatchMissingSlot.tier, 'within-batch');
  assert.equal(batchMatchMissingSlot.defaultAction, 'skip-duplicate');
  assert.equal(batchMatchMissingSlot.needsReview, true);

  // Strict money-free separation
  const serialized = JSON.stringify({ tierA, tierB, tierC, tierDRainbow, tierE });
  assert.equal(serialized.includes('£'), false);
});

test('pruneImportManifest removes entries for deleted or non-owned cardIds cleanly', () => {
  const manifest = {
    version: 1,
    updatedAt: 1798020000000,
    sourceHashes: {
      ['1'.repeat(64)]: { cardId: 'keep-1', importedAt: 100 },
      ['2'.repeat(64)]: { cardId: 'del-1', importedAt: 100 },
      ['3'.repeat(64)]: { cardId: 'unowned-1', importedAt: 100 },
      ['4'.repeat(64)]: { cardId: 'keep-2', importedAt: 200 }
    },
    cropDHashes: {
      'keep-1': 'f0e1d2c3b4a59687',
      'del-1': '1111111111111111',
      'unowned-1': '2222222222222222',
      'keep-2': 'ABCDEF0123456789'
    }
  };
  const ownedSet = new Set(['keep-1', 'keep-2', 'del-1']); // even if del-1 lingers in ownedSet, deletedIdsSet wins
  const deletedSet = new Set(['del-1']);

  const pruned = pruneImportManifest(manifest, ownedSet, deletedSet);
  assert.equal(pruned.version, 1);
  assert.equal(typeof pruned.updatedAt, 'number');
  assert.deepEqual(Object.keys(pruned.sourceHashes), ['1'.repeat(64), '4'.repeat(64)]);
  assert.deepEqual(pruned.cropDHashes, {
    'keep-1': 'f0e1d2c3b4a59687',
    'keep-2': 'abcdef0123456789'
  });
  // Input manifest is not mutated
  assert.equal(Object.keys(manifest.sourceHashes).length, 4);
  assert.equal(Object.keys(manifest.cropDHashes).length, 4);
});

test('Task 3 review fix: real VAULT_CARDS match official checklist-ref.json names for Tier A and Tier C (incl. D6 bonus inserts)', () => {
  const catalog = loadRealVaultCatalog();
  const index = buildVaultDedupeIndex({ cards: catalog.baseCards });

  // 7 numbered owned autographs -> Tier A (needsReview: false), NOT downgraded to Tier B
  const numberedCases = [
    { id: 'd3-r1c1', setName: '2026 Topps Chrome Marvel', displayId: 116, subset: 'Marvel Facsimile Autographs', cardNum: '#MF-GR', parallel: 'Marvel Facsimile Autographs — Black Wave Refractor', serial: '10/10', printRun: 10 },
    { id: 'd3-r1c2', setName: '2026 Topps Chrome Marvel', displayId: 125, subset: 'Authentic Marvel Comic Book Artist Autographs', cardNum: '#AA-SE', parallel: 'Authentic Marvel Comic Book Artist Autographs — Purple Refractor', serial: '16/75', printRun: 75 },
    { id: 'd3-r1c3', setName: '2026 Topps Chrome Marvel', displayId: 125, subset: 'Authentic Marvel Comic Book Artist Autographs', cardNum: '#AA-RB', parallel: 'Authentic Marvel Comic Book Artist Autographs — Orange Refractor', serial: '14/25', printRun: 25 },
    { id: 'd3-r1c4', setName: '2026 Topps Chrome Marvel', displayId: 125, subset: 'Authentic Marvel Comic Book Artist Autographs', cardNum: '#AA-MH', parallel: 'Authentic Marvel Comic Book Artist Autographs — Purple Refractor', serial: '30/75', printRun: 75 },
    { id: 'd3-r1c5', setName: '2026 Topps Chrome Marvel', displayId: 125, subset: 'Authentic Marvel Comic Book Artist Autographs', cardNum: '#AA-SM', parallel: 'Authentic Marvel Comic Book Artist Autographs — Purple Refractor', serial: '07/75', printRun: 75 },
    { id: 'd3-r1c6', setName: '2026 Topps Chrome Marvel', displayId: 125, subset: 'Authentic Marvel Comic Book Artist Autographs', cardNum: '#AA-JC', parallel: 'Authentic Marvel Comic Book Artist Autographs — Green Refractor', serial: '48/99', printRun: 99 },
    { id: 'd3-r2c1', setName: '2026 Topps Chrome Marvel', displayId: 125, subset: 'Authentic Marvel Comic Book Artist Autographs', cardNum: '#AA-WP', parallel: 'Authentic Marvel Comic Book Artist Autographs — Black Refractor', serial: '04/10', printRun: 10 }
  ];

  for (const tc of numberedCases) {
    const res = checkLayer3And4Canonical(tc, index);
    assert.equal(res.tier, 'A', `${tc.id} expected Tier A, got ${res.tier} (${res.reason})`);
    assert.equal(res.duplicateStatus, 'tier-a-exact');
    assert.equal(res.defaultAction, 'skip-duplicate');
    assert.equal(res.needsReview, false);
    assert.equal(res.matchedCard?.id, tc.id);
  }

  // 5 unnumbered same-display inserts + 2 cross-display Hope D6 bonus Neon inserts -> Tier C
  const unnumberedCases = [
    { id: 'd3-r1c7', setName: '2026 Topps Chrome Marvel', displayId: 125, subset: 'Authentic Marvel Comic Book Artist Autographs', cardNum: '#AA-ADI', parallel: 'Authentic Marvel Comic Book Artist Autographs', serial: 'Unnumbered', printRun: null },
    { id: 'd4-r4c2', setName: '2026 Topps Chrome Marvel', displayId: 110, subset: 'Topps Originals', cardNum: '#TO-03', parallel: 'Topps Originals', serial: 'Unnumbered', printRun: null },
    { id: 'd4-r4c3', setName: '2026 Topps Chrome Marvel', displayId: 108, subset: 'Varied Visage AoA', cardNum: '#VV-01', parallel: 'Varied Visage AoA', serial: 'Unnumbered', printRun: null },
    { id: 'd5-r4c8', setName: '2026 Topps Neon Marvel', displayId: 208, subset: 'Neon Heroines', cardNum: '#NH-1', parallel: 'Neon Heroines', serial: 'Unnumbered', printRun: null },
    { id: 'd5-r5c7', setName: '2026 Topps Neon Marvel', displayId: 206, subset: '1-UP', cardNum: '#1UP-9', parallel: '1-UP', serial: 'Unnumbered', printRun: null },
    // Cross-display Hope D6 bonus Neon inserts (catalog-matcher routes to D203 / D205)
    { id: 'd2-r5c1', setName: '2026 Topps Neon Marvel', displayId: 203, subset: 'Pet Avengers Assemble', cardNum: '#PAA-1', parallel: 'Pet Avengers Assemble', serial: 'Unnumbered', printRun: null },
    { id: 'd2-r5c2', setName: '2026 Topps Neon Marvel', displayId: 205, subset: 'Marvel Snap', cardNum: '#MS-19', parallel: 'Marvel Snap', serial: 'Unnumbered', printRun: null }
  ];

  for (const tc of unnumberedCases) {
    const res = checkLayer3And4Canonical(tc, index);
    assert.equal(res.tier, 'C', `${tc.id} expected Tier C, got ${res.tier} (${res.reason})`);
    assert.equal(res.duplicateStatus, 'tier-c-unnumbered-owned');
    assert.equal(res.defaultAction, 'skip-duplicate');
    assert.equal(res.needsReview, true);
    assert.equal(res.matchedCard?.id, tc.id);
  }

  // Distinct colored parallel of Artist Autograph (#AA-ADI) must NOT match base unnumbered d3-r1c7
  const distinctAuto = checkLayer3And4Canonical({
    setName: '2026 Topps Chrome Marvel',
    displayId: 125,
    subset: 'Authentic Marvel Comic Book Artist Autographs',
    cardNum: '#AA-ADI',
    parallel: 'Authentic Marvel Comic Book Artist Autographs — Purple Refractor',
    serial: '12/75',
    printRun: 75
  }, index);
  assert.equal(distinctAuto.tier, 'none');

  // Exhaustive zero false-positive collision audit across ALL same-printRun official parallels in checklist-ref.json
  const displaysById = new Map(catalog.displays.map(d => [d.id, d]));
  const collisions = [];

  for (const [setName, parallels] of Object.entries(catalog.checklistRef.baseParallels || {})) {
    const displayId = setName.includes('Neon') ? 5 : (setName.includes('Sapphire') ? 7 : 3);
    const byRun = new Map();
    for (const p of parallels) {
      const key = p.printRun === null ? 'unnumbered' : String(p.printRun);
      if (!byRun.has(key)) byRun.set(key, []);
      byRun.get(key).push(p);
    }
    for (const [runKey, group] of byRun.entries()) {
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const pA = group[i];
          const pB = group[j];
          const serial = pA.printRun === null ? 'Unnumbered' : `1/${pA.printRun}`;
          const ownedCard = {
            id: `audit-${displayId}-${runKey}-${i}`,
            display: displayId,
            set: setName,
            cardNum: '#999',
            character: 'Audit Hero',
            subset: 'Base Parallel',
            parallel: pA.name,
            serial,
            printRun: pA.printRun,
            missing: false
          };
          const idx = buildVaultDedupeIndex({ cards: [ownedCard] });
          const res = checkLayer3And4Canonical({
            setName,
            displayId,
            subset: 'Base Parallel',
            cardNum: '#999',
            character: 'Audit Hero',
            parallel: pB.name,
            serial,
            printRun: pB.printRun
          }, idx);
          if (res.tier === 'A' || res.tier === 'C') {
            collisions.push({ setName, displayId, runKey, a: pA.name, b: pB.name, tier: res.tier });
          }
        }
      }
    }
  }

  for (const [dispIdStr, parallels] of Object.entries(catalog.checklistRef.insertParallels || {})) {
    const displayId = Number(dispIdStr);
    const disp = displaysById.get(displayId);
    const setName = disp?.isNeonInsert
      ? '2026 Topps Neon Marvel'
      : (disp?.isSapphireInsert ? '2026 Topps Chrome Marvel Sapphire' : '2026 Topps Chrome Marvel');
    const subset = disp?.title || 'Insert';
    const byRun = new Map();
    for (const p of parallels) {
      const key = p.printRun === null ? 'unnumbered' : String(p.printRun);
      if (!byRun.has(key)) byRun.set(key, []);
      byRun.get(key).push(p);
    }
    for (const [runKey, group] of byRun.entries()) {
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const pA = group[i];
          const pB = group[j];
          const serial = pA.printRun === null ? 'Unnumbered' : `1/${pA.printRun}`;
          const ownedCard = {
            id: `audit-${displayId}-${runKey}-${i}`,
            display: displayId,
            set: setName,
            cardNum: '#AUD-1',
            character: 'Audit Hero',
            subset,
            parallel: pA.name,
            serial,
            printRun: pA.printRun,
            missing: false
          };
          const idx = buildVaultDedupeIndex({ cards: [ownedCard] });
          const res = checkLayer3And4Canonical({
            setName,
            displayId,
            subset,
            cardNum: '#AUD-1',
            character: 'Audit Hero',
            parallel: pB.name,
            serial,
            printRun: pB.printRun
          }, idx);
          if (res.tier === 'A' || res.tier === 'C') {
            collisions.push({ setName, displayId, runKey, a: pA.name, b: pB.name, tier: res.tier });
          }
        }
      }
    }
  }

  assert.deepEqual(collisions, [], `Expected 0 false-positive parallel collisions, found: ${JSON.stringify(collisions)}`);
});

// ============================================================================
// Task 4: Standardized Filename Builder & XML Manifest Exporter (js/importer/xml-export.js)
// ============================================================================

test('getSetAbbreviation maps Chrome, Neon, Sapphire, and unknown sets deterministically', () => {
  assert.equal(getSetAbbreviation('2026 Topps Chrome Marvel'), 'TCM26');
  assert.equal(getSetAbbreviation('2026 Topps Neon Marvel'), 'TNM26');
  assert.equal(getSetAbbreviation('2026 Topps Chrome Marvel Sapphire'), 'TCS26');
  assert.equal(getSetAbbreviation('2026 Topps Chrome Sapphire Marvel Comics'), 'TCS26');
  assert.equal(getSetAbbreviation(''), 'UNK26');
  assert.equal(getSetAbbreviation('Some Other Set'), 'UNK26');
  assert.equal(getSetAbbreviation(null), 'UNK26');
});

test('sanitizeCharacterForFilename enforces §10.2 character naming rules', () => {
  assert.equal(sanitizeCharacterForFilename('Black Cat'), 'BlackCat');
  assert.equal(sanitizeCharacterForFilename('Ultimate Wolverine'), 'UltimateWolverine');
  assert.equal(sanitizeCharacterForFilename('Ghost-Spider'), 'Ghost-Spider');
  assert.equal(sanitizeCharacterForFilename('She-Hulk'), 'She-Hulk');
  assert.equal(sanitizeCharacterForFilename('X-23'), 'X-23');
  assert.equal(sanitizeCharacterForFilename('Thor & Nova'), 'Thor-Nova');
  assert.equal(sanitizeCharacterForFilename('Daredevil & Bullseye'), 'Daredevil-Bullseye');
  assert.equal(sanitizeCharacterForFilename('Daredevil / Bullseye'), 'Daredevil-Bullseye');
  assert.equal(sanitizeCharacterForFilename('SP//dr'), 'SPdr');
  assert.equal(sanitizeCharacterForFilename('U.S. Agent'), 'USAgent');
  assert.equal(sanitizeCharacterForFilename("Hallows' Eve"), 'HallowsEve');
  assert.equal(sanitizeCharacterForFilename(''), 'NotKnown');
  assert.equal(sanitizeCharacterForFilename('   '), 'NotKnown');
  assert.equal(sanitizeCharacterForFilename(null), 'NotKnown');
  assert.equal(sanitizeCharacterForFilename('NotKnown'), 'NotKnown');
  assert.equal(sanitizeCharacterForFilename('Not Known'), 'NotKnown');
});

test('formatSafeSerial formats numbered serials and omits unnumbered', () => {
  assert.equal(formatSafeSerial('72/75'), '72_75');
  assert.equal(formatSafeSerial('08/10'), '08_10');
  assert.equal(formatSafeSerial('071/250'), '071_250');
  assert.equal(formatSafeSerial('Unnumbered'), '');
  assert.equal(formatSafeSerial(''), '');
  assert.equal(formatSafeSerial(null), '');
});

test('buildStandardExportFilename builds §10.2 filenames, omits unnumbered serial, and breaks collisions', () => {
  assert.equal(
    buildStandardExportFilename({
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#FF-50',
      character: 'Wolverine',
      serial: '40/50'
    }),
    'TCM26_FF-50_Wolverine_40_50.webp'
  );

  assert.equal(
    buildStandardExportFilename({
      setName: '2026 Topps Neon Marvel',
      cardNum: '#1UP-9',
      character: 'Thor & Nova',
      serial: 'Unnumbered'
    }),
    'TNM26_1UP-9_Thor-Nova.webp'
  );

  assert.equal(
    buildStandardExportFilename({
      setName: '2026 Topps Chrome Marvel Sapphire',
      cardNum: '#IS-1',
      character: '',
      serial: null
    }),
    'TCS26_IS-1_NotKnown.webp'
  );

  const used = new Set();
  const f1 = buildStandardExportFilename({
    setName: '2026 Topps Neon Marvel',
    cardNum: '#177',
    character: 'Moon Girl',
    parallel: 'Base Card',
    serial: 'Unnumbered'
  }, used);
  const f2 = buildStandardExportFilename({
    setName: '2026 Topps Neon Marvel',
    cardNum: '#177',
    character: 'Moon Girl',
    parallel: 'Chrome Neon Etch',
    serial: 'Unnumbered'
  }, used);
  const f3 = buildStandardExportFilename({
    setName: '2026 Topps Neon Marvel',
    cardNum: '#177',
    character: 'Moon Girl',
    parallel: 'Chrome Neon Etch',
    serial: 'Unnumbered'
  }, used);
  const f4 = buildStandardExportFilename({
    setName: '2026 Topps Neon Marvel',
    cardNum: '#177',
    character: 'Moon Girl',
    parallel: '',
    serial: 'Unnumbered'
  }, used);

  assert.equal(f1, 'TNM26_177_MoonGirl.webp');
  assert.equal(f2, 'TNM26_177_MoonGirl_chrome-neon-etch.webp');
  assert.equal(f3, 'TNM26_177_MoonGirl_2.webp');
  assert.equal(f4, 'TNM26_177_MoonGirl_3.webp');
  assert.equal(used.size, 4);
  assert.equal(used.has('tnm26_177_moongirl.webp'), true);
});

test('escapeXml escapes all 5 XML special characters', () => {
  assert.equal(
    escapeXml(`A & B <tag attr="x" single='y'>`),
    'A &amp; B &lt;tag attr=&quot;x&quot; single=&apos;y&apos;&gt;'
  );
  assert.equal(escapeXml(null), '');
  assert.equal(escapeXml(101), '101');
});

test('buildImportXmlManifest produces §10.2 XML for committed and compact skipped rows with strict escaping', () => {
  const records = [
    {
      action: 'add-custom',
      vaultId: 'custom-101-ff-50-wolverine-gold-speckle-40-50-k9x2a',
      matchedVaultId: '',
      owner: 'Kandy',
      displayId: 101,
      displayTitle: 'Fanfare',
      vaultFolder: 'display-4-chrome-inserts',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#FF-50',
      character: 'Wolverine',
      artist: '',
      subset: 'Fanfare',
      parallel: 'Fanfare — Gold Speckle Refractor',
      serial: '40/50',
      printRun: 50,
      orientation: 'portrait',
      format: 'All Formats',
      pullOdds: '1:591 Hobby / 1:2,119 Mega / 1:3,393 Blaster',
      vaultImagePath: 'assets/cards/display-4-chrome-inserts/custom_d101_ff-50_wolverine_40-50_k9x2a.webp',
      vaultThumbPath: 'assets/thumbs/display-4-chrome-inserts/custom_d101_ff-50_wolverine_40-50_k9x2a.webp',
      sourceFilename: 'Fanfare Wolverine 40_50.JPG',
      sourceSha256: 'e3b0c442',
      cropDHash: 'f0e1d2c3b4a59687',
      confidence: { overall: 0.96, crop: 0.95, set: 0.99, subset: 0.98, character: 0.99, parallel: 0.94, serial: 0.97 },
      duplicateStatus: 'none',
      skipReason: ''
    },
    {
      action: 'skip-sha256',
      vaultId: 'should-be-blank-when-skipped',
      matchedVaultId: 'd3-r5c5',
      owner: 'Kandy',
      displayId: 3,
      displayTitle: "Kandy's Chrome & Base <Cards>",
      vaultFolder: 'display-3-chrome-hits',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#13',
      character: 'Black Cat',
      artist: '',
      subset: 'Base Parallel',
      parallel: 'Purple X-Fractor',
      serial: '72/75',
      printRun: 75,
      orientation: 'portrait',
      format: '',
      pullOdds: '',
      sourceFilename: 'Black Cat "72_75" & copy.JPG',
      sourceSha256: '9f86d081',
      cropDHash: '',
      confidence: {},
      duplicateStatus: 'exact-file-hash',
      skipReason: 'Exact file already imported for d3-r5c5 (Black Cat #13 72/75) <tag & "quote">'
    }
  ];

  const xml = buildImportXmlManifest(records, {
    sourceFolder: 'Chrome & "Neon" <Top>',
    generatedAt: '2026-12-23T10:30:00Z'
  });

  assert.equal(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), true);
  assert.match(
    xml,
    /<VaultCardImport version="1\.0" generatedAt="2026-12-23T10:30:00Z" sourceFolder="Chrome &amp; &quot;Neon&quot; &lt;Top&gt;" totalProcessed="2" committed="1" skipped="1">/
  );
  assert.match(xml, /<Action>add-custom<\/Action>/);
  assert.match(xml, /<VaultId>custom-101-ff-50-wolverine-gold-speckle-40-50-k9x2a<\/VaultId>/);
  assert.match(xml, /<SetAbbreviation>TCM26<\/SetAbbreviation>/);
  assert.match(xml, /<CardId>#FF-50<\/CardId>/);
  assert.match(xml, /<SerialSafe>40_50<\/SerialSafe>/);
  assert.match(xml, /<ExportFilename>TCM26_FF-50_Wolverine_40_50\.webp<\/ExportFilename>/);
  assert.match(
    xml,
    /<Confidence overall="0\.96" crop="0\.95" set="0\.99" subset="0\.98" character="0\.99" parallel="0\.94" serial="0\.97" \/>/
  );

  // Compact audit row checks
  assert.match(xml, /<Action>skip-sha256<\/Action>/);
  assert.match(xml, /<MatchedVaultId>d3-r5c5<\/MatchedVaultId>/);
  assert.match(xml, /<DisplayTitle>Kandy&apos;s Chrome &amp; Base &lt;Cards&gt;<\/DisplayTitle>/);
  assert.match(xml, /<SourceFilename>Black Cat &quot;72_75&quot; &amp; copy\.JPG<\/SourceFilename>/);
  assert.match(
    xml,
    /<SkipReason>Exact file already imported for d3-r5c5 \(Black Cat #13 72\/75\) &lt;tag &amp; &quot;quote&quot;&gt;<\/SkipReason>/
  );
  assert.match(
    xml,
    /<Confidence overall="" crop="" set="" subset="" character="" parallel="" serial="" \/>/
  );
  assert.equal(xml.includes('should-be-blank-when-skipped'), false);
  assert.equal(xml.includes('</VaultCardImport>'), true);

  // Verify no unescaped ampersands anywhere in XML
  assert.equal(/&(?!amp;|lt;|gt;|quot;|apos;)/.test(xml), false);
});

test('formatManifestFilename builds UTC vault-import-YYYYMMDD-HHMMSS.xml name and downloadXmlManifest triggers Blob download', () => {
  const name = formatManifestFilename(new Date('2026-12-23T10:30:05Z'));
  assert.equal(name, 'vault-import-20261223-103005.xml');

  const origDoc = globalThis.document;
  const origCreate = globalThis.URL.createObjectURL;
  const origRevoke = globalThis.URL.revokeObjectURL;
  let clickedLink = null;
  let revokedUrl = null;
  let capturedBlob = null;

  globalThis.URL.createObjectURL = (blob) => {
    capturedBlob = blob;
    return 'blob:mock-xml-url';
  };
  globalThis.URL.revokeObjectURL = (url) => {
    revokedUrl = url;
  };
  globalThis.document = {
    body: {
      appendChild() {}
    },
    createElement(tag) {
      assert.equal(tag, 'a');
      return {
        style: {},
        click() { clickedLink = { href: this.href, download: this.download }; },
        remove() {}
      };
    }
  };
  try {
    downloadXmlManifest('<VaultCardImport version="1.0" />', name);
    assert.deepEqual(clickedLink, { href: 'blob:mock-xml-url', download: name });
    assert.equal(capturedBlob instanceof Blob, true);
    assert.equal(revokedUrl === null || revokedUrl === 'blob:mock-xml-url', true);
  } finally {
    globalThis.document = origDoc;
    globalThis.URL.createObjectURL = origCreate;
    globalThis.URL.revokeObjectURL = origRevoke;
  }

  assert.throws(
    () => buildImportXmlManifest([{ action: 'bad-action' }]),
    /Unsupported XML manifest Action/
  );
  assert.throws(
    () => buildImportXmlManifest([{ action: 'skip-user', duplicateStatus: 'bad-status' }]),
    /Unsupported XML manifest DuplicateStatus/
  );
});

test('writeApprovedOutputsToFolder writes .webp strictly for approved records with fullBlob plus XML manifest', async () => {
  const writes = [];
  const mockDirHandle = {
    async getFileHandle(name, opts) {
      assert.deepEqual(opts, { create: true });
      const entry = { name, chunks: [], closed: false };
      writes.push(entry);
      return {
        async createWritable() {
          return {
            async write(data) { entry.chunks.push(data); },
            async close() { entry.closed = true; }
          };
        }
      };
    }
  };

  const fakeBlob = (tag) => ({ tag });
  const records = [
    {
      action: 'add-custom',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#FF-50',
      character: 'Wolverine',
      serial: '40/50',
      fullBlob: fakeBlob('wolverine')
    },
    {
      action: 'fill-slot',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#138',
      character: 'Moon Girl',
      serial: '1/1',
      fullBlob: fakeBlob('moongirl')
    },
    {
      action: 'replace-photo',
      setName: '2026 Topps Neon Marvel',
      cardNum: '#1UP-9',
      character: 'Thor & Nova',
      serial: 'Unnumbered',
      fullBlob: fakeBlob('thornova')
    },
    {
      action: 'add-custom',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#99',
      character: 'Iron Man',
      serial: '12/50'
      // missing fullBlob -> must NOT fail or write
    },
    {
      action: 'skip-sha256',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#13',
      character: 'Black Cat',
      serial: '72/75',
      fullBlob: fakeBlob('MUST_NOT_WRITE_SHA')
    },
    {
      action: 'skip-duplicate',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#14',
      character: 'Storm',
      serial: '10/25',
      fullBlob: fakeBlob('MUST_NOT_WRITE_DUP')
    },
    {
      action: 'skip-user',
      setName: '2026 Topps Chrome Marvel',
      cardNum: '#15',
      character: 'Rogue',
      serial: 'Unnumbered',
      fullBlob: fakeBlob('MUST_NOT_WRITE_USER')
    }
  ];

  const xml = '<VaultCardImport version="1.0" />';
  const xmlName = 'vault-import-20261223-103005.xml';
  const result = await writeApprovedOutputsToFolder(mockDirHandle, records, xml, xmlName);

  assert.deepEqual(result, { writtenFiles: 3, xmlWritten: true });
  assert.deepEqual(writes.map(w => w.name), [
    'TCM26_FF-50_Wolverine_40_50.webp',
    'TCM26_138_MoonGirl_1_1.webp',
    'TNM26_1UP-9_Thor-Nova.webp',
    xmlName
  ]);
  assert.equal(writes.every(w => w.closed === true), true);
  assert.deepEqual(writes[0].chunks[0], { tag: 'wolverine' });
  assert.equal(writes[3].chunks[0], xml);
});

// ============================================================================
// Task 5: Vision Crop, 4-Point Homography Deskew & Enhancement (js/importer/vision-crop.js)
// ============================================================================

test('transformNormalizedBox and transformNormalizedQuad apply exact clockwise 0/90/180/270 transforms and reorder corners', () => {
  const box = [100, 200, 900, 700];
  assert.deepEqual(transformNormalizedBox(box, 0), [100, 200, 900, 700]);
  assert.deepEqual(transformNormalizedBox(box, 90), [200, 100, 700, 900]);
  assert.deepEqual(transformNormalizedBox(box, 180), [100, 300, 900, 800]);
  assert.deepEqual(transformNormalizedBox(box, 270), [300, 100, 800, 900]);
  assert.deepEqual(transformNormalizedBox(box, 360), [100, 200, 900, 700]);
  assert.equal(transformNormalizedBox(null, 0), null);
  assert.equal(transformNormalizedBox([100, 200, 900], 90), null);
  assert.equal(transformNormalizedBox([100, NaN, 900, 700], 0), null);

  // Tilted portrait quad [tl, tr, br, bl] in normalized [y, x]
  const quad = [[112, 248], [116, 722], [938, 725], [934, 245]];
  assert.deepEqual(transformNormalizedQuad(quad, 0), quad);

  // 90 deg CW: (y', x') = (x, 1000 - y)
  // old bl [934,245] -> [245,66] (tl)
  // old tl [112,248] -> [248,888] (tr)
  // old tr [116,722] -> [722,884] (br)
  // old br [938,725] -> [725,62] (bl)
  assert.deepEqual(transformNormalizedQuad(quad, 90), [
    [245, 66],
    [248, 888],
    [722, 884],
    [725, 62]
  ]);

  // 180 deg CW: (y', x') = (1000 - y, 1000 - x)
  // old br [938,725] -> [62,275] (tl)
  // old bl [934,245] -> [66,755] (tr)
  // old tl [112,248] -> [888,752] (br)
  // old tr [116,722] -> [884,278] (bl)
  assert.deepEqual(transformNormalizedQuad(quad, 180), [
    [62, 275],
    [66, 755],
    [888, 752],
    [884, 278]
  ]);

  // 270 deg CW: (y', x') = (1000 - x, y)
  // old tr [116,722] -> [278,116] (tl)
  // old br [938,725] -> [275,938] (tr)
  // old bl [934,245] -> [755,934] (br)
  // old tl [112,248] -> [752,112] (bl)
  assert.deepEqual(transformNormalizedQuad(quad, 270), [
    [278, 116],
    [275, 938],
    [755, 934],
    [752, 112]
  ]);
  assert.equal(transformNormalizedQuad([[0, 0], [1, 1]], 0), null);
});

test('expandNormalizedBox expands by padFraction on each side and clamps to [0, 1000]', () => {
  assert.deepEqual(expandNormalizedBox([200, 300, 700, 600], 0.1), [150, 270, 750, 630]);
  assert.deepEqual(expandNormalizedBox([50, 40, 960, 950], 0.18), [0, 0, 1000, 1000]);
  assert.deepEqual(expandNormalizedBox([200, 200, 700, 700]), [110, 110, 790, 790]);
  assert.equal(expandNormalizedBox(null, 0.18), null);
});

test('detectAlreadyCropped detects portrait/landscape scans and rejects raw overhead photos', () => {
  assert.equal(detectAlreadyCropped(1000, 1400, [10, 12, 990, 988], 'portrait'), true);
  assert.equal(detectAlreadyCropped(1000, 1400, [30, 30, 970, 970], 'portrait'), true);
  assert.equal(detectAlreadyCropped(1000, 1400, [31, 10, 990, 990], 'portrait'), false);
  assert.equal(detectAlreadyCropped(1400, 1000, [0, 0, 1000, 1000], 'landscape'), true);
  assert.equal(detectAlreadyCropped(1400, 1000, [0, 0, 1000, 1000], 'portrait'), false);
  assert.equal(detectAlreadyCropped(3000, 4000, [112, 248, 938, 725], 'portrait'), false);
  assert.equal(detectAlreadyCropped(3000, 4000, [0, 0, 1000, 1000], 'portrait'), true);
  assert.equal(detectAlreadyCropped(2000, 4000, [0, 0, 1000, 1000], 'portrait'), false);
  assert.equal(detectAlreadyCropped(0, 1400, [0, 0, 1000, 1000], 'portrait'), false);
});

test('validateQuadGeometry validates convex aspect and interior angles for portrait and landscape quads', () => {
  const validPortrait = [[100, 100], [350, 100], [350, 450], [100, 450]];
  const pv = validateQuadGeometry(validPortrait, 'portrait');
  assert.equal(pv.valid, true);
  assert.ok(Math.abs(pv.aspectRatio - (2.5 / 3.5)) < 0.001);
  assert.ok(pv.maxAngleDeviation < 0.001);

  const validLandscape = [[100, 100], [450, 100], [450, 350], [100, 350]];
  const lv = validateQuadGeometry(validLandscape, 'landscape');
  assert.equal(lv.valid, true);
  assert.ok(Math.abs(lv.aspectRatio - (3.5 / 2.5)) < 0.001);

  // Distorted / narrow aspect rejected
  const narrow = [[100, 100], [200, 100], [200, 450], [100, 450]];
  assert.equal(validateQuadGeometry(narrow, 'portrait').valid, false);

  // Skewed angle > 15 degrees rejected
  const skewed = [[100, 100], [350, 100], [470, 450], [220, 450]];
  const sv = validateQuadGeometry(skewed, 'portrait');
  assert.equal(sv.valid, false);
  assert.ok(sv.maxAngleDeviation > 15);

  // Non-convex (bowtie / dented) rejected
  const bowtie = [[100, 100], [350, 450], [350, 100], [100, 450]];
  assert.equal(validateQuadGeometry(bowtie, 'portrait').valid, false);

  const concave = [[100, 100], [350, 100], [220, 220], [100, 450]];
  assert.equal(validateQuadGeometry(concave, 'portrait').valid, false);
});

test('computeHomographyMatrix solves projective transforms accurately and rejects degenerate quads', () => {
  const src = [[20, 20], [80, 20], [80, 120], [20, 120]];
  const dst = [[0, 0], [50, 0], [50, 70], [0, 70]];
  const H = computeHomographyMatrix(dst, src);
  assert.ok(H instanceof Float64Array);
  assert.equal(H.length, 9);

  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i];
    const w = H[6] * u + H[7] * v + H[8];
    const x = (H[0] * u + H[1] * v + H[2]) / w;
    const y = (H[3] * u + H[4] * v + H[5]) / w;
    assert.ok(Math.abs(x - src[i][0]) < 1e-6);
    assert.ok(Math.abs(y - src[i][1]) < 1e-6);
  }

  assert.throws(() => computeHomographyMatrix([[0, 0], [10, 0], [20, 0], [30, 0]], src));
});

test('warpRgbaPureJs removes magenta mat completely and yields crisp white card pixels', () => {
  const srcW = 100;
  const srcH = 140;
  const src = new Uint8ClampedArray(srcW * srcH * 4);
  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const idx = (y * srcW + x) * 4;
      const insideCard = x >= 20 && x < 80 && y >= 20 && y < 120;
      src[idx] = insideCard ? 245 : 200;
      src[idx + 1] = insideCard ? 245 : 40;
      src[idx + 2] = insideCard ? 245 : 180;
      src[idx + 3] = 255;
    }
  }

  const dstW = 50;
  const dstH = 70;
  const out = warpRgbaPureJs(src, srcW, srcH, [[20, 20], [80, 20], [80, 120], [20, 120]], dstW, dstH);
  assert.ok(out instanceof Uint8ClampedArray);
  assert.equal(out.length, dstW * dstH * 4);

  let magentaCount = 0;
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const a = out[i + 3];
    if (r > 180 && g < 100 && b > 140) magentaCount++;
    assert.equal(r, 245);
    assert.equal(g, 245);
    assert.equal(b, 245);
    assert.equal(a, 255);
  }
  assert.equal(magentaCount, 0);
});

test('computeDHashFromRgba produces dedupe-compatible 16-char hex hashes stable under brightness shift and distinct across patterns', () => {
  const w = 64;
  const h = 64;
  const imgA = new Uint8ClampedArray(w * h * 4);
  const imgABright = new Uint8ClampedArray(w * h * 4);
  const imgB = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const valA = Math.round(((x + y * 0.25) / (w + h * 0.25)) * 200);
      imgA[idx] = valA;
      imgA[idx + 1] = valA;
      imgA[idx + 2] = valA;
      imgA[idx + 3] = 255;

      const valBright = Math.min(255, valA + 25);
      imgABright[idx] = valBright;
      imgABright[idx + 1] = valBright;
      imgABright[idx + 2] = valBright;
      imgABright[idx + 3] = 255;

      // Distinct reversed + checkerboard pattern
      const valB = (((Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0) ? 230 : 20);
      imgB[idx] = valB;
      imgB[idx + 1] = valB;
      imgB[idx + 2] = valB;
      imgB[idx + 3] = 255;
    }
  }

  const hashA = computeDHashFromRgba(imgA, w, h);
  const hashABright = computeDHashFromRgba(imgABright, w, h);
  const hashB = computeDHashFromRgba(imgB, w, h);

  assert.match(hashA, /^[0-9a-f]{16}$/);
  assert.match(hashABright, /^[0-9a-f]{16}$/);
  assert.match(hashB, /^[0-9a-f]{16}$/);
  assert.ok(hammingDistanceHex64(hashA, hashABright) <= 2);
  assert.ok(hammingDistanceHex64(hashA, hashB) > 10);

  // Direct check with dedupe.js Layer 2 matcher
  const index = buildVaultDedupeIndex({
    cards: [{ id: 'c1', display: 3, set: '2026 Topps Chrome Marvel', cardNum: '#13', character: 'Black Cat', parallel: 'Purple', serial: '72/75', missing: false }],
    manifest: { version: 1, cropDHashes: { c1: hashA } }
  });
  assert.equal(checkLayer2DHash(hashABright, index).matched, true);
  assert.equal(checkLayer2DHash(hashB, index).matched, false);
});

test('applyPureJsEnhancement avoids NaN/out-of-range, lifts low-contrast serialRectPx, and leaves distant pixels untouched', () => {
  const w = 100;
  const h = 100;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      // Uniform mid-dark base with faint low-contrast stamped digits inside [60..90, 70..86]
      let v = 40;
      const inSerial = x >= 60 && x < 90 && y >= 70 && y < 86;
      if (inSerial && ((x - 60) % 6 === 2 || (x - 60) % 6 === 3) && y >= 73 && y <= 82) {
        v = 56; // faint +16 luminance difference
      }
      src[idx] = v;
      src[idx + 1] = v;
      src[idx + 2] = v;
      src[idx + 3] = 255;
    }
  }

  const serialRectPx = { x: 60, y: 70, width: 30, height: 16 };
  const boostedOnly = applyPureJsEnhancement(src, w, h, {
    enhance: false,
    boostSerial: true,
    serialRectPx
  });

  assert.equal(boostedOnly.length, src.length);
  let srcMin = 255, srcMax = 0, outMin = 255, outMax = 0;
  for (let y = 70; y < 86; y++) {
    for (let x = 60; x < 90; x++) {
      const idx = (y * w + x) * 4;
      srcMin = Math.min(srcMin, src[idx]);
      srcMax = Math.max(srcMax, src[idx]);
      outMin = Math.min(outMin, boostedOnly[idx]);
      outMax = Math.max(outMax, boostedOnly[idx]);
    }
  }
  assert.ok((outMax - outMin) > (srcMax - srcMin) + 20, `Expected serial contrast lift: src=${srcMax - srcMin}, out=${outMax - outMin}`);

  // Distant pixels outside the 10px feathered border must be completely untouched
  for (let y = 0; y < 55; y++) {
    for (let x = 0; x < 45; x++) {
      const idx = (y * w + x) * 4;
      assert.equal(boostedOnly[idx], src[idx]);
      assert.equal(boostedOnly[idx + 1], src[idx + 1]);
      assert.equal(boostedOnly[idx + 2], src[idx + 2]);
      assert.equal(boostedOnly[idx + 3], 255);
    }
  }

  // Full enhance + boost pass with specular highlight pixel stays valid integer in [0..255]
  const noisy = new Uint8ClampedArray(src);
  noisy[0] = 255; noisy[1] = 255; noisy[2] = 255; noisy[3] = 255;
  const fullOut = applyPureJsEnhancement(noisy, w, h, {
    enhance: true,
    boostSerial: true,
    serialRectPx
  });
  for (let i = 0; i < fullOut.length; i++) {
    assert.equal(Number.isFinite(fullOut[i]), true);
    assert.ok(fullOut[i] >= 0 && fullOut[i] <= 255);
  }
});

test('resolveWarpMode keeps null cardBox uncropped on 3:4/4:3 photos and honors customQuadPx on graded slabs', () => {
  // Missing cardBox on 3:4 portrait or 4:3 landscape must NOT falsely trigger already-cropped
  assert.equal(detectAlreadyCropped(3000, 4000, null, 'portrait'), false);
  assert.equal(detectAlreadyCropped(4000, 3000, null, 'landscape'), false);

  const nullBoxPortrait = resolveWarpMode({
    rotW: 3000,
    rotH: 4000,
    rotCardBox: null,
    orientation: 'portrait',
    caseType: 'raw'
  });
  assert.equal(nullBoxPortrait.autoAlreadyCropped, false);
  assert.equal(nullBoxPortrait.skipWarp, false);
  assert.equal(nullBoxPortrait.dstW, 1000);
  assert.equal(nullBoxPortrait.dstH, 1400);

  const nullBoxLandscape = resolveWarpMode({
    rotW: 4000,
    rotH: 3000,
    rotCardBox: null,
    orientation: 'landscape',
    caseType: 'penny-sleeve'
  });
  assert.equal(nullBoxLandscape.autoAlreadyCropped, false);
  assert.equal(nullBoxLandscape.skipWarp, false);
  assert.equal(nullBoxLandscape.dstW, 1400);
  assert.equal(nullBoxLandscape.dstH, 1000);

  // Graded slab without customQuadPx skips warp and preserves aspect ratio
  const slabAuto = resolveWarpMode({
    rotW: 1000,
    rotH: 1800,
    rotCardBox: [150, 100, 920, 900],
    orientation: 'portrait',
    caseType: 'graded-slab'
  });
  assert.equal(slabAuto.skipWarp, true);
  assert.equal(slabAuto.dstW, 778);
  assert.equal(slabAuto.dstH, 1400);

  // Graded slab WITH manual customQuadPx MUST warp to 1000x1400 (or 1400x1000 landscape)
  const customQuadPx = [[120, 220], [880, 220], [880, 1280], [120, 1280]];
  const slabCustom = resolveWarpMode({
    rotW: 1000,
    rotH: 1800,
    rotCardBox: [150, 100, 920, 900],
    orientation: 'portrait',
    caseType: 'graded-slab',
    customQuadPx
  });
  assert.equal(slabCustom.hasCustomQuad, true);
  assert.equal(slabCustom.skipWarp, false);
  assert.equal(slabCustom.dstW, 1000);
  assert.equal(slabCustom.dstH, 1400);

  // Graded slab with explicit useFullImage=true skips warp and keeps natural slab aspect ratio
  const slabFullOverride = resolveWarpMode({
    rotW: 1000,
    rotH: 1800,
    rotCardBox: [150, 100, 920, 900],
    orientation: 'portrait',
    caseType: 'graded-slab',
    customQuadPx,
    useFullImage: true
  });
  assert.equal(slabFullOverride.skipWarp, true);
  assert.equal(slabFullOverride.dstW, 778);
  assert.equal(slabFullOverride.dstH, 1400);
});

// ============================================================================
// Task 6: Atomic GitHub Tree Batch Committer (js/importer/github-batch.js)
// ============================================================================

function makeApprovedRecord(i, overrides = {}) {
  const isNeon = i % 2 === 1;
  const folder = isNeon ? 'display-5-neon-hits' : 'display-3-chrome-hits';
  const setName = isNeon ? '2026 Topps Neon Marvel' : '2026 Topps Chrome Marvel';
  const id = `custom-batch-${i}`;
  const baseFilename = `custom_${i}`;
  const fullExt = overrides.fullExt || 'webp';
  return {
    action: 'add-custom',
    folder,
    baseFilename,
    fullExt,
    fullBase64: `FULL_B64_${i}`,
    thumbBase64: `THUMB_B64_${i}`,
    sourceSha256: String(i).padStart(64, 'a'),
    cropDHash: i.toString(16).padStart(16, '0'),
    setName,
    cardObj: {
      id,
      display: isNeon ? 5 : 3,
      owner: 'Kandy',
      set: setName,
      cardNum: `#${i + 1}`,
      character: `Hero ${i}`,
      subset: isNeon ? 'Neon Parallel' : 'Base Parallel',
      parallel: 'Gold Refractor',
      serial: '01/50',
      printRun: 50,
      missing: false,
      isCustom: true,
      folder,
      baseFilename,
      recommendedPath: `assets/cards/${folder}/${baseFilename}.${fullExt}`
    },
    ...overrides
  };
}

function createFakeGitHubTreeServer(initialState = {}) {
  const state = {
    headSha: initialState.headSha || 'commit-sha-0',
    commits: new Map([
      [
        initialState.headSha || 'commit-sha-0',
        {
          sha: initialState.headSha || 'commit-sha-0',
          treeSha: 'tree-sha-0',
          parents: [],
          message: 'initial',
          files: {
            'js/custom-cards.json': JSON.stringify(initialState.customStore || { cards: [], deletedIds: [] }),
            'js/collection-status.json': JSON.stringify(initialState.statusOverrides || {}),
            ...(initialState.manifest === null
              ? {}
              : {
                  'js/import-manifest.json': JSON.stringify(
                    initialState.manifest || { version: 1, updatedAt: 0, sourceHashes: {}, cropDHashes: {} }
                  )
                })
          }
        }
      ]
    ]),
    blobs: new Map(),
    trees: new Map(),
    blobUploadCalls: [],
    treeCalls: [],
    commitCalls: [],
    patchCalls: [],
    overlayFetchCalls: [],
    inFlightBlobs: 0,
    maxInFlightBlobs: 0,
    blobCounter: 0,
    treeCounter: 0,
    commitCounter: 0,
    beforePatchRef: initialState.beforePatchRef || null,
    onBlobUpload: initialState.onBlobUpload || null
  };

  const fetchImpl = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input.url;
    const url = new URL(urlStr);
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'POST' && url.pathname.endsWith('/git/blobs')) {
      state.inFlightBlobs++;
      if (state.inFlightBlobs > state.maxInFlightBlobs) {
        state.maxInFlightBlobs = state.inFlightBlobs;
      }
      try {
        await new Promise(r => setTimeout(r, 8));
        state.blobUploadCalls.push(body);
        if (state.onBlobUpload) {
          const overrideRes = await state.onBlobUpload(body, state.blobUploadCalls.length);
          if (overrideRes) return overrideRes;
        }
        const sha = `blob-sha-${++state.blobCounter}`;
        state.blobs.set(sha, body);
        return makeJsonResponse({ sha, url: `https://api.github.com/blobs/${sha}` }, 201);
      } finally {
        state.inFlightBlobs--;
      }
    }

    if (method === 'GET' && /\/git\/ref\/heads\//.test(url.pathname)) {
      return makeJsonResponse({ ref: 'refs/heads/main', object: { sha: state.headSha, type: 'commit' } });
    }

    if (method === 'GET' && /\/git\/commits\/[^/]+$/.test(url.pathname)) {
      const sha = decodeURIComponent(url.pathname.split('/').pop());
      const c = state.commits.get(sha);
      if (!c) return makeJsonResponse({ message: 'Not Found' }, 404);
      return makeJsonResponse({ sha: c.sha, tree: { sha: c.treeSha }, parents: c.parents.map(p => ({ sha: p })) });
    }

    if (method === 'GET' && /\/contents\/(.+)$/.test(url.pathname)) {
      const relPath = decodeURIComponent(url.pathname.match(/\/contents\/(.+)$/)[1]);
      const ref = url.searchParams.get('ref') || state.headSha;
      state.overlayFetchCalls.push({ relPath, ref });
      const commitObj = state.commits.get(ref) || state.commits.get(state.headSha);
      if (!commitObj || !Object.prototype.hasOwnProperty.call(commitObj.files, relPath)) {
        return makeJsonResponse({ message: 'Not Found' }, 404);
      }
      const raw = commitObj.files[relPath];
      const accept = new Headers(init.headers || {}).get('Accept') || '';
      if (accept.includes('raw')) {
        return new Response(raw, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return makeJsonResponse({
        type: 'file',
        encoding: 'base64',
        content: Buffer.from(raw, 'utf8').toString('base64')
      });
    }

    if (method === 'POST' && url.pathname.endsWith('/git/trees')) {
      const sha = `tree-sha-${++state.treeCounter}`;
      state.treeCalls.push(body);
      state.trees.set(sha, body);
      return makeJsonResponse({ sha, tree: body.tree }, 201);
    }

    if (method === 'POST' && url.pathname.endsWith('/git/commits')) {
      const sha = `commit-sha-${++state.commitCounter}`;
      const parentSha = body.parents[0];
      const parentCommit = state.commits.get(parentSha);
      const treeDef = state.trees.get(body.tree);
      const files = { ...(parentCommit ? parentCommit.files : {}) };
      for (const entry of treeDef.tree) {
        const blob = state.blobs.get(entry.sha);
        if (blob && blob.encoding === 'base64') {
          files[entry.path] = Buffer.from(blob.content, 'base64').toString('utf8');
        }
      }
      const commitRec = { sha, treeSha: body.tree, parents: body.parents, message: body.message, files };
      state.commits.set(sha, commitRec);
      state.commitCalls.push(body);
      return makeJsonResponse({ sha, tree: { sha: body.tree }, message: body.message }, 201);
    }

    if (method === 'PATCH' && /\/git\/refs\/heads\//.test(url.pathname)) {
      state.patchCalls.push(body);
      if (state.beforePatchRef) {
        const overrideRes = await state.beforePatchRef(body, state.patchCalls.length, state);
        if (overrideRes) return overrideRes;
      }
      state.headSha = body.sha;
      return makeJsonResponse({ ref: 'refs/heads/main', object: { sha: body.sha, type: 'commit' } });
    }

    throw new Error(`Unexpected GitHub mock call: ${method} ${urlStr}`);
  };

  return { fetchImpl, state };
}

test('commitImportBatch validates ghConfig and short-circuits empty approvedRecords', async () => {
  const server = createFakeGitHubTreeServer();
  await assert.rejects(() => commitImportBatch({ ghConfig: null, approvedRecords: [], fetchImpl: server.fetchImpl }));
  await assert.rejects(() => commitImportBatch({ ghConfig: { owner: 'a', repo: 'b', token: '' }, approvedRecords: [], fetchImpl: server.fetchImpl }));

  const empty = await commitImportBatch({
    ghConfig: { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_test' },
    approvedRecords: [],
    fetchImpl: server.fetchImpl
  });
  assert.deepEqual(empty.commits, []);
  assert.deepEqual(empty.uploadedImagePaths, []);
  assert.equal(server.state.blobUploadCalls.length, 0);
  assert.equal(server.state.patchCalls.length, 0);
});

test('commitImportBatch chunks 45 cards into 2 commits (40+5), caps blob concurrency <=4, and merges overlays with photoExt webp', async () => {
  const server = createFakeGitHubTreeServer({
    customStore: {
      cards: [{ id: 'custom-existing', display: 3, set: '2026 Topps Chrome Marvel', cardNum: '#99', character: 'Cyclops', missing: false, isCustom: true, folder: 'display-3-chrome-hits', baseFilename: 'custom_existing', recommendedPath: 'assets/cards/display-3-chrome-hits/custom_existing.webp' }],
      deletedIds: ['custom-deleted']
    },
    statusOverrides: {
      'd1-r1c1': { missing: true, updatedAt: 100 }
    },
    manifest: {
      version: 1,
      updatedAt: 100,
      sourceHashes: {
        ['f'.repeat(64)]: { cardId: 'custom-deleted', importedAt: 50 },
        ['e'.repeat(64)]: { cardId: 'custom-existing', importedAt: 60 }
      },
      cropDHashes: {
        'custom-deleted': '1111111111111111',
        'custom-existing': '2222222222222222'
      }
    }
  });

  const records = Array.from({ length: 45 }, (_, i) => makeApprovedRecord(i));
  // Make record 44 a fill-slot action on d1-r1c1
  records[44] = {
    action: 'fill-slot',
    targetCardId: 'd1-r1c1',
    folder: 'display-1-moon-girl',
    baseFilename: 'mg_red',
    fullExt: 'webp',
    fullBase64: 'FILL_FULL_B64',
    thumbBase64: 'FILL_THUMB_B64',
    sourceSha256: 'c'.repeat(64),
    cropDHash: 'abcdef0123456789',
    serial: '03/5',
    setName: '2026 Topps Chrome Marvel'
  };

  const progressEvents = [];
  const result = await commitImportBatch({
    ghConfig: { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_test' },
    approvedRecords: records,
    fetchImpl: server.fetchImpl,
    chunkSize: 40,
    blobConcurrency: 4,
    retryBaseMs: 0,
    onProgress: (ev) => progressEvents.push(ev)
  });

  assert.equal(result.commits.length, 2);
  assert.equal(result.commits[0].cardCount, 40);
  assert.equal(result.commits[1].cardCount, 5);
  assert.match(result.commits[0].message, /feat\(import\): batch import 40 cards/i);
  assert.match(result.commits[0].message, /Chrome: 20/);
  assert.match(result.commits[0].message, /Neon: 20/);
  assert.match(result.commits[1].message, /feat\(import\): batch import 5 cards/i);
  assert.ok(server.state.maxInFlightBlobs <= 4, `Expected concurrency <= 4, got ${server.state.maxInFlightBlobs}`);
  assert.ok(server.state.maxInFlightBlobs >= 2, `Expected concurrent blob uploads >= 2, got ${server.state.maxInFlightBlobs}`);
  assert.equal(result.uploadedImagePaths.length, 90);
  assert.equal(server.state.commitCalls[1].parents[0], result.commits[0].sha);
  assert.equal(server.state.treeCalls[1].base_tree, server.state.commits.get(result.commits[0].sha).treeSha);

  // 90 image blobs + 6 JSON blobs (3 per chunk)
  assert.equal(server.state.blobUploadCalls.length, 96);

  // Verify fill-slot wrote photoExt: 'webp' and serial
  assert.equal(result.updatedStatusOverrides['d1-r1c1'].missing, false);
  assert.equal(result.updatedStatusOverrides['d1-r1c1'].serial, '03/5');
  assert.equal(result.updatedStatusOverrides['d1-r1c1'].photoExt, 'webp');

  // Verify pruneImportManifest dropped deleted custom card while keeping existing + newly added
  assert.equal(result.updatedManifest.sourceHashes['f'.repeat(64)], undefined);
  assert.equal(result.updatedManifest.cropDHashes['custom-deleted'], undefined);
  assert.equal(result.updatedManifest.sourceHashes['e'.repeat(64)].cardId, 'custom-existing');
  assert.equal(result.updatedManifest.sourceHashes['c'.repeat(64)].cardId, 'd1-r1c1');
  assert.equal(result.updatedManifest.cropDHashes['d1-r1c1'], 'abcdef0123456789');
  assert.equal(result.updatedCustomStore.cards.length, 45); // 1 existing + 44 add-custom
  assert.ok(progressEvents.some(e => e.phase === 'chunk-committed'));
  assert.ok(progressEvents.some(e => e.phase === 'done'));
});

test('commitImportBatch retries 403/429/5xx with backoff on blob upload and fails fast on 401', async () => {
  const attempts = { count: 0 };
  const server = createFakeGitHubTreeServer({
    onBlobUpload: () => {
      attempts.count++;
      if (attempts.count === 1) return makeJsonResponse({ message: 'rate limit' }, 429);
      if (attempts.count === 2) return makeJsonResponse({ message: 'secondary rate limit' }, 403);
      if (attempts.count === 3) return new Response('gateway error', { status: 502 });
      return null;
    }
  });

  const result = await commitImportBatch({
    ghConfig: { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_test' },
    approvedRecords: [makeApprovedRecord(1)],
    fetchImpl: server.fetchImpl,
    retryBaseMs: 0
  });
  assert.equal(result.commits.length, 1);
  // 3 failed attempts + 2 image blobs + 3 json blobs = 8
  assert.equal(server.state.blobUploadCalls.length, 8);

  const authFailServer = createFakeGitHubTreeServer({
    onBlobUpload: () => makeJsonResponse({ message: 'Bad credentials' }, 401)
  });
  await assert.rejects(
    () => commitImportBatch({
      ghConfig: { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_bad' },
      approvedRecords: [makeApprovedRecord(2)],
      fetchImpl: authFailServer.fetchImpl,
      retryBaseMs: 0
    }),
    /401|Bad credentials/
  );
  assert.equal(authFailServer.state.blobUploadCalls.length, 1);
});

test('commitImportBatch rebases on HTTP 422 without re-uploading image blobs and merges concurrent remote edits', async () => {
  const server = createFakeGitHubTreeServer({
    customStore: { cards: [], deletedIds: [] },
    statusOverrides: {},
    manifest: {
      version: 1,
      updatedAt: 100,
      sourceHashes: { ['d'.repeat(64)]: { cardId: 'custom-stale', importedAt: 50 } },
      cropDHashes: { 'custom-stale': '0000000000000001' }
    },
    beforePatchRef: (_body, callNum, st) => {
      if (callNum === 1) {
        // Simulate another device pushing a commit mid-upload
        st.headSha = 'commit-sha-remote';
        st.commits.set('commit-sha-remote', {
          sha: 'commit-sha-remote',
          treeSha: 'tree-sha-remote',
          parents: ['commit-sha-0'],
          message: 'remote edit from phone',
          files: {
            'js/custom-cards.json': JSON.stringify({
              cards: [{ id: 'custom-phone-card', display: 3, cardNum: '#77', character: 'Gambit', missing: false, isCustom: true, folder: 'display-3-chrome-hits', baseFilename: 'custom_phone', recommendedPath: 'assets/cards/display-3-chrome-hits/custom_phone.webp' }],
              deletedIds: ['custom-stale']
            }),
            'js/collection-status.json': JSON.stringify({
              'd2-r1c1': { missing: false, serial: '10/25', updatedAt: 500 }
            }),
            'js/import-manifest.json': JSON.stringify({
              version: 1,
              updatedAt: 500,
              sourceHashes: {
                ['d'.repeat(64)]: { cardId: 'custom-stale', importedAt: 50 },
                ['b'.repeat(64)]: { cardId: 'custom-phone-card', importedAt: 500 }
              },
              cropDHashes: {
                'custom-stale': '0000000000000001',
                'custom-phone-card': '9999999999999999'
              }
            })
          }
        });
        return makeJsonResponse({ message: 'Update is not a fast forward' }, 422);
      }
      return null;
    }
  });

  const records = [
    makeApprovedRecord(10),
    {
      action: 'fill-slot',
      targetCardId: 'd1-r1c2',
      folder: 'display-1-moon-girl',
      baseFilename: 'mg_gold',
      fullExt: 'webp',
      fullBase64: 'FILL_GOLD_FULL',
      thumbBase64: 'FILL_GOLD_THUMB',
      sourceSha256: '1'.repeat(64),
      cropDHash: '1234567890abcdef',
      serial: '12/50',
      setName: '2026 Topps Chrome Marvel'
    }
  ];

  const result = await commitImportBatch({
    ghConfig: { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_test' },
    approvedRecords: records,
    fetchImpl: server.fetchImpl,
    retryBaseMs: 0
  });

  assert.equal(result.commits.length, 1);
  assert.equal(server.state.patchCalls.length, 2);
  // Image blobs uploaded ONCE (4 image blobs), JSON overlays re-uploaded on rebase (3 * 2 = 6) -> total 10
  assert.equal(server.state.blobUploadCalls.length, 10);
  const imageBlobCalls = server.state.blobUploadCalls.filter(b =>
    ['FULL_B64_10', 'THUMB_B64_10', 'FILL_GOLD_FULL', 'FILL_GOLD_THUMB'].includes(b.content)
  );
  assert.equal(imageBlobCalls.length, 4, 'Must reuse cached image blob SHAs without re-uploading on 422 rebase');

  // Verify second tree used the remote head's base_tree and parent
  assert.equal(server.state.treeCalls[1].base_tree, 'tree-sha-remote');
  assert.equal(server.state.commitCalls[1].parents[0], 'commit-sha-remote');

  // Verify both remote edits AND batch edits are preserved, and deleted custom-stale is pruned
  const ids = result.updatedCustomStore.cards.map(c => c.id);
  assert.ok(ids.includes('custom-phone-card'));
  assert.ok(ids.includes('custom-batch-10'));
  assert.equal(result.updatedStatusOverrides['d2-r1c1'].serial, '10/25');
  assert.equal(result.updatedStatusOverrides['d1-r1c2'].photoExt, 'webp');
  assert.equal(result.updatedManifest.sourceHashes['d'.repeat(64)], undefined);
  assert.equal(result.updatedManifest.sourceHashes['b'.repeat(64)].cardId, 'custom-phone-card');
  assert.equal(result.updatedManifest.sourceHashes['1'.repeat(64)].cardId, 'd1-r1c2');
});

test('commitImportBatch tolerates 404 import-manifest.json and handles jpg fullExt + custom replace-photo', async () => {
  const server = createFakeGitHubTreeServer({
    manifest: null,
    customStore: {
      cards: [{
        id: 'custom-old',
        display: 3,
        set: '2026 Topps Chrome Marvel',
        cardNum: '#15',
        character: 'Storm',
        missing: false,
        isCustom: true,
        folder: 'display-3-chrome-hits',
        baseFilename: 'custom_storm',
        recommendedPath: 'assets/cards/display-3-chrome-hits/custom_storm.jpg'
      }],
      deletedIds: []
    },
    statusOverrides: {
      'd3-r1c1': { missing: false, serial: '04/10', photoExt: 'webp', updatedAt: 100 }
    }
  });

  const result = await commitImportBatch({
    ghConfig: { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_test' },
    approvedRecords: [
      {
        action: 'fill-slot',
        targetCardId: 'd1-r2c1',
        folder: 'display-1-moon-girl',
        baseFilename: 'mg_blue',
        fullExt: 'jpg',
        fullBase64: 'MG_JPG',
        thumbBase64: 'MG_THUMB',
        sourceSha256: '2'.repeat(64),
        cropDHash: '2222333344445555',
        serial: '05/150',
        setName: '2026 Topps Chrome Marvel'
      },
      {
        action: 'replace-photo',
        targetCardId: 'd3-r1c1',
        folder: 'display-3-chrome-hits',
        baseFilename: 'd3_r1c1_card',
        fullExt: 'jpg',
        fullBase64: 'R_JPG',
        thumbBase64: 'R_THUMB',
        sourceSha256: '3'.repeat(64),
        cropDHash: '3333444455556666',
        setName: '2026 Topps Chrome Marvel'
      },
      {
        action: 'replace-photo',
        targetCardId: 'custom-old',
        folder: 'display-3-chrome-hits',
        baseFilename: 'custom_storm',
        fullExt: 'webp',
        fullBase64: 'STORM_WEBP',
        thumbBase64: 'STORM_THUMB',
        sourceSha256: '4'.repeat(64),
        cropDHash: '4444555566667777',
        setName: '2026 Topps Chrome Marvel'
      }
    ],
    fetchImpl: server.fetchImpl,
    retryBaseMs: 0
  });

  assert.equal(result.commits.length, 1);
  assert.equal('photoExt' in result.updatedStatusOverrides['d1-r2c1'], false);
  assert.equal('photoExt' in result.updatedStatusOverrides['d3-r1c1'], false);
  assert.equal(
    result.updatedCustomStore.cards.find(c => c.id === 'custom-old').recommendedPath,
    'assets/cards/display-3-chrome-hits/custom_storm.webp'
  );
  assert.equal(result.updatedManifest.version, 1);
  assert.equal(result.updatedManifest.sourceHashes['4'.repeat(64)].cardId, 'custom-old');
});

// ============================================================================
// Final Fix Wave Regressions (V1.24)
// ============================================================================

test('POST /api/identify-card preserves Gemini 429/503 with sanitized Retry-After and maps 500 to 502', async () => {
  const mock429 = createMockFetch({
    geminiHandler: () =>
      new Response(`rate limited ${TEST_GEMINI_KEY}`, {
        status: 429,
        headers: { 'Retry-After': '3' }
      })
  });
  const worker429 = createWorkerHandler({ fetchImpl: mock429.fetchImpl });
  const res429 = await worker429.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res429.status, 429);
  assert.equal(res429.headers.get('Retry-After'), '3');
  assert.equal(mock429.state.geminiCalls, 2);
  const body429 = await res429.text();
  assert.equal(body429.includes(TEST_GEMINI_KEY), false);

  const mock503Clamp = createMockFetch({
    geminiHandler: () =>
      new Response('temporarily unavailable', {
        status: 503,
        headers: { 'Retry-After': '120' }
      })
  });
  const worker503 = createWorkerHandler({ fetchImpl: mock503Clamp.fetchImpl });
  const res503 = await worker503.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res503.status, 503);
  assert.equal(res503.headers.get('Retry-After'), '60');
  assert.equal(mock503Clamp.state.geminiCalls, 2);

  const mockBadRetry = createMockFetch({
    geminiHandler: () =>
      new Response('rate limited', {
        status: 429,
        headers: { 'Retry-After': 'not-a-number' }
      })
  });
  const workerBadRetry = createWorkerHandler({ fetchImpl: mockBadRetry.fetchImpl });
  const resBadRetry = await workerBadRetry.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(resBadRetry.status, 429);
  assert.equal(resBadRetry.headers.get('Retry-After'), null);

  const mock500 = createMockFetch({
    geminiHandler: () => new Response('upstream failure', { status: 500 })
  });
  const worker500 = createWorkerHandler({ fetchImpl: mock500.fetchImpl });
  const res500 = await worker500.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(res500.status, 502);
  assert.equal(mock500.state.geminiCalls, 1);
});

test('POST /api/identify-card ignores thought: true parts and trims whitespace before stripping markdown fences', async () => {
  const mockThinking = createMockFetch({
    geminiHandler: () =>
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'Let me check the border and corner stamp carefully...' },
                { text: `  \n\`\`\`json\n${JSON.stringify(SAMPLE_IDENTIFY_RESULT)}\n\`\`\`  ` }
              ]
            }
          }
        ]
      })
  });
  const workerThinking = createWorkerHandler({ fetchImpl: mockThinking.fetchImpl });
  const resThinking = await workerThinking.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(resThinking.status, 200);
  assert.deepEqual(await resThinking.json(), SAMPLE_IDENTIFY_RESULT);

  const mockPlainFence = createMockFetch({
    geminiHandler: () =>
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'Internal reasoning text.' },
                { text: `\n\n\`\`\`\n${JSON.stringify(SAMPLE_IDENTIFY_RESULT)}\n\`\`\`\n` }
              ]
            }
          }
        ]
      })
  });
  const workerPlain = createWorkerHandler({ fetchImpl: mockPlainFence.fetchImpl });
  const resPlain = await workerPlain.fetch(makeIdentifyRequest(), DEFAULT_ENV, {});
  assert.equal(resPlain.status, 200);
  assert.deepEqual(await resPlain.json(), SAMPLE_IDENTIFY_RESULT);
});

test('buildImportXmlManifest deduplicates colliding preset exportFilename values on approved records', () => {
  const records = [
    {
      action: 'add-custom',
      vaultId: 'custom-dd-1',
      setName: '2026 Topps Neon Marvel',
      cardNum: '#19',
      character: 'Daredevil',
      parallel: 'Red Foil',
      serial: 'Unnumbered',
      exportFilename: 'TNM26_19_Daredevil.webp',
      sourceFilename: 'img1.jpg'
    },
    {
      action: 'add-custom',
      vaultId: 'custom-dd-2',
      setName: '2026 Topps Neon Marvel',
      cardNum: '#19',
      character: 'Daredevil',
      parallel: 'Green Foil',
      serial: 'Unnumbered',
      exportFilename: 'TNM26_19_Daredevil.webp',
      sourceFilename: 'img2.jpg'
    },
    {
      action: 'add-custom',
      vaultId: 'custom-dd-3',
      setName: '2026 Topps Neon Marvel',
      cardNum: '#19',
      character: 'Daredevil',
      parallel: 'Green Foil',
      serial: 'Unnumbered',
      exportFilename: 'tnm26_19_daredevil.webp',
      sourceFilename: 'img3.jpg'
    }
  ];

  const xml = buildImportXmlManifest(records, { generatedAt: '2026-12-25T10:00:00Z' });
  const exportNames = [...xml.matchAll(/<ExportFilename>([^<]*)<\/ExportFilename>/g)].map((m) => m[1]);
  assert.equal(exportNames.length, 3);
  assert.equal(exportNames[0], 'TNM26_19_Daredevil.webp');
  assert.equal(exportNames[1], 'TNM26_19_Daredevil_green-foil.webp');
  assert.equal(exportNames[2], 'TNM26_19_Daredevil_2.webp');
  assert.equal(new Set(exportNames.map((n) => n.toLowerCase())).size, 3);
});

test('commitImportBatch invokes onChunkCommitted per chunk and attaches partialResult when chunk 2 fails', async () => {
  const chunkCommittedCalls = [];
  const server = createFakeGitHubTreeServer({
    onBlobUpload: (body) => {
      // Fail all Chunk 2 image blob uploads (records 40..44) with HTTP 500 across all retries.
      if (/^(FULL|THUMB)_B64_4[0-4]$/.test(String(body?.content || ''))) {
        return new Response('server error on chunk 2', { status: 500 });
      }
      return null;
    }
  });

  const records = Array.from({ length: 45 }, (_, i) => makeApprovedRecord(i));
  let thrown = null;
  try {
    await commitImportBatch({
      ghConfig: { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: 'ghp_test' },
      approvedRecords: records,
      fetchImpl: server.fetchImpl,
      chunkSize: 40,
      blobConcurrency: 4,
      retryBaseMs: 0,
      onChunkCommitted: async (evt) => {
        chunkCommittedCalls.push(evt);
      }
    });
  } catch (err) {
    thrown = err;
  }

  assert.ok(thrown, 'Expected commitImportBatch to throw when chunk 2 fails');
  assert.equal(chunkCommittedCalls.length, 1);
  assert.equal(chunkCommittedCalls[0].chunkIndex, 0);
  assert.equal(chunkCommittedCalls[0].totalChunks, 2);
  assert.equal(chunkCommittedCalls[0].chunkRecords.length, 40);
  assert.equal(chunkCommittedCalls[0].commit.sha, 'commit-sha-1');
  assert.equal(chunkCommittedCalls[0].uploadedImagePaths.length, 80);
  assert.equal(chunkCommittedCalls[0].updatedCustomStore.cards.length, 40);

  assert.ok(thrown.partialResult, 'Expected thrown error to include partialResult');
  assert.equal(thrown.partialResult.commits.length, 1);
  assert.equal(thrown.partialResult.commits[0].sha, 'commit-sha-1');
  assert.equal(thrown.partialResult.uploadedImagePaths.length, 80);
  assert.equal(thrown.partialResult.updatedCustomStore.cards.length, 40);
});
