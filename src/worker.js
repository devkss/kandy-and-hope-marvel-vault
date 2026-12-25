// ============================================================================
// Kandy & Hope's Marvel Card Vault — Cloudflare Worker Gemini Proxy (V1.24)
// Routes:
//   POST /api/identify-card  — Authenticated GitHub-PAT proxy to Gemini Vision
//   *                        — Static asset passthrough via env.ASSETS
// Secrets (never logged, never committed, never echoed):
//   env.GEMINI_API_KEY
// ============================================================================

const DEFAULT_ALLOWED_REPO = 'devkss/kandy-and-hope-marvel-vault';
const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const TOKEN_CACHE_TTL_MS = 10 * 60 * 1000;
const TOKEN_CACHE_MAX_ENTRIES = 50;
const GITHUB_TIMEOUT_MS = 10_000;
const GEMINI_TIMEOUT_MS = 45_000;
const GEMINI_RETRY_DELAY_MS = 500;

const ALLOWED_MIME_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const ALLOWED_FORCE_SETS = new Set([
  'auto',
  '2026 Topps Chrome Marvel',
  '2026 Topps Neon Marvel',
  '2026 Topps Chrome Marvel Sapphire'
]);
const ALLOWED_SET_NAMES = new Set([
  '2026 Topps Chrome Marvel',
  '2026 Topps Neon Marvel',
  '2026 Topps Chrome Marvel Sapphire',
  'Unknown'
]);
const ALLOWED_ORIENTATIONS = new Set(['portrait', 'landscape']);
const ALLOWED_ROTATIONS = new Set([0, 90, 180, 270]);
const ALLOWED_CASE_TYPES = new Set([
  'raw',
  'penny-sleeve',
  'toploader',
  'magnetic-case',
  'graded-slab',
  'already-cropped'
]);

const BASE_JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

