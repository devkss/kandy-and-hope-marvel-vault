// Deterministic Checklist & Routing Matcher (V1.24)
// Pure ES module — zero window.* globals and zero GBP/valuation fields.

const SET_CHROME = '2026 Topps Chrome Marvel';
const SET_NEON = '2026 Topps Neon Marvel';
const SET_SAPPHIRE = '2026 Topps Chrome Marvel Sapphire';
const VALID_SETS = new Set([SET_CHROME, SET_NEON, SET_SAPPHIRE]);

const KANDY_NUMBERED_BASE_DISPLAYS = new Set([3, 5, 7]);
const ARTIST_FIRST_DISPLAYS = new Set([125, 212, 213]);
const LANDSCAPE_DISPLAYS = new Set([206, 214]);
const CASE_HIT_TITLES = new Set([
  '1-UP',
  'Neon Heroines',
  'Neon Villains',
  'Neon Tarots',
  'Marvel Murals',
  'Topps Originals',
  'Varied Visage AoA',
  'Astonishing',
  'Marvel Reflections'
]);

const KNOWN_PRINT_RUNS = new Set([
  1, 5, 10, 20, 25, 30, 39, 41, 50, 61, 62, 69, 75, 80, 89, 99, 150, 199, 250, 275, 399
]);

const DISTINCT_QUALIFIER_TOKENS = new Set([
  'man', 'woman', 'girl', 'boy', 'ham', 'punk', 'noir', '2099',
  'dark', 'ultimate', 'she', 'anti', 'kid', 'lady', 'iron',
  'spider', 'black', 'white', 'red', 'green', 'silver', 'golden', 'cat', 'widow'
]);

const NEON_CHROME_ETCH_RE = /^Neon (Green|Purple|Gold|Orange|Black|Red) Refractor$|^Chrome Neon Etch$/i;

const SUBSET_HINT_PATTERNS = [
  [/friendly\s+neighborhood.*voice|voice\s+actor\s+auto/i, 'Friendly Neighborhood Spider-Man Voice Actor Autos'],
  [/friendly\s+neighborhood/i, 'Friendly Neighborhood Spider-Man'],
  [/comic\s+book\s+artist\s+auto|artist\s+auto/i, 'Authentic Marvel Comic Book Artist Autographs'],
  [/classic\s+comic(\s+book)?\s+covers?/i, 'Classic Comic Book Covers'],
  [/manga\s+madness\s+auto/i, 'Manga Madness Autograph Variation'],
  [/manga\s+madness/i, 'Manga Madness'],
  [/varied\s+visage\s+auto/i, 'Varied Visage Autographs'],
  [/varied\s+visage/i, 'Varied Visage AoA'],
  [/giant[\s-]*sized\s+booklet/i, 'Giant-Sized Booklet Autographs'],
  [/one\s+world\s+under\s+doom/i, 'One World Under Doom'],
  [/60\s+years.*black\s+panther/i, '60 Years of Black Panther'],
  [/65\s+fantastic\s+years/i, '65 Fantastic Years'],
  [/the\s+one\s+and\s+only/i, 'The One and Only'],
  [/topps\s+originals?/i, 'Topps Originals'],
  [/topps\s+patrimony/i, 'Topps Patrimony'],
  [/marvel\s+reflections?/i, 'Marvel Reflections'],
  [/marvel\s+icons?/i, 'Marvel Icons'],
  [/marvel\s+murals?/i, 'Marvel Murals'],
  [/marvel\s+snap\s+xl/i, 'Marvel Snap XL'],
  [/marvel\s+snap/i, 'Marvel Snap'],
  [/marvel\s+rivals/i, 'Marvel Rivals Image Variations'],
  [/golden\s+anniversar/i, 'Golden Anniversaries'],
  [/cordially\s+invited\s+auto/i, 'Cordially Invited Autographs'],
  [/cordially\s+invited/i, 'Cordially Invited'],
  [/pet\s+avengers/i, 'Pet Avengers Assemble'],
  [/marquee\s+motion/i, 'Marquee Motion'],
  [/neon\s+heroines?/i, 'Neon Heroines'],
  [/neon\s+villains?/i, 'Neon Villains'],
  [/neon\s+tarots?/i, 'Neon Tarots'],
  [/future\s+stars?/i, 'Future Stars'],
  [/chrome\s+neon\s+etch/i, 'Base Chrome Neon Etch'],
  [/infinite\s+sapphire/i, 'Infinite Sapphire'],
  [/hidden\s+gems?/i, 'Hidden Gems (Emerald)'],
  [/the\s+beyond/i, 'The Beyond'],
  [/meanwhile/i, 'Meanwhile'],
  [/astonishing/i, 'Astonishing'],
  [/fanfare/i, 'Fanfare'],
  [/glow\s+up/i, 'Glow Up'],
  [/\bx[\s-]*force\b/i, 'X-Force 35th Anniversary'],
  [/\b1[\s-]*up\b/i, '1-UP']
];

