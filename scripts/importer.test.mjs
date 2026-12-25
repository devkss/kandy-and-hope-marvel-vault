import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createWorkerHandler } from '../src/worker.js';
import { buildCloudflareOutput } from './build-cf-output.mjs';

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