const VISUAL_FIELD_GUIDE = `You are an expert 2026 Topps Marvel trading card visual identifier and bounding-box localizer.
Inspect ONLY the front-of-card photo provided and return strict JSON matching the response schema.

=== 2026 TOPPS MARVEL VISUAL RECOGNITION FIELD GUIDE ===

1. Set Identification Landmarks:
- "2026 Topps Chrome Marvel" (TCM26): "Topps Chrome" wordmark logo (typically top-right), red "MARVEL" box top-left, glossy chromium stock.
- "2026 Topps Neon Marvel" (TNM26): Plain "Topps" logo (NO "Chrome" wordmark), glowing neon geometric/laser framing or vibrant pop-art/manga/gaming styling.
- "2026 Topps Chrome Marvel Sapphire" (TCS26): "Topps Chrome" logo + signature cracked-ice blue sapphire crystalline background across the full card (or green/purple/gold/orange/black/red/padparadscha sapphire crystal tint).

2. TCM26 (Chrome) Subset & Variation Cues (Display IDs):
- Base & Base Parallels (displayId 3, or 1 for Moon Girl #138 / 2 for Devil Dinosaur #110):
  L-shaped colored border along left & bottom; character name printed vertically along the right edge; serial stamp at bottom-right.
  Foil texture cues:
  * Smooth metallic = Base / Refractor / Color Refractor
  * Jagged electric bolts = Storm's Lightning
  * Square checkered prism grid = X-Fractor
  * Concentric radiating waves = RayWave
  * Horizontal undulating ribbons = Wave
  * Glittery dots = Shimmer
  * Diagonal green beams = Hulk Green Lazer
  * Spiderweb lattice = Spider-Web (/399 silver/black, /62 red & blue)
  * Repeating MARVEL boxes = Marvel Logofractor (/61)
  * Fiery flames = Human Torch (/39)
  * Die-cut claw slash edges = Clawed Chrome (/20, /10, /5)
- Fanfare (displayId 101, #FF-01–#FF-50): "FANFARE" badge directly beneath "Topps Chrome" top-right; horizontal nameplate centered at bottom; serial top-left under "MARVEL"; speckle (/99, /75, /50) or wave (/25, /10, /5) border.
- The Beyond (displayId 109, #TB-01–#TB-20): Cosmic/multiverse treatment with "THE BEYOND" insert branding.
- Varied Visage AoA (displayId 108, #VV-01–#VV-11) & Autos (displayId 127, #VVA-01–#VVA-11): Prominent geometric "V" emblem at bottom-left beside horizontal character nameplate (plus autograph box if signed -> displayId 127).
- Authentic Marvel Comic Book Artist Autographs (displayId 125, #AA-..): White signature window stamped "TOPPS CERTIFIED AUTOGRAPH ISSUE", circular artist portrait + artist name printed at bottom (e.g., Whilce Portacio, Ryan Brown), serial top-left under "MARVEL". Return BOTH artist and depicted Marvel character.
- Other Chrome Inserts (displayId 102–129):
  Marvel Icons (MI), Meanwhile (MW), One World Under Doom (OW), Future Stars (FS), 60 Years of Black Panther (BP), 65 Fantastic Years (FY), Topps Originals (TO), Classic Comic Book Covers (CC — vintage comic cover art + masthead), Cordially Invited (CI / CIA), Marvel Reflections (MR), Golden Anniversaries (GA), Astonishing (AS), Marvel Facsimile Autographs (MF/MFD/MFT/MFQ — printed foil character signatures), Topps Patrimony (TP), The One and Only (TO/AC), X-Force 35th (XF), Comic Excerpts Spider-Man (CE), Artist Originals (AO), Sketch Cards (SK).

3. TNM26 (Neon) Subset & Variation Cues (Display IDs):
- Base & Foil Parallels (displayId 5, or 6 for Moon Girl #177 / Devil Dinosaur Hope bonus):
  Horizontal glowing neon-bar nameplate across the bottom, angular neon laser lines behind character, serial stamp at bottom-left above the nameplate.
  Foil cues:
  * Matte paper = Base
  * Smooth holographic = Rainbow / Color Foil
  * Dense metallic glitter = Sparkle Foil
  * Diamond-facet shimmer = Diamante Foil
  * Thick chromium etched metallic lines = Chrome Neon Etch (unnumbered) or Neon [Color] Refractor (/99–/5)
  * Fireworks bursts = Jubilee Fireworks (/89)
  * Cosmic stars = Guardians Galaxy (/69)
  * Rainbow streaks = Rainbow Bridge (/62)
  * Red/gold armor glint = Iron Man Red & Gold (/39)
- Glow Up (displayId 201, #GU-1–#GU-20): Magazine-cover layout with large "GLOW UP" title across the top, large serif character name at bottom, and "THE HELLFIRE GALA • FALL ISSUE".
- Manga Madness (displayId 204, #MM-1–#MM-10) & Autos (displayId 212, #MMA-1–#MMA-10): Bold comic "MANGA MADNESS" logo at bottom above character name (manga art by Rose Besch or Leirix; signed -> displayId 212).
- 1-UP (displayId 206, #1UP-1–#1UP-10): HORIZONTAL / LANDSCAPE orientation, central "1-UP" badge, arcade fighter character-select grid at bottom, two characters (e.g., "Thor & Nova").
- Other Neon Inserts (displayId 202–218):
  Friendly Neighborhood Spider-Man (FNS — animated style), Pet Avengers Assemble (PAA — animal heroes), Marvel Snap (MS / oversized SXL — game card frame), Marvel Murals (MU — street art portraits), Neon Heroines (NH), Neon Villains (NV), Neon Tarots (NT — tarot framing), Marquee Motion (MM — lenticular motion card, distinct from Manga Madness 204), Marvel Rivals Image Variations (displayId 216 — 3D/stylized Marvel Rivals game art using base #1–#200), Base Super Box Design Variations (displayId 217 — alternate Super Box frame #1–#100), Voice Actor Autos (displayId 213), Giant-Sized Booklets (displayId 214), Sketch Cards (displayId 218).

4. Localization, Orientation & Case Rules:
- orientation: "landscape" when the card artwork is naturally wider than tall (e.g. 1-UP, booklets); otherwise "portrait".
- rotationDegrees: clockwise rotation needed to stand the card upright (0, 90, 180, or 270).
- caseType:
  * "already-cropped": card edges sit within ~3% of all four image borders.
  * "penny-sleeve": thin clear plastic sleeve with specular glare lip.
  * "toploader": thick rigid clear/frosted plastic top loader walls around card.
  * "magnetic-case": thick One-Touch magnetic holder with corner notches/hinge/circular magnet clasp.
  * "graded-slab": full plastic grading slab with top label (e.g., ACE GRADING).
  * "raw": bare card on surface/mat.
- cardBox: [ymin, xmin, ymax, xmax] normalized 0–1000 tightly framing the ACTUAL INNER PRINTED CARD (exclude background mat, penny-sleeve lip, top loader walls, and magnetic holder borders).
- cardQuad: 4 corners [[y,x], [y,x], [y,x], [y,x]] clockwise [top-left, top-right, bottom-right, bottom-left] in 0–1000 normalized coordinates matching the inner printed card corners (or null if uncertain).
- serialBox: [ymin, xmin, ymax, xmax] normalized 0–1000 tightly enclosing the stamped serial number (e.g., "08/10", "72/75", "071/250"), or null if unnumbered.
- Never invent a serial number when no stamp is visible; set serialText and printRun to null.
- sourceFilename and folderHint are advisory only and must never override clear visual logos on the card.`;