const RESERVED_FILENAME_PREFIXES = new Set(['TCM26', 'TNM26', 'TCS26', 'IMG', 'PXL', 'DSC', 'DCIM']);
const CONFIDENCE_THRESHOLD = 0.85;
const CONFIDENCE_KEYS = ['set', 'subset', 'character', 'parallel', 'serial'];

export function normalizeNameKey(str) {
  let s = String(str || '').toLowerCase().trim();
  if (!s) return '';
  s = s.replace(/[’‘`]/g, "'").replace(/[–—]/g, '-');
  s = s.replace(/\./g, '');
  s = s.replace(/\//g, '');
  s = s.replace(/&/g, ' and ');
  s = s.replace(/'/g, '');
  s = s.replace(/[^a-z0-9]+/g, ' ').trim();
  s = s
    .replace(/\bdoc\s+octopus\b/g, 'doctor octopus')
    .replace(/\bdoc\s+ock\b/g, 'doctor octopus')
    .replace(/\bdr\s+(doom|strange|octopus|voodoo)\b/g, 'doctor $1')
    .replace(/\bmr\s+(fantastic|sinister|negative)\b/g, 'mister $1')
    .replace(/\bsp\s+dr\b/g, 'spdr')
    .replace(/\bu\s+s\s+agent\b/g, 'us agent')
    .replace(/\bdevil\s+dino\b/g, 'devil dinosaur');
  return s.replace(/\s+/g, ' ').trim();
}

function formatSerial(numerator, printRun) {
  const width = String(printRun).length;
  return `${String(numerator).padStart(width, '0')}/${printRun}`;
}

export function parseSerialText(serialText) {
  const cleaned = String(serialText ?? '').trim();
  if (!cleaned || /^(unnumbered|none|n\/?a|-)$/i.test(cleaned)) {
    return { serial: 'Unnumbered', numerator: null, printRun: null };
  }
  const m = cleaned.match(/^#?\s*(\d*)\s*(?:\/|\bof\b)\s*(\d+)\s*$/i);
  if (m) {
    const printRun = parseInt(m[2], 10);
    if (!Number.isFinite(printRun) || printRun < 1) {
      return { serial: cleaned, numerator: null, printRun: null };
    }
    if (m[1]) {
      const numerator = parseInt(m[1], 10);
      if (!Number.isFinite(numerator)) {
        return { serial: `/${printRun}`, numerator: null, printRun };
      }
      return {
        serial: formatSerial(numerator, printRun),
        numerator,
        printRun
      };
    }
    return { serial: `/${printRun}`, numerator: null, printRun };
  }
  return { serial: cleaned, numerator: null, printRun: null };
}

export function extractFilenameHints(filename) {
  const raw = String(filename || '').trim();
  if (!raw) {
    return { serial: null, printRun: null, cardNumHint: null, subsetHint: null };
  }
  const baseName = raw.replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '');

  // 1. Apparent serial number (avoid matching camera timestamps like 2020_0129_221009_105)
  let serial = null;
  let printRun = null;
  const serialRe = /(?:^|[\s_\-.(\[])(\d{1,3})\s*(_|\/|-|\bof\b)\s*(\d{1,3})(?=$|[\s_\-.)\]])/gi;
  let match;
  while ((match = serialRe.exec(baseName)) !== null) {
    const num = parseInt(match[1], 10);
    const sep = match[2].toLowerCase();
    const denom = parseInt(match[3], 10);
    if (denom < 1 || denom > 999 || num < 1 || num > denom) continue;
    // Dash-separated pairs are ambiguous with dates/ratios unless denom is a known Topps print run.
    if (sep === '-' && !KNOWN_PRINT_RUNS.has(denom)) continue;
    // Skip dash-separated pairs adjacent to a 4-digit year (e.g. 2026-01-05, 05-10-2026).
    const before = baseName.slice(0, match.index);
    const after = baseName.slice(match.index + match[0].length);
    const isDateAdjacent =
      (match[0].startsWith('-') && /(?:^|[\s_\-.(\[])\d{4}$/.test(before)) ||
      /^-\d{4}(?=$|[\s_\-.)\]])/.test(after);
    if (isDateAdjacent) continue;
    serial = formatSerial(num, denom);
    printRun = denom;
    break;
  }

  // 2. Apparent insert/auto card number hint (e.g. #VV-01, FF-49, AA-WP, 1UP-9, MM-1)
  let cardNumHint = null;
  const cardNumRe = /(?:^|[\s_\-.(\[])#?((?:1UP|[A-Z]{1,4})-(?:\d{1,3}|[A-Z]{1,3}))(?=$|[\s_\-.)\]])/gi;
  while ((match = cardNumRe.exec(baseName)) !== null) {
    const token = match[1].toUpperCase();
    const prefix = token.split('-')[0];
    if (RESERVED_FILENAME_PREFIXES.has(prefix)) continue;
    cardNumHint = `#${token}`;
    break;
  }

  // 3. Subset hint (longest pattern match first)
  let subsetHint = null;
  const spaced = baseName.replace(/[_]+/g, ' ');
  for (const [re, name] of SUBSET_HINT_PATTERNS) {
    if (re.test(spaced)) {
      subsetHint = name;
      break;
    }
  }

  return { serial, printRun, cardNumHint, subsetHint };
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function isSafeFuzzyMatch(queryKey, targetKey) {
  const minLen = Math.min(queryKey.length, targetKey.length);
  if (minLen < 6) return false;
  const maxDist = minLen >= 10 ? 2 : 1;
  const dist = levenshtein(queryKey, targetKey);
  if (dist === 0 || dist > maxDist) return false;
  if (dist === 2 && queryKey.slice(0, 2) !== targetKey.slice(0, 2)) return false;

  const qTokens = queryKey.split(' ');
  const tTokens = targetKey.split(' ');
  if (qTokens.length !== tTokens.length) return false;
  if (qTokens.length > 1) {
    for (let i = 0; i < qTokens.length; i++) {
      if (qTokens[i] !== tTokens[i]) {
        if (DISTINCT_QUALIFIER_TOKENS.has(qTokens[i]) || DISTINCT_QUALIFIER_TOKENS.has(tTokens[i])) {
          return false;
        }
      }
    }
  }
  return true;
}

function sortedAndKey(normKey) {
  if (!normKey.includes(' and ')) return normKey;
  return normKey
    .split(' and ')
    .map(p => p.trim())
    .filter(Boolean)
    .sort()
    .join(' and ');
}

function lookupEntriesByName(rawQuery, entries, getName) {
  const raw = String(rawQuery || '').trim();
  if (!raw || !entries.length) return { matches: [], matchType: 'none' };

  const queryKey = normalizeNameKey(raw);
  if (!queryKey) return { matches: [], matchType: 'none' };

  // 1. Exact normalized match
  const exact = entries.filter(e => normalizeNameKey(getName(e)) === queryKey);
  if (exact.length > 0) return { matches: exact, matchType: 'exact' };

  // 2. Strip trailing parenthetical qualifiers e.g. "Black Cat (Felicia Hardy)"
  const stripped = raw.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const strippedKey = normalizeNameKey(stripped);
  if (strippedKey && strippedKey !== queryKey) {
    const parenMatches = entries.filter(e => normalizeNameKey(getName(e)) === strippedKey);
    if (parenMatches.length > 0) return { matches: parenMatches, matchType: 'alias' };
  }

  // 3. Order-insensitive dual/team names e.g. "Nova & Thor" <-> "Thor & Nova"
  const sortedQuery = sortedAndKey(strippedKey || queryKey);
  if (sortedQuery.includes(' and ')) {
    const dualMatches = entries.filter(e => sortedAndKey(normalizeNameKey(getName(e))) === sortedQuery);
    if (dualMatches.length > 0) return { matches: dualMatches, matchType: 'alias' };
  }

  // 4. Conservative fuzzy fallback — only accept uniquely closest candidate
  const targetKey = strippedKey || queryKey;
  let bestDist = Infinity;
  let secondBestDist = Infinity;
  let bestEntries = [];
  const seenKeys = new Map();

  for (const e of entries) {
    const k = normalizeNameKey(getName(e));
    if (!k) continue;
    if (!seenKeys.has(k)) seenKeys.set(k, []);
    seenKeys.get(k).push(e);
  }

  for (const [k, group] of seenKeys.entries()) {
    if (!isSafeFuzzyMatch(targetKey, k)) continue;
    const d = levenshtein(targetKey, k);
    if (d < bestDist) {
      secondBestDist = bestDist;
      bestDist = d;
      bestEntries = group;
    } else if (d < secondBestDist) {
      secondBestDist = d;
    }
  }

  if (bestEntries.length > 0 && bestDist < secondBestDist) {
    return { matches: bestEntries, matchType: 'fuzzy' };
  }

  return { matches: [], matchType: 'none' };
}

function isDisplayValidForSet(disp, setName) {
  if (!disp) return false;
  if (setName === SET_NEON) {
    return disp.id === 5 || disp.id === 6 || Boolean(disp.isNeonInsert);
  }
  if (setName === SET_SAPPHIRE) {
    return disp.id === 7 || disp.id === 6 || Boolean(disp.isSapphireInsert);
  }
  if (setName === SET_CHROME) {
    return disp.id === 1 || disp.id === 2 || disp.id === 3 || Boolean(disp.isChromeInsert);
  }
  return false;
}

function getDefaultBaseDisplayId(setName) {
  if (setName === SET_NEON) return 5;
  if (setName === SET_SAPPHIRE) return 7;
  return 3;
}

function inferSetName(aiResult, displaysById, options) {
  if (options.forceSet && options.forceSet !== 'auto' && VALID_SETS.has(options.forceSet)) {
    return options.forceSet;
  }
  if (aiResult.setName && VALID_SETS.has(aiResult.setName)) {
    return aiResult.setName;
  }
  const disp = displaysById.get(Number(aiResult.displayId));
  if (disp && disp.id !== 6) {
    if (disp.id === 5 || disp.isNeonInsert) return SET_NEON;
    if (disp.id === 7 || disp.isSapphireInsert) return SET_SAPPHIRE;
    if (disp.id === 1 || disp.id === 2 || disp.id === 3 || disp.isChromeInsert) return SET_CHROME;
  }
  const folder = String(options.folderHint || '').toLowerCase();
  if (folder.includes('sapphire')) return SET_SAPPHIRE;
  if (folder.includes('neon')) return SET_NEON;
  if (folder.includes('chrome')) return SET_CHROME;
  return aiResult.setName || 'Unknown';
}

function normalizeParallelKey(str, subsetTitle) {
  let s = String(str || '').toLowerCase().trim();
  if (!s) return '';
  s = s.replace(/[’‘`]/g, "'").replace(/[–—]/g, '-');
  // Only strip leading "<subset> — " / "<prefix> - " prefixes for insert parallels,
  // preserving base parallel prefixes such as "Clawed Chrome — ".
  if (subsetTitle) {
    const subLower = String(subsetTitle).toLowerCase().trim();
    if (s.startsWith(subLower)) {
      const rest = s.slice(subLower.length).replace(/^\s*[-:]+\s*/, '').trim();
      if (rest) s = rest;
    }
    s = s.replace(/^[^-]+\s*-\s+/, '');
  }
  s = s
    .replace(/\bray\s+wave\b/g, 'raywave')
    .replace(/\bxfractor\b/g, 'x fractor')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function scoreParallelCandidate(guessRaw, candidateName, subsetTitle) {
  const fullGuess = String(guessRaw || '').toLowerCase().trim();
  const fullCand = String(candidateName || '').toLowerCase().trim();
  if (!fullGuess || !fullCand) return 0;
  if (fullGuess === fullCand) return 1200;

  const gNorm = normalizeParallelKey(guessRaw, subsetTitle);
  const cNorm = normalizeParallelKey(candidateName, subsetTitle);
  if (!gNorm || !cNorm) return 0;
  if (gNorm === cNorm) return 1000;

  const stripGeneric = s => s.replace(/\b(refractor|foil|card)\b/g, '').replace(/\s+/g, ' ').trim();
  const gCore = stripGeneric(gNorm);
  const cCore = stripGeneric(cNorm);
  if (gCore && cCore && gCore === cCore) return 900;

  const stop = new Set(['the', 'and', 'of', 'card']);
  const gTokens = [...new Set(gNorm.split(' ').filter(t => t && !stop.has(t)))];
  const cTokenSet = new Set(cNorm.split(' ').filter(t => t && !stop.has(t)));
  let matched = 0;
  for (const t of gTokens) {
    if (cTokenSet.has(t)) matched++;
  }
  return matched;
}

function rankCandidatesByGuess(guessRaw, candidates, subsetTitle) {
  const scored = candidates.map((cand, idx) => ({
    cand,
    idx,
    score: scoreParallelCandidate(guessRaw, cand.name, subsetTitle)
  }));
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const top = scored[0] || null;
  const second = scored[1] || null;
  const isAmbiguous = Boolean(
    candidates.length > 1 &&
    (!top || top.score === 0 || (second && second.score === top.score))
  );
  return {
    ordered: scored.map(s => s.cand),
    best: top && top.score > 0 && !isAmbiguous ? top.cand : null,
    isAmbiguous
  };
}

const INSERT_CUE_STOP_TOKENS = new Set([
  'insert', 'neon', 'sapphire', 'chrome', 'parallel', 'base', 'foil', 'refractor', 'card', 'the', 'and', 'of'
]);

function scoreInsertCandidateByCue(card, parallelGuess, subsetName) {
  const guessNorm = normalizeNameKey(parallelGuess);
  const subNorm = normalizeNameKey(subsetName);
  const cardParNorm = normalizeNameKey(card?.parallel || '');
  const cardSubNorm = normalizeNameKey(card?.subset || '');
  if (guessNorm && cardParNorm && guessNorm === cardParNorm) return 1000;
  const queryTokens = new Set(
    `${guessNorm} ${subNorm}`
      .split(' ')
      .filter(t => t && !INSERT_CUE_STOP_TOKENS.has(t))
  );
  if (!queryTokens.size) return 0;
  const targetTokens = new Set(
    `${cardParNorm} ${cardSubNorm}`
      .split(' ')
      .filter(t => t && !INSERT_CUE_STOP_TOKENS.has(t))
  );
  let score = 0;
  for (const t of queryTokens) {
    if (targetTokens.has(t)) score++;
  }
  return score;
}

function narrowInsertMatchesByCue(matches, cardNumHint, parallelGuess, subsetName) {
  if (matches.length <= 1) {
    return { card: matches[0] || null, ambiguous: false, hasCue: matches.length === 1 };
  }
  if (cardNumHint) {
    const hintKey = cardNumHint.toUpperCase();
    const byHint = matches.find(m => String(m.cardNum || '').toUpperCase() === hintKey);
    if (byHint) return { card: byHint, ambiguous: false, hasCue: true };
  }
  const scored = matches.map((card, idx) => ({
    card,
    idx,
    score: scoreInsertCandidateByCue(card, parallelGuess, subsetName)
  }));
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const top = scored[0];
  const second = scored[1];
  if (top.score > 0 && (!second || top.score > second.score)) {
    return { card: top.card, ambiguous: false, hasCue: true };
  }
  return { card: top.card, ambiguous: true, hasCue: top.score > 0 };
}

function pickCardNumDisambiguated(matches, cardNumHint) {
  if (matches.length <= 1) return matches[0] || null;
  if (cardNumHint) {
    const hintKey = cardNumHint.toUpperCase();
    const byHint = matches.find(m => String(m.cardNum || '').toUpperCase() === hintKey);
    if (byHint) return byHint;
  }
  return matches[0];
}

function canonicalSerialComparable(serialStr) {
  const parsed = parseSerialText(serialStr);
  if (parsed.printRun === null) {
    return parsed.serial === 'Unnumbered' ? 'unnumbered' : parsed.serial.toLowerCase();
  }
  return parsed.numerator !== null ? `${parsed.numerator}/${parsed.printRun}` : `/${parsed.printRun}`;
}

export function resolveCardMatch(aiResult, catalog, options = {}) {
  const ai = aiResult || {};
  const checklistRef = catalog?.checklistRef || {};
  const displays = Array.isArray(catalog?.displays) ? catalog.displays : [];
  const baseCards = Array.isArray(catalog?.baseCards) ? catalog.baseCards : [];
  const displaysById = new Map(displays.map(d => [d.id, d]));

  const flags = [];
  let needsReview = false;
  let defaultAction = 'add-custom';

  const filenameHints = extractFilenameHints(options.sourceFilename || '');

  // 1. Resolve set & initial displayId
  const setName = inferSetName(ai, displaysById, options);
  if (!VALID_SETS.has(setName)) {
    flags.push('unknown-set');
    needsReview = true;
  }

  let displayId = Number(ai.displayId);
  let disp = displaysById.get(displayId) || null;
  if (!disp || (VALID_SETS.has(setName) && !isDisplayValidForSet(disp, setName))) {
    // Try matching subsetName against valid displays for setName
    const validDisps = displays.filter(d => isDisplayValidForSet(d, setName));
    const subGuess = ai.subsetName || filenameHints.subsetHint || '';
    const subHit = subGuess
      ? lookupEntriesByName(subGuess, validDisps, d => d.title)
      : { matches: [] };
    if (subHit.matches.length === 1) {
      disp = subHit.matches[0];
      displayId = disp.id;
    } else {
      displayId = getDefaultBaseDisplayId(setName);
      disp = displaysById.get(displayId) || displays[0] || null;
      if (subGuess && !/base|parallel|neon parallel|sapphire parallel/i.test(subGuess)) {
        flags.push('display-fallback');
        needsReview = true;
      }
    }
  }

  let isInsert = Boolean(disp && (disp.isChromeInsert || disp.isNeonInsert || disp.isSapphireInsert));

  // 2. Parse serial & printRun
  const serialInfo = parseSerialText(ai.serialText);
  let serial = serialInfo.serial;
  let numerator = serialInfo.numerator;
  let printRun = serialInfo.printRun;

  if (printRun === null && Number.isInteger(ai.printRun) && ai.printRun > 0) {
    printRun = ai.printRun;
    if (serial === 'Unnumbered') {
      serial = `/${printRun}`;
      flags.push('partial-serial');
      needsReview = true;
    }
  }
  if (printRun !== null && numerator !== null && (numerator < 1 || numerator > printRun)) {
    flags.push('invalid-serial');
    needsReview = true;
  }

  // 3. Official #ID, character & artist lookup keyed strictly by (setName, displayId)
  const rawChar = String(ai.character || '').trim();
  const rawArtist = String(ai.artist || '').trim();
  let character = 'NotKnown';
  let artist = rawArtist || null;
  let cardNum = '';
  let checklistMatch = false;
  let rawCharacterGuess = null;

  const lookupBaseForSet = () => {
    const baseMap = checklistRef.base?.[setName] || null;
    if (!baseMap) return { matches: [], matchType: 'none' };
    const baseEntries = Object.entries(baseMap).map(([num, name]) => ({
      cardNum: `#${num}`,
      character: name
    }));
    return lookupEntriesByName(rawChar, baseEntries, e => e.character);
  };

  const rawParallelGuess = String(ai.parallelGuess || '').trim();
  const rawSubsetName = String(ai.subsetName || '').trim();

  const lookupInsertForDisplay = (targetDisplayId) => {
    const sectionCards = baseCards.filter(
      c => c.display === targetDisplayId && (!c.set || c.set === setName)
    );
    if (!sectionCards.length) return null;

    if (ARTIST_FIRST_DISPLAYS.has(targetDisplayId) && rawArtist) {
      const artRes = lookupEntriesByName(rawArtist, sectionCards, c => c.artist || '');
      if (artRes.matches.length === 1) {
        return { card: artRes.matches[0], ambiguous: false, hasCue: true };
      }
      if (artRes.matches.length > 1) {
        if (rawChar) {
          const charNarrow = lookupEntriesByName(rawChar, artRes.matches, c => c.character || '');
          if (charNarrow.matches.length === 1) {
            return { card: charNarrow.matches[0], ambiguous: false, hasCue: true };
          }
          if (charNarrow.matches.length > 1) {
            return narrowInsertMatchesByCue(charNarrow.matches, filenameHints.cardNumHint, rawParallelGuess, rawSubsetName);
          }
        }
        return { card: null, ambiguous: true, hasCue: false };
      }
    }

    if (rawChar) {
      const charRes = lookupEntriesByName(rawChar, sectionCards, c => c.character || '');
      if (charRes.matches.length === 1) {
        return { card: charRes.matches[0], ambiguous: false, hasCue: true };
      }
      if (charRes.matches.length > 1) {
        if (rawArtist) {
          const artNarrow = lookupEntriesByName(rawArtist, charRes.matches, c => c.artist || '');
          if (artNarrow.matches.length === 1) {
            return { card: artNarrow.matches[0], ambiguous: false, hasCue: true };
          }
        }
        return narrowInsertMatchesByCue(charRes.matches, filenameHints.cardNumHint, rawParallelGuess, rawSubsetName);
      }
    }

    return { card: null, ambiguous: false, hasCue: false };
  };

  if (displayId === 6) {
    // D6 holds Hope's Neon/Sapphire base parallels AND Devil Dinosaur Neon inserts
    const baseHit = lookupBaseForSet();
    if (baseHit.matches.length > 0) {
      const picked = pickCardNumDisambiguated(baseHit.matches, filenameHints.cardNumHint);
      cardNum = picked.cardNum;
      character = picked.character;
      checklistMatch = true;
      isInsert = false;
      if (baseHit.matches.length > 1) {
        flags.push('ambiguous-card-num');
        needsReview = true;
      }
    } else {
      const insHit = lookupInsertForDisplay(6);
      // Do not flip a numbered Neon/Sapphire base-parallel read into a D6 insert without a specific insert cue.
      const shouldUseInsert = Boolean(insHit && insHit.card && (printRun === null || insHit.hasCue));
      if (shouldUseInsert) {
        cardNum = insHit.card.cardNum;
        character = insHit.card.character;
        artist = rawArtist || insHit.card.artist || null;
        checklistMatch = true;
        isInsert = true;
        if (insHit.ambiguous) {
          flags.push('ambiguous-checklist-match');
          needsReview = true;
        }
      } else {
        isInsert = false;
      }
    }
  } else if (isInsert) {
    const insHit = lookupInsertForDisplay(displayId);
    if (insHit && insHit.card) {
      cardNum = insHit.card.cardNum;
      character = insHit.card.character;
      artist = rawArtist || insHit.card.artist || null;
      checklistMatch = true;
      if (insHit.ambiguous) {
        flags.push('ambiguous-checklist-match');
        needsReview = true;
      }
    } else if (insHit && insHit.ambiguous) {
      flags.push('ambiguous-checklist-match');
    }
  } else {
    const baseHit = lookupBaseForSet();
    if (baseHit.matches.length > 0) {
      const picked = pickCardNumDisambiguated(baseHit.matches, filenameHints.cardNumHint);
      cardNum = picked.cardNum;
      character = picked.character;
      checklistMatch = true;
      if (baseHit.matches.length > 1) {
        flags.push('ambiguous-card-num');
        needsReview = true;
      }
    }
  }

  if (!checklistMatch) {
    character = 'NotKnown';
    rawCharacterGuess = rawChar || null;
    cardNum = filenameHints.cardNumHint || String(ai.cardNum || '').trim() || '';
    flags.push('character-unidentified');
    needsReview = true;
  }

  // 4. Hope's Rainbow Auto-Routing (Base / Base Parallels only)
  if (!isInsert) {
    const charRouteKey = normalizeNameKey(checklistMatch ? character : rawChar);
    if (setName === SET_CHROME) {
      if (cardNum === '#138' || charRouteKey === 'moon girl') {
        displayId = 1;
      } else if (cardNum === '#110' || charRouteKey === 'devil dinosaur') {
        displayId = 2;
      }
    } else if (setName === SET_NEON || setName === SET_SAPPHIRE) {
      if (charRouteKey === 'moon girl' || charRouteKey === 'devil dinosaur') {
        displayId = 6;
      }
    }
    disp = displaysById.get(displayId) || disp;
  }

  const owner = disp?.owner || 'Kandy';
  const folder = disp?.folder || 'display-3-chrome-hits';

  // 5. Print-Run Parallel Narrowing
  const officialParallels = isInsert
    ? (checklistRef.insertParallels?.[String(displayId)] || [])
    : (checklistRef.baseParallels?.[setName] || []);
  const parallelGuess = String(ai.parallelGuess || '').trim();
  const subsetTitle = isInsert ? (disp?.title || ai.subsetName || '') : '';
  const parallelConf = typeof ai.confidence?.parallel === 'number' ? ai.confidence.parallel : 1;

  let parallelCandidates = [];
  let resolvedParallelObj = null;

  if (printRun !== null) {
    const matchingByRun = officialParallels.filter(p => p.printRun === printRun);
    if (matchingByRun.length === 1) {
      // Unique print run resolves deterministically
      resolvedParallelObj = matchingByRun[0];
      parallelCandidates = [matchingByRun[0]];
    } else if (matchingByRun.length > 1) {
      const ranked = rankCandidatesByGuess(parallelGuess, matchingByRun, subsetTitle);
      parallelCandidates = ranked.ordered;
      resolvedParallelObj = ranked.best || ranked.ordered[0];
      if (ranked.isAmbiguous || parallelConf < CONFIDENCE_THRESHOLD) {
        flags.push('low-parallel-confidence');
        needsReview = true;
      }
    } else {
      const rankedAll = rankCandidatesByGuess(parallelGuess, officialParallels, subsetTitle);
      parallelCandidates = rankedAll.ordered;
      resolvedParallelObj = rankedAll.best;
      flags.push('parallel-printrun-mismatch');
      needsReview = true;
    }
  } else {
    const unnumberedOfficial = officialParallels.filter(p => p.printRun === null);
    const rankedUnnum = rankCandidatesByGuess(parallelGuess, unnumberedOfficial, subsetTitle);
    const rankedNum = rankCandidatesByGuess(
      parallelGuess,
      officialParallels.filter(p => p.printRun !== null),
      subsetTitle
    );
    parallelCandidates = [...rankedUnnum.ordered, ...rankedNum.ordered];
    if (rankedUnnum.best) {
      resolvedParallelObj = rankedUnnum.best;
    } else if (rankedNum.best && scoreParallelCandidate(parallelGuess, rankedNum.best.name, subsetTitle) >= 900) {
      // AI guessed a numbered parallel name without reading a serial stamp
      resolvedParallelObj = rankedNum.best;
      flags.push('missing-serial');
      needsReview = true;
    }
  }

  const parallel = resolvedParallelObj
    ? resolvedParallelObj.name
    : (parallelGuess || (isInsert ? (disp?.title || 'Insert') : (printRun ? `Numbered Parallel /${printRun}` : 'Base Card')));
  const finalPrintRun = printRun !== null ? printRun : (resolvedParallelObj ? resolvedParallelObj.printRun : null);

  // 6. Metadata fields matching buildCardObjectFromAddForm() in js/app.js verbatim
  const orientation = (LANDSCAPE_DISPLAYS.has(displayId) || ai.orientation === 'landscape')
    ? 'landscape'
    : 'portrait';

  const isNeonChrome = setName.includes('Neon') && NEON_CHROME_ETCH_RE.test(parallel);
  const subset = isInsert
    ? (disp?.title || ai.subsetName || 'Insert')
    : (isNeonChrome ? 'Base Chrome Neon Etch'
      : (setName.includes('Neon') ? 'Neon Parallel'
        : (setName.includes('Sapphire') ? 'Sapphire Parallel' : 'Base Parallel')));

  const format = resolvedParallelObj ? resolvedParallelObj.format : 'All Formats';
  const odds = resolvedParallelObj
    ? resolvedParallelObj.odds
    : (finalPrintRun ? `Numbered /${finalPrintRun}` : (isInsert ? 'Insert' : 'Base / Parallel'));

  const tags = [];
  if (setName.includes('Neon')) tags.push('Neon');
  if (setName.includes('Sapphire')) tags.push('Sapphire');
  if (isInsert) tags.push('Insert');
  if (isNeonChrome) tags.push('Chrome Neon Etch');
  if (finalPrintRun && finalPrintRun <= 10) tags.push('Ultra Rare', `/${finalPrintRun} Hit`);
  else if (finalPrintRun && finalPrintRun <= 25) tags.push('Low Numbered');
  else if (finalPrintRun === 50) tags.push('Gold /50');
  if (serial.startsWith('1/') || serial.startsWith('01/') || serial.startsWith('001/')) tags.push('Alpha #1');
  if (finalPrintRun && serial === `${finalPrintRun}/${finalPrintRun}`) tags.push('Bookend');
  if ((disp?.title || '').toLowerCase().includes('autograph') || parallel.toLowerCase().includes('auto')) {
    tags.push('Autograph');
  }
  if (disp && CASE_HIT_TITLES.has(disp.title)) tags.push('Case Hit');
  if (orientation === 'landscape') tags.push('Horizontal');

  // 7. Kandy (Numbered Only) soft gate on D3 / D5 / D7
  if (KANDY_NUMBERED_BASE_DISPLAYS.has(displayId) && finalPrintRun == null && serial === 'Unnumbered') {
    flags.push('unnumbered-kandy-base');
    needsReview = true;
    defaultAction = 'skip-unnumbered-base';
  }

  // 8. Advisory filename serial cross-check (never overwrites visual read)
  let filenameConflict = null;
  if (filenameHints.serial) {
    const fileComp = canonicalSerialComparable(filenameHints.serial);
    const visComp = canonicalSerialComparable(serial);
    if (fileComp !== visComp) {
      filenameConflict = `Filename says ${filenameHints.serial}, visual scan read ${serial} — please confirm`;
      flags.push('filename-conflict');
      needsReview = true;
    }
  }

  // 9. Graded slab soft-skip
  if (ai.caseType === 'graded-slab') {
    flags.push('graded-slab');
    needsReview = true;
    defaultAction = 'skip-user';
  }

  // 10. Overall AI confidence threshold (< 0.85)
  const confObj = ai.confidence || {};
  const confValues = CONFIDENCE_KEYS
    .map(k => confObj[k])
    .filter(v => typeof v === 'number' && Number.isFinite(v));
  if (confValues.length > 0 && Math.min(...confValues) < CONFIDENCE_THRESHOLD) {
    flags.push('low-ai-confidence');
    needsReview = true;
  }

  return {
    setName,
    displayId,
    owner,
    folder,
    subset,
    cardNum,
    character,
    rawCharacterGuess,
    artist,
    parallel,
    serial,
    printRun: finalPrintRun,
    orientation,
    format,
    odds,
    tags: [...new Set(tags)],
    parallelCandidates,
    flags: [...new Set(flags)],
    needsReview,
    defaultAction,
    checklistMatch,
    filenameConflict
  };
}