const IDENTIFY_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    setName: {
      type: 'STRING',
      enum: [
        '2026 Topps Chrome Marvel',
        '2026 Topps Neon Marvel',
        '2026 Topps Chrome Marvel Sapphire',
        'Unknown'
      ]
    },
    displayId: { type: 'INTEGER', nullable: true },
    subsetName: { type: 'STRING', nullable: true },
    character: { type: 'STRING', nullable: true },
    artist: { type: 'STRING', nullable: true },
    parallelGuess: { type: 'STRING', nullable: true },
    serialText: { type: 'STRING', nullable: true },
    printRun: { type: 'INTEGER', nullable: true },
    orientation: { type: 'STRING', enum: ['portrait', 'landscape'] },
    rotationDegrees: {
      type: 'INTEGER',
      description: 'Clockwise degrees needed to stand card upright: 0, 90, 180, or 270'
    },
    caseType: {
      type: 'STRING',
      enum: ['raw', 'penny-sleeve', 'toploader', 'magnetic-case', 'graded-slab', 'already-cropped']
    },
    cardBox: {
      type: 'ARRAY',
      items: { type: 'INTEGER' },
      nullable: true,
      description: '[ymin, xmin, ymax, xmax] normalized 0-1000 tightly framing the inner printed card'
    },
    cardQuad: {
      type: 'ARRAY',
      items: { type: 'ARRAY', items: { type: 'INTEGER' } },
      nullable: true,
      description: '4 corners [[y,x],[y,x],[y,x],[y,x]] clockwise [tl,tr,br,bl] in 0-1000 coords'
    },
    serialBox: {
      type: 'ARRAY',
      items: { type: 'INTEGER' },
      nullable: true,
      description: '[ymin, xmin, ymax, xmax] normalized 0-1000 tightly enclosing stamped serial number'
    },
    confidence: {
      type: 'OBJECT',
      properties: {
        set: { type: 'NUMBER' },
        subset: { type: 'NUMBER' },
        character: { type: 'NUMBER' },
        parallel: { type: 'NUMBER' },
        serial: { type: 'NUMBER' }
      },
      required: ['set', 'subset', 'character', 'parallel', 'serial']
    },
    notes: { type: 'STRING', nullable: true }
  },
  required: [
    'setName',
    'displayId',
    'subsetName',
    'character',
    'artist',
    'parallelGuess',
    'serialText',
    'printRun',
    'orientation',
    'rotationDegrees',
    'caseType',
    'cardBox',
    'cardQuad',
    'serialBox',
    'confidence',
    'notes'
  ]
};

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...BASE_JSON_HEADERS, ...extraHeaders }
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeRetryAfterHeader(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const sec = Number(trimmed);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  return String(Math.max(1, Math.min(60, Math.ceil(sec))));
}

function extractBearerToken(headerValue) {
  if (typeof headerValue !== 'string') return '';
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match ? match[1] : '';
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeHint(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
}

async function readBoundedBodyText(request, maxBytes) {
  const contentLengthRaw = request.headers.get('Content-Length');
  if (contentLengthRaw !== null) {
    const declaredLength = Number(contentLengthRaw);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { tooLarge: true, text: '' };
    }
  }

  if (!request.body) {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return { tooLarge: true, text: '' };
    }
    return { tooLarge: false, text: new TextDecoder().decode(buf) };
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, text: '' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder().decode(combined) };
}

function normalizeBox(raw) {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const nums = raw.map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums.map((n) => Math.max(0, Math.min(1000, Math.round(n))));
}

function normalizeQuad(raw) {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const quad = [];
  for (const pt of raw) {
    if (!Array.isArray(pt) || pt.length !== 2) return null;
    const y = Number(pt[0]);
    const x = Number(pt[1]);
    if (!Number.isFinite(y) || !Number.isFinite(x)) return null;
    quad.push([Math.max(0, Math.min(1000, Math.round(y))), Math.max(0, Math.min(1000, Math.round(x)))]);
  }
  return quad;
}

function clampConfidence(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(1, num));
}

function normalizeIdentifyPayload(parsed) {
  const setName = ALLOWED_SET_NAMES.has(parsed?.setName) ? parsed.setName : 'Unknown';
  const displayId = Number.isInteger(parsed?.displayId) ? parsed.displayId : null;
  const printRun = Number.isInteger(parsed?.printRun) && parsed.printRun > 0 ? parsed.printRun : null;
  const orientation = ALLOWED_ORIENTATIONS.has(parsed?.orientation) ? parsed.orientation : 'portrait';
  const rotationNum = Number(parsed?.rotationDegrees);
  const rotationDegrees = ALLOWED_ROTATIONS.has(rotationNum) ? rotationNum : 0;
  const caseType = ALLOWED_CASE_TYPES.has(parsed?.caseType) ? parsed.caseType : 'raw';
  const conf = parsed?.confidence && typeof parsed.confidence === 'object' ? parsed.confidence : {};

  return {
    setName,
    displayId,
    subsetName: typeof parsed?.subsetName === 'string' ? parsed.subsetName : null,
    character: typeof parsed?.character === 'string' ? parsed.character : null,
    artist: typeof parsed?.artist === 'string' ? parsed.artist : null,
    parallelGuess: typeof parsed?.parallelGuess === 'string' ? parsed.parallelGuess : null,
    serialText: typeof parsed?.serialText === 'string' ? parsed.serialText : null,
    printRun,
    orientation,
    rotationDegrees,
    caseType,
    cardBox: normalizeBox(parsed?.cardBox),
    cardQuad: normalizeQuad(parsed?.cardQuad),
    serialBox: normalizeBox(parsed?.serialBox),
    confidence: {
      set: clampConfidence(conf.set),
      subset: clampConfidence(conf.subset),
      character: clampConfidence(conf.character),
      parallel: clampConfidence(conf.parallel),
      serial: clampConfidence(conf.serial)
    },
    notes: typeof parsed?.notes === 'string' ? parsed.notes : null
  };
}

function buildUserPrompt({ sourceFilename, folderHint, forceSet }) {
  const lines = [
    'Identify this 2026 Topps Marvel trading card and locate the tight inner printed card bounds (and serial number box if stamped).'
  ];
  if (forceSet && forceSet !== 'auto') {
    lines.push(`Owner set lock hint: ${forceSet}`);
  }
  if (folderHint) {
    lines.push(`Advisory folder basename hint: ${folderHint}`);
  }
  if (sourceFilename) {
    lines.push(`Advisory source filename hint: ${sourceFilename}`);
  }
  lines.push('Return ONLY JSON matching the schema.');
  return lines.join('\n');
}

export function createWorkerHandler({ fetchImpl = globalThis.fetch, nowFn = Date.now } = {}) {
  const tokenCache = new Map();

  function getCachedAuth(cacheKey) {
    const entry = tokenCache.get(cacheKey);
    if (!entry) return false;
    if ((nowFn() - entry.checkedAt) >= TOKEN_CACHE_TTL_MS) {
      tokenCache.delete(cacheKey);
      return false;
    }
    return true;
  }

  function setCachedAuth(cacheKey) {
    if (tokenCache.has(cacheKey)) {
      tokenCache.delete(cacheKey);
    } else if (tokenCache.size >= TOKEN_CACHE_MAX_ENTRIES) {
      const oldestKey = tokenCache.keys().next().value;
      if (oldestKey !== undefined) {
        tokenCache.delete(oldestKey);
      }
    }
    tokenCache.set(cacheKey, { checkedAt: nowFn() });
  }

  async function verifyGitHubPushAccess(token, allowedRepo) {
    const tokenHash = await sha256Hex(token);
    const cacheKey = `${allowedRepo}:${tokenHash}`;
    if (getCachedAuth(cacheKey)) {
      return { ok: true };
    }

    const repoPath = allowedRepo
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');

    let ghRes;
    try {
      ghRes = await fetchImpl(`https://api.github.com/repos/${repoPath}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'marvel-vault-worker/1.24',
          'X-GitHub-Api-Version': '2022-11-28'
        },
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS)
      });
    } catch (_) {
      console.warn(JSON.stringify({ event: 'github_auth_error', stage: 'fetch' }));
      return { ok: false, status: 502, error: 'GitHub authorization check failed.' };
    }

    if (ghRes.status === 401) {
      await ghRes.body?.cancel().catch(() => {});
      return { ok: false, status: 401, error: 'Invalid or expired GitHub token.' };
    }
    if (ghRes.status === 403 || ghRes.status === 404) {
      await ghRes.body?.cancel().catch(() => {});
      return { ok: false, status: 403, error: 'GitHub token does not have push permission for this repository.' };
    }
    if (!ghRes.ok) {
      await ghRes.body?.cancel().catch(() => {});
      console.warn(JSON.stringify({ event: 'github_auth_error', status: ghRes.status }));
      return { ok: false, status: 502, error: 'GitHub authorization check failed.' };
    }

    let repoData;
    try {
      repoData = await ghRes.json();
    } catch (_) {
      return { ok: false, status: 502, error: 'GitHub authorization check failed.' };
    }

    if (repoData?.permissions?.push !== true) {
      return { ok: false, status: 403, error: 'GitHub token does not have push permission for this repository.' };
    }

    setCachedAuth(cacheKey);
    return { ok: true };
  }

  async function callGeminiIdentify({ apiKey, model, imageBase64, mimeType, sourceFilename, folderHint, forceSet }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const body = JSON.stringify({
      systemInstruction: {
        parts: [{ text: VISUAL_FIELD_GUIDE }]
      },
      contents: [
        {
          role: 'user',
          parts: [
            { text: buildUserPrompt({ sourceFilename, folderHint, forceSet }) },
            { inlineData: { mimeType, data: imageBase64 } }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: IDENTIFY_RESPONSE_SCHEMA
      }
    });

    for (let attempt = 1; attempt <= 2; attempt++) {
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body,
          signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS)
        });
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        console.warn(JSON.stringify({ event: 'identify_card_error', stage: 'gemini_fetch', attempt, isTimeout }));
        return { ok: false, status: isTimeout ? 504 : 502, error: isTimeout ? 'Gemini request timed out.' : 'Gemini identification failed.' };
      }

      if ((res.status === 429 || res.status === 503) && attempt === 1) {
        await res.body?.cancel().catch(() => {});
        console.warn(JSON.stringify({ event: 'identify_card_retry', status: res.status, attempt }));
        await sleep(GEMINI_RETRY_DELAY_MS);
        continue;
      }

      if (!res.ok) {
        const retryAfter = (res.status === 429 || res.status === 503)
          ? sanitizeRetryAfterHeader(res.headers?.get?.('Retry-After'))
          : null;
        await res.body?.cancel().catch(() => {});
        console.warn(JSON.stringify({ event: 'identify_card_error', stage: 'gemini_http', status: res.status, attempt }));
        if (res.status === 429 || res.status === 503) {
          return {
            ok: false,
            status: res.status,
            error: res.status === 429
              ? 'Gemini rate limit exceeded.'
              : 'Gemini service temporarily unavailable.',
            retryAfter
          };
        }
        return { ok: false, status: 502, error: 'Gemini identification failed.' };
      }

      let payload;
      try {
        payload = await res.json();
      } catch (_) {
        console.warn(JSON.stringify({ event: 'identify_card_error', stage: 'gemini_json' }));
        return { ok: false, status: 502, error: 'Gemini returned an invalid response.' };
      }

      const rawText = payload?.candidates?.[0]?.content?.parts
        ?.filter((part) => part && part.thought !== true && typeof part.text === 'string')
        .map((part) => part.text)
        .join('') || '';
      const jsonText = rawText
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();

      let parsed;
      try {
        parsed = JSON.parse(jsonText);
      } catch (_) {
        console.warn(JSON.stringify({ event: 'identify_card_error', stage: 'gemini_parse' }));
        return { ok: false, status: 502, error: 'Gemini returned malformed JSON.' };
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, status: 502, error: 'Gemini returned malformed JSON.' };
      }

      return { ok: true, data: normalizeIdentifyPayload(parsed) };
    }

    return { ok: false, status: 502, error: 'Gemini identification failed.' };
  }

  return {
    async fetch(request, env, ctx) {
      void ctx;
      const url = new URL(request.url);

      if (url.pathname !== '/api/identify-card') {
        return env?.ASSETS ? env.ASSETS.fetch(request) : new Response('Not Found', { status: 404 });
      }

      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method Not Allowed' }, 405, { Allow: 'POST' });
      }

      const token = extractBearerToken(request.headers.get('Authorization'));
      if (!token) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }

      const allowedRepo = env?.ALLOWED_REPO || DEFAULT_ALLOWED_REPO;
      const authResult = await verifyGitHubPushAccess(token, allowedRepo);
      if (!authResult.ok) {
        return jsonResponse({ error: authResult.error }, authResult.status);
      }

      const { tooLarge, text } = await readBoundedBodyText(request, MAX_BODY_BYTES);
      if (tooLarge) {
        return jsonResponse({ error: 'Request payload exceeds 2 MB limit.' }, 413);
      }

      let body;
      try {
        body = JSON.parse(text);
      } catch (_) {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }

      const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      if (!imageBase64) {
        return jsonResponse({ error: 'Missing required field: imageBase64.' }, 400);
      }

      const mimeType = body.mimeType === undefined ? 'image/webp' : body.mimeType;
      if (typeof mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(mimeType)) {
        return jsonResponse({ error: 'Unsupported mimeType.' }, 400);
      }

      const forceSet = (body.forceSet === undefined || body.forceSet === null || body.forceSet === '')
        ? 'auto'
        : String(body.forceSet).trim();
      if (!ALLOWED_FORCE_SETS.has(forceSet)) {
        return jsonResponse({ error: 'Unsupported forceSet value.' }, 400);
      }

      const apiKey = typeof env?.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
      if (!apiKey) {
        return jsonResponse({ error: 'Gemini API key is not configured.' }, 503);
      }

      const startedAt = nowFn();
      const result = await callGeminiIdentify({
        apiKey,
        model: env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
        imageBase64,
        mimeType,
        sourceFilename: sanitizeHint(body.sourceFilename),
        folderHint: sanitizeHint(body.folderHint),
        forceSet
      });

      if (!result.ok) {
        const extraHeaders = result.retryAfter ? { 'Retry-After': result.retryAfter } : {};
        return jsonResponse({ error: result.error }, result.status, extraHeaders);
      }

      console.info(JSON.stringify({
        event: 'identify_card_ok',
        setName: result.data.setName,
        displayId: result.data.displayId,
        caseType: result.data.caseType,
        durationMs: Math.max(0, nowFn() - startedAt)
      }));

      return jsonResponse(result.data, 200);
    }
  };
}

export default createWorkerHandler();
