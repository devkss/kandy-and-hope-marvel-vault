// Vision Crop, 4-Point Homography Deskew, Serial Enhancement & 4-Corner Editor (V1.24)
// Zero-build ES module — pure math & pixel exports do NOT reference window, document,
// Image, or OffscreenCanvas at top-level import time. Strict money-free separation.

const OPENCV_CDN_URL = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.9.0-release.2/dist/opencv.js';
const OPENCV_LOAD_TIMEOUT_MS = 12000;

const PORTRAIT_ASPECT = 2.5 / 3.5; // ~0.7142857
const LANDSCAPE_ASPECT = 3.5 / 2.5; // 1.4
const ASPECT_TOLERANCE = 0.06;
const MAX_ANGLE_DEVIATION_DEG = 15;
const ALREADY_CROPPED_EDGE_NORM = 30; // <= 3% from each border (<=30 / >=970)
const ROI_SNAP_MARGIN_FRAC = 0.06;
const CONSERVATIVE_INSET_FRAC = 0.004;
const SERIAL_PADDING_PX = 8;
const SERIAL_FEATHER_PX = 10;

const FULL_PORTRAIT_W = 1000;
const FULL_PORTRAIT_H = 1400;
const FULL_LANDSCAPE_W = 1400;
const FULL_LANDSCAPE_H = 1000;
const FULL_QUALITY = 0.9;
const THUMB_MAX_DIM = 400;
const THUMB_QUALITY = 0.8;

const LOW_CONTRAST_SPREAD_THRESHOLD = 135;
const LOW_CONTRAST_STD_THRESHOLD = 42;

let openCvLoadPromise = null;

function clamp(value, min, max) {
  return value < min ? min : (value > max ? max : value);
}

function clampByte(value) {
  return value <= 0 ? 0 : (value >= 255 ? 255 : Math.round(value));
}

function normalizeRotationDegrees(rotationDegrees) {
  const num = Number(rotationDegrees);
  if (!Number.isFinite(num)) return 0;
  const snapped = Math.round(num / 90) * 90;
  return ((snapped % 360) + 360) % 360;
}

function isValidBox(box) {
  return (
    Array.isArray(box) &&
    box.length === 4 &&
    box.every(v => typeof v === 'number' && Number.isFinite(v))
  );
}

function isValidPointList(pts) {
  return (
    Array.isArray(pts) &&
    pts.length === 4 &&
    pts.every(
      p => Array.isArray(p) && p.length === 2 &&
        typeof p[0] === 'number' && Number.isFinite(p[0]) &&
        typeof p[1] === 'number' && Number.isFinite(p[1])
    )
  );
}

function cloneQuad(quad) {
  return quad.map(p => [p[0], p[1]]);
}

function rotateNormPointCW(y, x, rotation) {
  switch (rotation) {
    case 90:
      return [x, 1000 - y];
    case 180:
      return [1000 - y, 1000 - x];
    case 270:
      return [1000 - x, y];
    default:
      return [y, x];
  }
}

function orderNormalizedQuadCorners(pts) {
  let tlIdx = 0;
  let brIdx = 0;
  let trIdx = 0;
  let blIdx = 0;
  let minSum = Infinity;
  let maxSum = -Infinity;
  let maxDiff = -Infinity;
  let minDiff = Infinity;

  for (let i = 0; i < 4; i++) {
    const [y, x] = pts[i];
    const sum = y + x;
    const diff = x - y;
    if (sum < minSum) { minSum = sum; tlIdx = i; }
    if (sum > maxSum) { maxSum = sum; brIdx = i; }
    if (diff > maxDiff) { maxDiff = diff; trIdx = i; }
    if (diff < minDiff) { minDiff = diff; blIdx = i; }
  }

  if (new Set([tlIdx, trIdx, brIdx, blIdx]).size === 4) {
    return [pts[tlIdx], pts[trIdx], pts[brIdx], pts[blIdx]];
  }

  // Fallback for strongly diamond-oriented quads: sort top 2 and bottom 2 by x.
  const byY = pts.slice().sort((a, b) => a[0] - b[0]);
  const top = byY.slice(0, 2).sort((a, b) => a[1] - b[1]);
  const bottom = byY.slice(2, 4).sort((a, b) => a[1] - b[1]);
  return [top[0], top[1], bottom[1], bottom[0]];
}

/**
 * Transform a normalized [ymin, xmin, ymax, xmax] (0..1000) box by clockwise rotation.
 */
export function transformNormalizedBox(box, rotationDegrees = 0) {
  if (!isValidBox(box)) return null;
  const [rawYmin, rawXmin, rawYmax, rawXmax] = box;
  const ymin = Math.min(rawYmin, rawYmax);
  const ymax = Math.max(rawYmin, rawYmax);
  const xmin = Math.min(rawXmin, rawXmax);
  const xmax = Math.max(rawXmin, rawXmax);
  const rot = normalizeRotationDegrees(rotationDegrees);

  let out;
  switch (rot) {
    case 90:
      out = [xmin, 1000 - ymax, xmax, 1000 - ymin];
      break;
    case 180:
      out = [1000 - ymax, 1000 - xmax, 1000 - ymin, 1000 - xmin];
      break;
    case 270:
      out = [1000 - xmax, ymin, 1000 - xmin, ymax];
      break;
    default:
      out = [ymin, xmin, ymax, xmax];
      break;
  }

  return [
    clamp(out[0], 0, 1000),
    clamp(out[1], 0, 1000),
    clamp(out[2], 0, 1000),
    clamp(out[3], 0, 1000)
  ];
}

/**
 * Transform a normalized 4-point quad [[y,x], ...] (0..1000) clockwise and reorder to [tl, tr, br, bl].
 */
export function transformNormalizedQuad(quad, rotationDegrees = 0) {
  if (!isValidPointList(quad)) return null;
  const rot = normalizeRotationDegrees(rotationDegrees);
  const transformed = quad.map(([y, x]) => {
    const [ry, rx] = rotateNormPointCW(y, x, rot);
    return [clamp(ry, 0, 1000), clamp(rx, 0, 1000)];
  });
  return orderNormalizedQuadCorners(transformed);
}

/**
 * Expand a normalized [ymin, xmin, ymax, xmax] box on each side by padFraction, clamped to [0, 1000].
 */
export function expandNormalizedBox(box, padFraction = 0.18) {
  if (!isValidBox(box)) return null;
  const pad = Number.isFinite(Number(padFraction)) ? Number(padFraction) : 0.18;
  const ymin = Math.min(box[0], box[2]);
  const ymax = Math.max(box[0], box[2]);
  const xmin = Math.min(box[1], box[3]);
  const xmax = Math.max(box[1], box[3]);
  const h = ymax - ymin;
  const w = xmax - xmin;

  return [
    clamp(ymin - h * pad, 0, 1000),
    clamp(xmin - w * pad, 0, 1000),
    clamp(ymax + h * pad, 0, 1000),
    clamp(xmax + w * pad, 0, 1000)
  ];
}

/**
 * Returns true when cardBox edges sit within <=3% of all 4 borders AND source aspect ratio
 * matches target card proportions (0.714 portrait / 1.400 landscape) within +-6%.
 */
export function detectAlreadyCropped(width, height, cardBox, orientation = 'portrait') {
  if (
    typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
    typeof height !== 'number' || !Number.isFinite(height) || height <= 0
  ) {
    return false;
  }
  if (!isValidBox(cardBox)) return false;

  const [ymin, xmin, ymax, xmax] = cardBox;
  const nearAllBorders =
    ymin <= ALREADY_CROPPED_EDGE_NORM &&
    xmin <= ALREADY_CROPPED_EDGE_NORM &&
    ymax >= 1000 - ALREADY_CROPPED_EDGE_NORM &&
    xmax >= 1000 - ALREADY_CROPPED_EDGE_NORM;
  if (!nearAllBorders) return false;

  const ratio = width / height;
  const target = orientation === 'landscape' ? LANDSCAPE_ASPECT : PORTRAIT_ASPECT;
  return Math.abs(ratio - target) / target <= ASPECT_TOLERANCE;
}

function pointDist(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/**
 * Validate convexity, interior angles (90 deg +- 15 deg), and aspect ratio (+-6%)
 * for a pixel-space quad [[x, y], ...] ordered [tl, tr, br, bl].
 */
export function validateQuadGeometry(quadPx, orientation = 'portrait') {
  if (!isValidPointList(quadPx)) {
    return { valid: false, aspectRatio: 0, maxAngleDeviation: 180 };
  }

  let crossSign = 0;
  let isConvex = true;
  let maxAngleDeviation = 0;

  for (let i = 0; i < 4; i++) {
    const prev = quadPx[(i + 3) % 4];
    const curr = quadPx[i];
    const next = quadPx[(i + 1) % 4];

    const e1x = curr[0] - prev[0];
    const e1y = curr[1] - prev[1];
    const e2x = next[0] - curr[0];
    const e2y = next[1] - curr[1];
    const cross = e1x * e2y - e1y * e2x;

    if (Math.abs(cross) < 1e-6) {
      isConvex = false;
    } else {
      const sign = cross > 0 ? 1 : -1;
      if (crossSign === 0) crossSign = sign;
      else if (crossSign !== sign) isConvex = false;
    }

    const v1x = prev[0] - curr[0];
    const v1y = prev[1] - curr[1];
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-6 || len2 < 1e-6) {
      maxAngleDeviation = 180;
      isConvex = false;
    } else {
      const cos = clamp((v1x * v2x + v1y * v2y) / (len1 * len2), -1, 1);
      const angleDeg = (Math.acos(cos) * 180) / Math.PI;
      const dev = Math.abs(angleDeg - 90);
      if (dev > maxAngleDeviation) maxAngleDeviation = dev;
    }
  }

  const top = pointDist(quadPx[0], quadPx[1]);
  const right = pointDist(quadPx[1], quadPx[2]);
  const bottom = pointDist(quadPx[3], quadPx[2]);
  const left = pointDist(quadPx[0], quadPx[3]);
  const avgH = (left + right) / 2;
  const avgW = (top + bottom) / 2;
  const aspectRatio = avgH > 1e-6 ? avgW / avgH : 0;

  const target = orientation === 'landscape' ? LANDSCAPE_ASPECT : PORTRAIT_ASPECT;
  const aspectOk = avgW > 1e-6 && avgH > 1e-6 && Math.abs(aspectRatio - target) / target <= ASPECT_TOLERANCE;
  const anglesOk = maxAngleDeviation <= MAX_ANGLE_DEVIATION_DEG;

  return {
    valid: Boolean(isConvex && anglesOk && aspectOk),
    aspectRatio,
    maxAngleDeviation
  };
}

/**
 * Solve the exact 3x3 projective homography H mapping srcPts -> dstPts (normalized so H[8] = 1).
 * Transform formula for a point (x, y) in src space:
 *   w = H[6]*x + H[7]*y + H[8]
 *   u = (H[0]*x + H[1]*y + H[2]) / w
 *   v = (H[3]*x + H[4]*y + H[5]) / w
 * Returned as a row-major Float64Array(9).
 */
export function computeHomographyMatrix(srcPts, dstPts) {
  if (!isValidPointList(srcPts) || !isValidPointList(dstPts)) {
    throw new Error('computeHomographyMatrix requires 4 finite [x, y] source and destination points');
  }

  // 8x9 augmented matrix for H[0..7] with H[8] fixed to 1.
  const m = Array.from({ length: 8 }, () => new Float64Array(9));
  for (let i = 0; i < 4; i++) {
    const [x, y] = srcPts[i];
    const [u, v] = dstPts[i];

    const r0 = m[i * 2];
    r0[0] = x; r0[1] = y; r0[2] = 1;
    r0[6] = -u * x; r0[7] = -u * y; r0[8] = u;

    const r1 = m[i * 2 + 1];
    r1[3] = x; r1[4] = y; r1[5] = 1;
    r1[6] = -v * x; r1[7] = -v * y; r1[8] = v;
  }

  // Gaussian elimination with partial pivoting.
  for (let col = 0; col < 8; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(m[col][col]);
    for (let row = col + 1; row < 8; row++) {
      const cand = Math.abs(m[row][col]);
      if (cand > pivotAbs) {
        pivotAbs = cand;
        pivotRow = row;
      }
    }
    if (pivotAbs < 1e-12 || !Number.isFinite(pivotAbs)) {
      throw new Error('Degenerate or collinear points cannot define a unique homography');
    }
    if (pivotRow !== col) {
      const tmp = m[col];
      m[col] = m[pivotRow];
      m[pivotRow] = tmp;
    }

    const pRow = m[col];
    const pivotVal = pRow[col];
    for (let row = col + 1; row < 8; row++) {
      const target = m[row];
      const factor = target[col] / pivotVal;
      if (factor === 0) continue;
      target[col] = 0;
      for (let k = col + 1; k < 9; k++) {
        target[k] -= factor * pRow[k];
      }
    }
  }

  const h = new Float64Array(9);
  for (let row = 7; row >= 0; row--) {
    let sum = m[row][8];
    for (let k = row + 1; k < 8; k++) {
      sum -= m[row][k] * h[k];
    }
    const val = sum / m[row][row];
    if (!Number.isFinite(val)) {
      throw new Error('Failed to solve homography matrix (non-finite result)');
    }
    h[row] = val;
  }
  h[8] = 1;
  return h;
}

function applyHomographyPoint(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  if (Math.abs(w) < 1e-12 || !Number.isFinite(w)) return null;
  return [
    (H[0] * x + H[1] * y + H[2]) / w,
    (H[3] * x + H[4] * y + H[5]) / w
  ];
}

/**
 * Pure-JS bilinear-interpolated 4-point projective warp from srcQuadPx ([tl, tr, br, bl] in [x, y])
 * to a dstW x dstH RGBA buffer. Uses half-pixel-center mapping so half-open and inclusive
 * quad bounds both sample strictly inside the card without border mat bleed.
 */
export function warpRgbaPureJs(srcRgba, srcW, srcH, srcQuadPx, dstW, dstH) {
  if (!(srcRgba instanceof Uint8ClampedArray) && !(srcRgba instanceof Uint8Array)) {
    throw new TypeError('warpRgbaPureJs expects srcRgba as Uint8ClampedArray or Uint8Array');
  }
  if (!Number.isInteger(srcW) || !Number.isInteger(srcH) || srcW <= 0 || srcH <= 0) {
    throw new Error('warpRgbaPureJs requires positive integer source dimensions');
  }
  if (!Number.isInteger(dstW) || !Number.isInteger(dstH) || dstW <= 0 || dstH <= 0) {
    throw new Error('warpRgbaPureJs requires positive integer destination dimensions');
  }
  if (srcRgba.length < srcW * srcH * 4) {
    throw new Error('warpRgbaPureJs source buffer is smaller than srcW * srcH * 4');
  }

  const dstCorners = [[0, 0], [dstW, 0], [dstW, dstH], [0, dstH]];
  const H = computeHomographyMatrix(dstCorners, srcQuadPx);
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  for (let dy = 0; dy < dstH; dy++) {
    const dv = dy + 0.5;
    for (let dx = 0; dx < dstW; dx++) {
      const du = dx + 0.5;
      const w = H[6] * du + H[7] * dv + H[8];
      const outIdx = (dy * dstW + dx) * 4;
      if (Math.abs(w) < 1e-12) continue;

      const sx = clamp((H[0] * du + H[1] * dv + H[2]) / w - 0.5, 0, maxX);
      const sy = clamp((H[3] * du + H[4] * dv + H[5]) / w - 0.5, 0, maxY);

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = sx - x0;
      const fy = sy - y0;
      const invFx = 1 - fx;
      const invFy = 1 - fy;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      out[outIdx] = Math.round(srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11);
      out[outIdx + 1] = Math.round(srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11);
      out[outIdx + 2] = Math.round(srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11);
      out[outIdx + 3] = Math.round(srcRgba[i00 + 3] * w00 + srcRgba[i10 + 3] * w10 + srcRgba[i01 + 3] * w01 + srcRgba[i11 + 3] * w11);
    }
  }

  return out;
}

/**
 * Compute a 16-char lowercase 64-bit hex horizontal gradient dHash (9x8 luminance grid)
 * directly compatible with hammingDistanceHex64 and checkLayer2DHash in dedupe.js.
 */
export function computeDHashFromRgba(rgba, width, height) {
  if (!rgba || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('computeDHashFromRgba requires valid RGBA buffer and positive integer dimensions');
  }
  if (rgba.length < width * height * 4) {
    throw new Error('computeDHashFromRgba buffer is smaller than width * height * 4');
  }

  const gridW = 9;
  const gridH = 8;
  const lum = new Float64Array(gridW * gridH);

  for (let cy = 0; cy < gridH; cy++) {
    const yStart = (cy * height) / gridH;
    const yEnd = ((cy + 1) * height) / gridH;
    const iy0 = Math.floor(yStart);
    const iy1 = Math.max(iy0 + 1, Math.min(height, Math.ceil(yEnd)));

    for (let cx = 0; cx < gridW; cx++) {
      const xStart = (cx * width) / gridW;
      const xEnd = ((cx + 1) * width) / gridW;
      const ix0 = Math.floor(xStart);
      const ix1 = Math.max(ix0 + 1, Math.min(width, Math.ceil(xEnd)));

      let sum = 0;
      let count = 0;
      for (let y = iy0; y < iy1; y++) {
        const wy = Math.min(y + 1, yEnd) - Math.max(y, yStart);
        const weightY = wy > 0 ? wy : 1;
        const rowOff = y * width;
        for (let x = ix0; x < ix1; x++) {
          const wx = Math.min(x + 1, xEnd) - Math.max(x, xStart);
          const weight = weightY * (wx > 0 ? wx : 1);
          const idx = (rowOff + x) * 4;
          const l = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          sum += l * weight;
          count += weight;
        }
      }
      lum[cy * gridW + cx] = count > 0 ? sum / count : 0;
    }
  }

  let hi = 0;
  let lo = 0;
  let bitIndex = 0;
  for (let y = 0; y < gridH; y++) {
    const rowOff = y * gridW;
    for (let x = 0; x < 8; x++) {
      const bit = lum[rowOff + x] < lum[rowOff + x + 1] ? 1 : 0;
      if (bitIndex < 32) {
        hi = ((hi << 1) | bit) >>> 0;
      } else {
        lo = ((lo << 1) | bit) >>> 0;
      }
      bitIndex++;
    }
  }

  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

function buildGaussianKernel1D(sigma, maxRadius = 4) {
  const radius = Math.max(1, Math.min(maxRadius, Math.ceil(sigma * 2)));
  const kernel = new Float32Array(radius * 2 + 1);
  const denom = 2 * sigma * sigma;
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / denom);
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  return { kernel, radius };
}

function gaussianBlurRgbFloat(srcRgba, width, height, sigma, x0 = 0, y0 = 0, roiW = width, roiH = height) {
  const { kernel, radius } = buildGaussianKernel1D(sigma);
  const tmp = new Float32Array(roiW * roiH * 3);
  const out = new Float32Array(roiW * roiH * 3);

  for (let ry = 0; ry < roiH; ry++) {
    const sy = y0 + ry;
    for (let rx = 0; rx < roiW; rx++) {
      let r = 0, g = 0, b = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = clamp(x0 + rx + k, x0, x0 + roiW - 1);
        const idx = (sy * width + sx) * 4;
        const w = kernel[k + radius];
        r += srcRgba[idx] * w;
        g += srcRgba[idx + 1] * w;
        b += srcRgba[idx + 2] * w;
      }
      const tIdx = (ry * roiW + rx) * 3;
      tmp[tIdx] = r;
      tmp[tIdx + 1] = g;
      tmp[tIdx + 2] = b;
    }
  }

  for (let ry = 0; ry < roiH; ry++) {
    for (let rx = 0; rx < roiW; rx++) {
      let r = 0, g = 0, b = 0;
      for (let k = -radius; k <= radius; k++) {
        const ty = clamp(ry + k, 0, roiH - 1);
        const tIdx = (ty * roiW + rx) * 3;
        const w = kernel[k + radius];
        r += tmp[tIdx] * w;
        g += tmp[tIdx + 1] * w;
        b += tmp[tIdx + 2] * w;
      }
      const oIdx = (ry * roiW + rx) * 3;
      out[oIdx] = r;
      out[oIdx + 1] = g;
      out[oIdx + 2] = b;
    }
  }

  return out;
}

function measureLuminanceStats(rgba, width, x0, y0, x1, y1, stride = 1) {
  const hist = new Uint32Array(256);
  let count = 0;
  let sum = 0;
  let sumSq = 0;

  for (let y = y0; y < y1; y += stride) {
    const rowOff = y * width;
    for (let x = x0; x < x1; x += stride) {
      const idx = (rowOff + x) * 4;
      const l = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const bin = clampByte(l);
      hist[bin]++;
      count++;
      sum += l;
      sumSq += l * l;
    }
  }

  if (count === 0) {
    return { p2: 0, p5: 0, p95: 255, mean: 128, stdDev: 0, count: 0 };
  }

  const percentile = (frac) => {
    const target = Math.max(1, Math.floor(count * frac));
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i;
    }
    return 255;
  };

  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  return {
    p2: percentile(0.02),
    p5: percentile(0.05),
    p95: percentile(0.95),
    mean,
    stdDev: Math.sqrt(variance),
    count
  };
}

function clampSerialRect(serialRectPx, width, height) {
  if (!serialRectPx || typeof serialRectPx !== 'object') return null;
  const rawX = Number(serialRectPx.x);
  const rawY = Number(serialRectPx.y);
  const rawW = Number(serialRectPx.width);
  const rawH = Number(serialRectPx.height);
  if (![rawX, rawY, rawW, rawH].every(Number.isFinite) || rawW <= 0 || rawH <= 0) {
    return null;
  }
  const x0 = clamp(Math.floor(rawX), 0, width);
  const y0 = clamp(Math.floor(rawY), 0, height);
  const x1 = clamp(Math.ceil(rawX + rawW), 0, width);
  const y1 = clamp(Math.ceil(rawY + rawH), 0, height);
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function rollOffHighlightChannel(value) {
  // Smooth knee above 242 compressing [242..255] gently into [242..251]
  if (value <= 242) return value;
  const t = (value - 242) / 13;
  return 242 + 9 * (1 - (1 - t) * (1 - t));
}

function computeSerialBoostAlpha(px, py, rect, featherPx = SERIAL_FEATHER_PX) {
  const rx0 = rect.x;
  const ry0 = rect.y;
  const rx1 = rect.x + rect.width - 1;
  const ry1 = rect.y + rect.height - 1;
  const dx = px < rx0 ? rx0 - px : (px > rx1 ? px - rx1 : 0);
  const dy = py < ry0 ? ry0 - py : (py > ry1 ? py - ry1 : 0);
  if (dx === 0 && dy === 0) return 1;
  const d = Math.hypot(dx, dy);
  if (d >= featherPx) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * d) / featherPx));
}

/**
 * Pure-JS image enhancement: gentle black-point anchor + soft highlight roll-off + subtle
 * unsharp mask, plus feathered 10px cosine-alpha local contrast + sharpen boost inside
 * low-contrast serialRectPx when boostSerial is enabled. Never mutates input rgba.
 */
export function applyPureJsEnhancement(rgba, width, height, options = {}) {
  const { enhance = true, boostSerial = false, serialRectPx = null } = options || {};
  if (!rgba || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('applyPureJsEnhancement requires valid RGBA buffer and positive integer dimensions');
  }
  if (rgba.length < width * height * 4) {
    throw new Error('applyPureJsEnhancement buffer is smaller than width * height * 4');
  }

  const out = new Uint8ClampedArray(rgba);

  if (enhance) {
    const stride = width * height > 400000 ? 4 : 1;
    const stats = measureLuminanceStats(rgba, width, 0, 0, width, height, stride);
    const blackAnchor = stats.p2 > 6 ? Math.min(18, (stats.p2 - 4) * 0.55) : 0;
    const invSpan = blackAnchor > 0 ? 255 / (255 - blackAnchor) : 1;

    // Step 1: black-point floor anchor + soft highlight roll-off
    const toned = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      let r = rgba[i];
      let g = rgba[i + 1];
      let b = rgba[i + 2];
      if (blackAnchor > 0) {
        r = Math.max(0, (r - blackAnchor) * invSpan);
        g = Math.max(0, (g - blackAnchor) * invSpan);
        b = Math.max(0, (b - blackAnchor) * invSpan);
      }
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l > 242) {
        const targetL = rollOffHighlightChannel(l);
        const scale = targetL / l;
        r *= scale;
        g *= scale;
        b *= scale;
      }
      toned[i] = clampByte(r);
      toned[i + 1] = clampByte(g);
      toned[i + 2] = clampByte(b);
      toned[i + 3] = rgba[i + 3];
    }

    // Step 2: subtle unsharp mask (sigma: 1.1, strength: 0.45, threshold: 3)
    const blurred = gaussianBlurRgbFloat(toned, width, height, 1.1);
    const amount = 0.45;
    const threshold = 3;
    for (let p = 0; p < width * height; p++) {
      const i = p * 4;
      const bIdx = p * 3;
      for (let c = 0; c < 3; c++) {
        const diff = toned[i + c] - blurred[bIdx + c];
        out[i + c] = Math.abs(diff) >= threshold ? clampByte(toned[i + c] + diff * amount) : toned[i + c];
      }
      out[i + 3] = toned[i + 3];
    }
  }

  if (boostSerial && serialRectPx) {
    const rect = clampSerialRect(serialRectPx, width, height);
    if (rect) {
      const stats = measureLuminanceStats(out, width, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height, 1);
      const spread = stats.p95 - stats.p5;
      if (spread < LOW_CONTRAST_SPREAD_THRESHOLD || stats.stdDev < LOW_CONTRAST_STD_THRESHOLD) {
        const padX0 = Math.max(0, rect.x - SERIAL_FEATHER_PX);
        const padY0 = Math.max(0, rect.y - SERIAL_FEATHER_PX);
        const padX1 = Math.min(width, rect.x + rect.width + SERIAL_FEATHER_PX);
        const padY1 = Math.min(height, rect.y + rect.height + SERIAL_FEATHER_PX);
        const roiW = padX1 - padX0;
        const roiH = padY1 - padY0;

        // Contrast-lift inside padded ROI targeting a clean legible spread while capping gain.
        const lo = Math.max(0, stats.p5 - 4);
        const hi = Math.min(255, stats.p95 + 4);
        const rawSpan = Math.max(6, hi - lo);
        const gain = Math.min(4.2, 200 / rawSpan);
        const midShift = stats.mean < 95 ? Math.min(42, (95 - stats.mean) * 0.45) : 0;

        const liftedPatch = new Uint8ClampedArray(width * height * 4);
        // Copy only padded ROI rows into liftedPatch for blur without touching outside.
        for (let ry = 0; ry < roiH; ry++) {
          const sy = padY0 + ry;
          for (let rx = 0; rx < roiW; rx++) {
            const sx = padX0 + rx;
            const idx = (sy * width + sx) * 4;
            const r = out[idx];
            const g = out[idx + 1];
            const b = out[idx + 2];
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            const targetL = clamp((l - stats.mean) * gain + stats.mean + midShift, 0, 250);
            const delta = targetL - l;
            liftedPatch[idx] = clampByte(r + delta);
            liftedPatch[idx + 1] = clampByte(g + delta);
            liftedPatch[idx + 2] = clampByte(b + delta);
            liftedPatch[idx + 3] = out[idx + 3];
          }
        }

        const roiBlur = gaussianBlurRgbFloat(liftedPatch, width, height, 0.9, padX0, padY0, roiW, roiH);
        const sharpAmount = 0.9;
        const sharpThreshold = 1.5;

        for (let ry = 0; ry < roiH; ry++) {
          const py = padY0 + ry;
          for (let rx = 0; rx < roiW; rx++) {
            const px = padX0 + rx;
            const alpha = computeSerialBoostAlpha(px, py, rect, SERIAL_FEATHER_PX);
            if (alpha <= 0) continue;
            const idx = (py * width + px) * 4;
            const bIdx = (ry * roiW + rx) * 3;
            for (let c = 0; c < 3; c++) {
              const liftedVal = liftedPatch[idx + c];
              const diff = liftedVal - roiBlur[bIdx + c];
              const sharpened = Math.abs(diff) >= sharpThreshold
                ? clamp(liftedVal + diff * sharpAmount, 0, 255)
                : liftedVal;
              out[idx + c] = clampByte(out[idx + c] * (1 - alpha) + sharpened * alpha);
            }
          }
        }
      }
    }
  }

  return out;
}

// ============================================================================
// Browser Helpers: OpenCV Lazy Loader, Preview Prep, Vision Pipeline & Editor
// ============================================================================

function getReadyOpenCv() {
  const cv = globalThis.cv;
  if (cv && typeof cv.Mat === 'function' && typeof cv.cvtColor === 'function') {
    return cv;
  }
  return null;
}

function waitForOpenCvRuntime(timeoutMs, onDone) {
  let finished = false;
  const finish = (ready) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    clearInterval(poll);
    onDone(ready);
  };

  const timer = setTimeout(() => finish(Boolean(getReadyOpenCv())), timeoutMs);

  const check = () => {
    if (getReadyOpenCv()) {
      finish(true);
      return true;
    }
    const cv = globalThis.cv;
    if (cv && typeof cv.then === 'function') {
      cv.then((resolved) => {
        if (resolved && typeof resolved.Mat === 'function') {
          globalThis.cv = resolved;
          finish(true);
        }
      }).catch(() => finish(false));
      return true;
    }
    if (cv && !cv.__vaultHookedInit) {
      cv.__vaultHookedInit = true;
      const prevInit = cv.onRuntimeInitialized;
      cv.onRuntimeInitialized = () => {
        if (typeof prevInit === 'function') prevInit();
        finish(Boolean(getReadyOpenCv()));
      };
    }
    return false;
  };

  const poll = setInterval(check, 100);
  check();
}

/**
 * Lazy-load pinned OpenCV.js WASM from jsDelivr (~12s timeout) with graceful fallback to pure-JS.
 */
export async function ensureOpenCvLoaded(onStatus) {
  const emit = (msg) => {
    if (typeof onStatus === 'function') {
      try { onStatus(msg); } catch {}
    }
  };

  if (getReadyOpenCv()) {
    emit('OpenCV vision engine ready');
    return { ready: true, engine: 'opencv' };
  }
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { ready: false, engine: 'pure-js' };
  }
  if (openCvLoadPromise) {
    return openCvLoadPromise;
  }

  emit('Loading OpenCV vision engine (~3 MB)...');
  openCvLoadPromise = new Promise((resolve) => {
    const existing = document.querySelector('script[data-opencv-loader="1"]');
    let settled = false;
    const settle = (ready) => {
      if (settled) return;
      settled = true;
      if (ready) {
        emit('OpenCV vision engine ready');
        resolve({ ready: true, engine: 'opencv' });
      } else {
        emit('Using pure-JS vision fallback (OpenCV unavailable)');
        resolve({ ready: false, engine: 'pure-js' });
      }
    };

    const script = existing || document.createElement('script');
    if (!existing) {
      script.src = OPENCV_CDN_URL;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.dataset.opencvLoader = '1';
      script.addEventListener('error', () => settle(false), { once: true });
      script.addEventListener('load', () => waitForOpenCvRuntime(OPENCV_LOAD_TIMEOUT_MS, settle), { once: true });
      document.head.appendChild(script);
    } else {
      waitForOpenCvRuntime(OPENCV_LOAD_TIMEOUT_MS, settle);
    }

    setTimeout(() => {
      if (!settled) settle(Boolean(getReadyOpenCv()));
    }, OPENCV_LOAD_TIMEOUT_MS + 250);
  });

  return openCvLoadPromise;
}

function createCanvas(width, height) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function encodeCanvasWithWebpFallback(canvas, quality) {
  const webpBlob = await canvasToBlob(canvas, 'image/webp', quality);
  if (webpBlob && webpBlob.type === 'image/webp') {
    return { blob: webpBlob, ext: 'webp', mimeType: 'image/webp' };
  }
  const jpgBlob = await canvasToBlob(canvas, 'image/jpeg', quality);
  return { blob: jpgBlob, ext: 'jpg', mimeType: 'image/jpeg' };
}

function encodePreviewDataUrl(canvas, quality = 0.88) {
  const webpUrl = canvas.toDataURL('image/webp', quality);
  if (webpUrl.startsWith('data:image/webp;base64,')) {
    return {
      mimeType: 'image/webp',
      previewBase64: webpUrl.slice('data:image/webp;base64,'.length)
    };
  }
  const jpgUrl = canvas.toDataURL('image/jpeg', quality);
  return {
    mimeType: 'image/jpeg',
    previewBase64: jpgUrl.slice('data:image/jpeg;base64,'.length)
  };
}

function encodeLoupeDataUrl(srcCanvas, rect, scale = 3) {
  const clamped = clampSerialRect(rect, srcCanvas.width, srcCanvas.height);
  if (!clamped) return null;
  const loupe = createCanvas(Math.max(1, clamped.width * scale), Math.max(1, clamped.height * scale));
  const ctx = loupe.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    srcCanvas,
    clamped.x,
    clamped.y,
    clamped.width,
    clamped.height,
    0,
    0,
    loupe.width,
    loupe.height
  );
  const webp = loupe.toDataURL('image/webp', 0.92);
  if (webp.startsWith('data:image/webp;base64,')) return webp;
  return loupe.toDataURL('image/png');
}

async function decodeFileToCanvas(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      try {
        const canvas = createCanvas(bitmap.width, bitmap.height);
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        return canvas;
      } finally {
        if (typeof bitmap.close === 'function') bitmap.close();
      }
    } catch {
      // Fall through to HTMLImageElement fallback.
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image file'));
      el.src = objectUrl;
    });
    const canvas = createCanvas(img.naturalWidth || img.width, img.naturalHeight || img.height);
    canvas.getContext('2d').drawImage(img, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Decode an image file EXIF-upright and produce a maxDim-bounded base64 preview for /api/identify-card.
 */
export async function preparePreviewForIdentify(file, maxDim = 1280) {
  const sourceCanvas = await decodeFileToCanvas(file);
  const { width, height } = sourceCanvas;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const previewW = Math.max(1, Math.round(width * scale));
  const previewH = Math.max(1, Math.round(height * scale));

  const previewCanvas = createCanvas(previewW, previewH);
  const ctx = previewCanvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, previewW, previewH);

  const { previewBase64, mimeType } = encodePreviewDataUrl(previewCanvas, 0.88);
  previewCanvas.width = 0;
  previewCanvas.height = 0;
  return { sourceCanvas, width, height, previewBase64, mimeType };
}

function rotateCanvasCW(sourceCanvas, rotationDegrees) {
  const rot = normalizeRotationDegrees(rotationDegrees);
  if (rot === 0) return sourceCanvas;
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  const dw = rot === 180 ? sw : sh;
  const dh = rot === 180 ? sh : sw;
  const canvas = createCanvas(dw, dh);
  const ctx = canvas.getContext('2d');
  ctx.translate(dw / 2, dh / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(sourceCanvas, -sw / 2, -sh / 2);
  return canvas;
}

function normBoxToQuadPx(box, width, height) {
  const [ymin, xmin, ymax, xmax] = box;
  const x0 = (xmin / 1000) * width;
  const y0 = (ymin / 1000) * height;
  const x1 = (xmax / 1000) * width;
  const y1 = (ymax / 1000) * height;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

function normQuadToQuadPx(quad, width, height) {
  return quad.map(([y, x]) => [(x / 1000) * width, (y / 1000) * height]);
}

function insetQuad(quadPx, frac = CONSERVATIVE_INSET_FRAC) {
  const cx = (quadPx[0][0] + quadPx[1][0] + quadPx[2][0] + quadPx[3][0]) / 4;
  const cy = (quadPx[0][1] + quadPx[1][1] + quadPx[2][1] + quadPx[3][1]) / 4;
  return quadPx.map(([x, y]) => [x + (cx - x) * frac * 2, y + (cy - y) * frac * 2]);
}

function fitLineRobust(points, vertical) {
  if (points.length < 6) return null;
  let active = points.slice();

  const fitOls = (pts) => {
    let sumT = 0, sumV = 0, sumTT = 0, sumTV = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const t = vertical ? pts[i][1] : pts[i][0];
      const v = vertical ? pts[i][0] : pts[i][1];
      sumT += t;
      sumV += v;
      sumTT += t * t;
      sumTV += t * v;
    }
    const denom = n * sumTT - sumT * sumT;
    if (Math.abs(denom) < 1e-6) return null;
    const m = (n * sumTV - sumT * sumV) / denom;
    const b = (sumV - m * sumT) / n;
    return { m, b, vertical };
  };

  let line = fitOls(active);
  if (!line) return null;

  for (let iter = 0; iter < 2; iter++) {
    const residuals = active.map(p => {
      const t = vertical ? p[1] : p[0];
      const v = vertical ? p[0] : p[1];
      return Math.abs(v - (line.m * t + line.b));
    });
    const sorted = residuals.slice().sort((a, b) => a - b);
    const mad = sorted[Math.floor(sorted.length / 2)] || 1;
    const cutoff = Math.max(3, mad * 2.2);
    const kept = active.filter((_, idx) => residuals[idx] <= cutoff);
    if (kept.length < 6) break;
    active = kept;
    const next = fitOls(active);
    if (next) line = next;
  }

  let inliers = 0;
  for (let i = 0; i < points.length; i++) {
    const t = vertical ? points[i][1] : points[i][0];
    const v = vertical ? points[i][0] : points[i][1];
    if (Math.abs(v - (line.m * t + line.b)) <= 3.5) inliers++;
  }
  return { ...line, support: inliers / points.length };
}

function intersectLines(horiz, vert) {
  // horiz: y = mh * x + bh; vert: x = mv * y + bv
  const denom = 1 - horiz.m * vert.m;
  if (Math.abs(denom) < 1e-6) return null;
  const x = (vert.m * horiz.b + vert.b) / denom;
  const y = horiz.m * x + horiz.b;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return [x, y];
}

function snapCardQuadFromRgba(rgba, width, height, cardBoxNorm, orientation, caseType, labData = null) {
  const [ymin, xmin, ymax, xmax] = cardBoxNorm;
  const bx0 = (xmin / 1000) * width;
  const by0 = (ymin / 1000) * height;
  const bx1 = (xmax / 1000) * width;
  const by1 = (ymax / 1000) * height;
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  if (bw < 24 || bh < 24) return null;

  const bandX = Math.max(6, Math.round(bw * ROI_SNAP_MARGIN_FRAC));
  const bandY = Math.max(6, Math.round(bh * ROI_SNAP_MARGIN_FRAC));
  const samples = 48;

  // Estimate background Lab/RGB mean from points outside the ROI edges.
  let bgR = 0, bgG = 0, bgB = 0, bgCnt = 0;
  const borderSamples = [];
  const stepX = Math.max(1, Math.floor(width / 32));
  const stepY = Math.max(1, Math.floor(height / 32));
  for (let x = 0; x < width; x += stepX) {
    borderSamples.push([x, Math.max(0, Math.floor(by0 - bandY - 2))]);
    borderSamples.push([x, Math.min(height - 1, Math.floor(by1 + bandY + 2))]);
  }
  for (let y = 0; y < height; y += stepY) {
    borderSamples.push([Math.max(0, Math.floor(bx0 - bandX - 2)), y]);
    borderSamples.push([Math.min(width - 1, Math.floor(bx1 + bandX + 2)), y]);
  }
  for (const [x, y] of borderSamples) {
    if (x >= bx0 - bandX && x <= bx1 + bandX && y >= by0 - bandY && y <= by1 + bandY) continue;
    if (labData) {
      const lIdx = (y * width + x) * 3;
      bgR += labData[lIdx];
      bgG += labData[lIdx + 1];
      bgB += labData[lIdx + 2];
    } else {
      const idx = (y * width + x) * 4;
      bgR += rgba[idx];
      bgG += rgba[idx + 1];
      bgB += rgba[idx + 2];
    }
    bgCnt++;
  }
  if (bgCnt > 0) { bgR /= bgCnt; bgG /= bgCnt; bgB /= bgCnt; }

  const pixelEnergy = (x, y) => {
    const cx = clamp(x, 0, width - 1);
    const cy = clamp(y, 0, height - 1);
    const idx = (cy * width + cx) * 4;
    const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    // Reject bright white specular sleeve highlights sitting outside card edge,
    // while always preserving real luminance l so adjacent samples do not see a false drop to 0.
    const isGlareStreak = l > 236 && chroma < 14;
    if (isGlareStreak) return { l, bgDist: 0, glare: true };

    let bgDist = 0;
    if (bgCnt > 0) {
      if (labData) {
        const lIdx = (cy * width + cx) * 3;
        const da = labData[lIdx + 1] - bgG;
        const db = labData[lIdx + 2] - bgB;
        const dl = (labData[lIdx] - bgR) * 0.45;
        bgDist = Math.hypot(dl, da * 1.4, db * 1.4);
      } else {
        bgDist = Math.hypot(r - bgR, g - bgG, b - bgB) * 0.5;
      }
    }
    return { l, bgDist, glare: false };
  };

  const scanStrip = (fixedCoord, innerStart, outerEnd, isHorizontalEdge) => {
    const dir = outerEnd >= innerStart ? 1 : -1;
    const steps = Math.abs(Math.round(outerEnd - innerStart));
    if (steps < 4) return null;

    let bestScore = 0;
    let bestPos = null;
    const candidates = [];

    for (let s = 1; s < steps; s++) {
      const pos = innerStart + s * dir;
      const px = isHorizontalEdge ? fixedCoord : pos;
      const py = isHorizontalEdge ? pos : fixedCoord;
      const pxIn = isHorizontalEdge ? fixedCoord : pos - dir * 2;
      const pyIn = isHorizontalEdge ? pos - dir * 2 : fixedCoord;
      const pxOut = isHorizontalEdge ? fixedCoord : pos + dir * 2;
      const pyOut = isHorizontalEdge ? pos + dir * 2 : fixedCoord;

      const cur = pixelEnergy(Math.round(px), Math.round(py));
      if (cur.glare) continue;
      const inner = pixelEnergy(Math.round(pxIn), Math.round(pyIn));
      const outer = pixelEnergy(Math.round(pxOut), Math.round(pyOut));
      if (outer.glare) continue;
      const gradL = Math.abs(inner.l - outer.l);
      // Moving inward from mat (bgDist ~ 0) onto card (bgDist > 0) produces a positive delta.
      const gradBg = Math.max(0, inner.bgDist - outer.bgDist);
      const score = gradL * 0.55 + gradBg * 1.15;
      if (score > bestScore) bestScore = score;
      candidates.push({ pos, score });
    }

    if (bestScore < 14) return null;
    // Favor the innermost continuous edge peak >= 55% of strongest peak to reject sleeve lips/outer frames.
    const threshold = bestScore * 0.55;
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].score >= threshold) {
        bestPos = candidates[i].pos;
        break;
      }
    }
    if (bestPos === null) return null;
    return isHorizontalEdge ? [fixedCoord, bestPos] : [bestPos, fixedCoord];
  };

  const topPts = [];
  const bottomPts = [];
  const leftPts = [];
  const rightPts = [];

  for (let i = 0; i < samples; i++) {
    const t = 0.1 + (0.8 * i) / (samples - 1);
    const hx = bx0 + bw * t;
    const tp = scanStrip(hx, by0 + bandY, by0 - bandY, true);
    if (tp) topPts.push(tp);
    const bp = scanStrip(hx, by1 - bandY, by1 + bandY, true);
    if (bp) bottomPts.push(bp);

    const vy = by0 + bh * t;
    const lp = scanStrip(vy, bx0 + bandX, bx0 - bandX, false);
    if (lp) leftPts.push(lp);
    const rp = scanStrip(vy, bx1 - bandX, bx1 + bandX, false);
    if (rp) rightPts.push(rp);
  }

  const topLine = fitLineRobust(topPts, false);
  const bottomLine = fitLineRobust(bottomPts, false);
  const leftLine = fitLineRobust(leftPts, true);
  const rightLine = fitLineRobust(rightPts, true);
  if (!topLine || !bottomLine || !leftLine || !rightLine) return null;

  const tl = intersectLines(topLine, leftLine);
  const tr = intersectLines(topLine, rightLine);
  const br = intersectLines(bottomLine, rightLine);
  const bl = intersectLines(bottomLine, leftLine);
  if (!tl || !tr || !br || !bl) return null;

  const rawQuad = [tl, tr, br, bl];
  const check = validateQuadGeometry(rawQuad, orientation);
  if (!check.valid) return null;

  const avgSupport = (topLine.support + bottomLine.support + leftLine.support + rightLine.support) / 4;
  const target = orientation === 'landscape' ? LANDSCAPE_ASPECT : PORTRAIT_ASPECT;
  const aspectScore = clamp(1 - Math.abs(check.aspectRatio - target) / (target * ASPECT_TOLERANCE * 1.5), 0, 1);
  let confidence = clamp(0.62 + avgSupport * 0.25 + aspectScore * 0.12, 0.55, 0.99);
  if (caseType === 'toploader' || caseType === 'magnetic-case') {
    confidence = Math.min(confidence, avgSupport > 0.72 ? 0.89 : 0.81);
  }

  return {
    quadPx: insetQuad(rawQuad, CONSERVATIVE_INSET_FRAC),
    cropConfidence: Number(confidence.toFixed(3))
  };
}

function projectSerialRectPx(serialBoxNorm, rotW, rotH, srcQuadPx, dstW, dstH, skipWarp) {
  if (!isValidBox(serialBoxNorm)) return null;
  const [ymin, xmin, ymax, xmax] = serialBoxNorm;
  if (skipWarp) {
    return clampSerialRect({
      x: (xmin / 1000) * dstW - SERIAL_PADDING_PX,
      y: (ymin / 1000) * dstH - SERIAL_PADDING_PX,
      width: ((xmax - xmin) / 1000) * dstW + SERIAL_PADDING_PX * 2,
      height: ((ymax - ymin) / 1000) * dstH + SERIAL_PADDING_PX * 2
    }, dstW, dstH);
  }

  try {
    const H = computeHomographyMatrix(srcQuadPx, [[0, 0], [dstW, 0], [dstW, dstH], [0, dstH]]);
    const corners = [
      [(xmin / 1000) * rotW, (ymin / 1000) * rotH],
      [(xmax / 1000) * rotW, (ymin / 1000) * rotH],
      [(xmax / 1000) * rotW, (ymax / 1000) * rotH],
      [(xmin / 1000) * rotW, (ymax / 1000) * rotH]
    ];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [cx, cy] of corners) {
      const mapped = applyHomographyPoint(H, cx, cy);
      if (!mapped) return null;
      minX = Math.min(minX, mapped[0]);
      minY = Math.min(minY, mapped[1]);
      maxX = Math.max(maxX, mapped[0]);
      maxY = Math.max(maxY, mapped[1]);
    }
    return clampSerialRect({
      x: minX - SERIAL_PADDING_PX,
      y: minY - SERIAL_PADDING_PX,
      width: (maxX - minX) + SERIAL_PADDING_PX * 2,
      height: (maxY - minY) + SERIAL_PADDING_PX * 2
    }, dstW, dstH);
  } catch {
    return null;
  }
}

function rgbaToOpenCvMat(cv, rgba, width, height) {
  const mat = new cv.Mat(height, width, cv.CV_8UC4);
  mat.data.set(rgba);
  return mat;
}

function runOpenCvEnhanceRgba(cv, warpedRgba, width, height, { enhance, boostSerial, serialRectPx }) {
  const tracked = [];
  const track = (obj) => { if (obj) tracked.push(obj); return obj; };

  try {
    const baseRgba = new Uint8ClampedArray(warpedRgba);
    let working = baseRgba;

    if (enhance) {
      const src = track(rgbaToOpenCvMat(cv, baseRgba, width, height));
      const rgb = track(new cv.Mat());
      const lab = track(new cv.Mat());
      const labPlanes = track(new cv.MatVector());
      const claheL = track(new cv.Mat());
      const mergedLab = track(new cv.Mat());
      const mergedRgb = track(new cv.Mat());
      const blurred = track(new cv.Mat());
      const clahe = track(new cv.CLAHE(1.4, new cv.Size(8, 8)));

      cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
      cv.split(lab, labPlanes);

      const lChan = track(labPlanes.get(0));
      // Gentle black-point floor & highlight roll-off on L before 25% CLAHE blend.
      const lBytes = new Uint8Array(lChan.data);
      const hist = new Uint32Array(256);
      const stride = lBytes.length > 400000 ? 4 : 1;
      let count = 0;
      for (let i = 0; i < lBytes.length; i += stride) { hist[lBytes[i]]++; count++; }
      let acc = 0, p2 = 0;
      const target = Math.max(1, Math.floor(count * 0.02));
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= target) { p2 = i; break; }
      }
      const blackAnchor = p2 > 6 ? Math.min(18, (p2 - 4) * 0.55) : 0;
      const invSpan = blackAnchor > 0 ? 255 / (255 - blackAnchor) : 1;

      for (let i = 0; i < lBytes.length; i++) {
        let lVal = lBytes[i];
        if (blackAnchor > 0) lVal = Math.max(0, (lVal - blackAnchor) * invSpan);
        if (lVal > 242) lVal = rollOffHighlightChannel(lVal);
        lBytes[i] = clampByte(lVal);
      }
      lChan.data.set(lBytes);
      clahe.apply(lChan, claheL);

      const claheBytes = new Uint8Array(claheL.data);
      for (let i = 0; i < lBytes.length; i++) {
        lBytes[i] = clampByte(lBytes[i] * 0.75 + claheBytes[i] * 0.25);
      }
      lChan.data.set(lBytes);
      labPlanes.set(0, lChan);
      cv.merge(labPlanes, mergedLab);
      cv.cvtColor(mergedLab, mergedRgb, cv.COLOR_Lab2RGB);

      // Thresholded unsharp mask (sigma 1.1, strength 0.45, threshold 3).
      cv.GaussianBlur(mergedRgb, blurred, new cv.Size(0, 0), 1.1);
      const rgbBytes = new Uint8Array(mergedRgb.data);
      const blurBytes = new Uint8Array(blurred.data);
      const out = new Uint8ClampedArray(width * height * 4);
      const pixels = width * height;
      for (let p = 0; p < pixels; p++) {
        const s = p * 3;
        const d = p * 4;
        for (let c = 0; c < 3; c++) {
          const diff = rgbBytes[s + c] - blurBytes[s + c];
          out[d + c] = Math.abs(diff) >= 3 ? clampByte(rgbBytes[s + c] + diff * 0.45) : rgbBytes[s + c];
        }
        out[d + 3] = baseRgba[d + 3];
      }
      working = out;
    }

    if (boostSerial && serialRectPx) {
      const rect = clampSerialRect(serialRectPx, width, height);
      if (rect) {
        const stats = measureLuminanceStats(working, width, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height, 1);
        if (stats.p95 - stats.p5 < LOW_CONTRAST_SPREAD_THRESHOLD || stats.stdDev < LOW_CONTRAST_STD_THRESHOLD) {
          const padX0 = Math.max(0, rect.x - SERIAL_FEATHER_PX);
          const padY0 = Math.max(0, rect.y - SERIAL_FEATHER_PX);
          const padX1 = Math.min(width, rect.x + rect.width + SERIAL_FEATHER_PX);
          const padY1 = Math.min(height, rect.y + rect.height + SERIAL_FEATHER_PX);
          const roiW = padX1 - padX0;
          const roiH = padY1 - padY0;

          const roiData = new Uint8ClampedArray(roiW * roiH * 4);
          for (let ry = 0; ry < roiH; ry++) {
            const srcStart = ((padY0 + ry) * width + padX0) * 4;
            roiData.set(working.subarray(srcStart, srcStart + roiW * 4), ry * roiW * 4);
          }

          const roiSrc = track(rgbaToOpenCvMat(cv, roiData, roiW, roiH));
          const roiRgb = track(new cv.Mat());
          const roiLab = track(new cv.Mat());
          const roiPlanes = track(new cv.MatVector());
          const roiClaheL = track(new cv.Mat());
          const roiMergedLab = track(new cv.Mat());
          const roiMergedRgb = track(new cv.Mat());
          const roiBlurred = track(new cv.Mat());
          const roiClahe = track(new cv.CLAHE(3.2, new cv.Size(4, 4)));

          cv.cvtColor(roiSrc, roiRgb, cv.COLOR_RGBA2RGB);
          cv.cvtColor(roiRgb, roiLab, cv.COLOR_RGB2Lab);
          cv.split(roiLab, roiPlanes);
          const rl = track(roiPlanes.get(0));
          roiClahe.apply(rl, roiClaheL);
          roiPlanes.set(0, roiClaheL);
          cv.merge(roiPlanes, roiMergedLab);
          cv.cvtColor(roiMergedLab, roiMergedRgb, cv.COLOR_Lab2RGB);
          cv.GaussianBlur(roiMergedRgb, roiBlurred, new cv.Size(0, 0), 0.9);

          const enhancedRgb = new Uint8Array(roiMergedRgb.data);
          const blurRgb = new Uint8Array(roiBlurred.data);

          for (let ry = 0; ry < roiH; ry++) {
            const py = padY0 + ry;
            for (let rx = 0; rx < roiW; rx++) {
              const px = padX0 + rx;
              const alpha = computeSerialBoostAlpha(px, py, rect, SERIAL_FEATHER_PX);
              if (alpha <= 0) continue;
              const s = (ry * roiW + rx) * 3;
              const d = (py * width + px) * 4;
              for (let c = 0; c < 3; c++) {
                const val = enhancedRgb[s + c];
                const sharp = clamp(val + (val - blurRgb[s + c]) * 0.9, 0, 255);
                working[d + c] = clampByte(working[d + c] * (1 - alpha) + sharp * alpha);
              }
            }
          }
        }
      }
    }

    return working;
  } finally {
    for (let i = tracked.length - 1; i >= 0; i--) {
      try { tracked[i].delete(); } catch {}
    }
  }
}

function runOpenCvWarpRgba(cv, rotImageData, srcQuadPx, dstW, dstH) {
  const tracked = [];
  const track = (obj) => { if (obj) tracked.push(obj); return obj; };

  try {
    const srcMat = track(rgbaToOpenCvMat(cv, rotImageData.data, rotImageData.width, rotImageData.height));
    const srcPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, [
      srcQuadPx[0][0], srcQuadPx[0][1],
      srcQuadPx[1][0], srcQuadPx[1][1],
      srcQuadPx[2][0], srcQuadPx[2][1],
      srcQuadPx[3][0], srcQuadPx[3][1]
    ]));
    const dstPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0,
      dstW, 0,
      dstW, dstH,
      0, dstH
    ]));
    const M = track(cv.getPerspectiveTransform(srcPts, dstPts));
    const dstMat = track(new cv.Mat());
    cv.warpPerspective(
      srcMat,
      dstMat,
      M,
      new cv.Size(dstW, dstH),
      cv.INTER_CUBIC,
      cv.BORDER_REPLICATE,
      new cv.Scalar()
    );
    return new Uint8ClampedArray(dstMat.data);
  } finally {
    for (let i = tracked.length - 1; i >= 0; i--) {
      try { tracked[i].delete(); } catch {}
    }
  }
}

function extractLabBytesOpenCv(cv, rotImageData) {
  const tracked = [];
  const track = (obj) => { if (obj) tracked.push(obj); return obj; };

  try {
    const src = track(rgbaToOpenCvMat(cv, rotImageData.data, rotImageData.width, rotImageData.height));
    const rgb = track(new cv.Mat());
    const lab = track(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    return new Uint8Array(lab.data);
  } finally {
    for (let i = tracked.length - 1; i >= 0; i--) {
      try { tracked[i].delete(); } catch {}
    }
  }
}

/**
 * Decide whether to skip homography warping and compute target output dimensions
 * for all 5 card scenarios without falsely treating missing cardBox as already cropped
 * or ignoring manual customQuadPx on graded slabs.
 */
export function resolveWarpMode({
  rotW,
  rotH,
  rotCardBox = null,
  orientation = 'portrait',
  caseType = 'raw',
  customQuadPx = null,
  useFullImage = false
}) {
  const hasCustomQuad = isValidPointList(customQuadPx);
  const isGradedSlab = caseType === 'graded-slab';
  const autoAlreadyCropped =
    caseType === 'already-cropped' ||
    detectAlreadyCropped(rotW, rotH, rotCardBox, orientation);

  const skipWarp = Boolean(useFullImage || (!hasCustomQuad && (isGradedSlab || autoAlreadyCropped)));

  let dstW = orientation === 'landscape' ? FULL_LANDSCAPE_W : FULL_PORTRAIT_W;
  let dstH = orientation === 'landscape' ? FULL_LANDSCAPE_H : FULL_PORTRAIT_H;
  if (isGradedSlab && skipWarp) {
    // Preserve full graded slab aspect ratio without slicing off the grading label.
    const scale = Math.min(1, 1400 / Math.max(rotW, rotH));
    dstW = Math.max(1, Math.round(rotW * scale));
    dstH = Math.max(1, Math.round(rotH * scale));
  }

  return { hasCustomQuad, isGradedSlab, autoAlreadyCropped, skipWarp, dstW, dstH };
}

/**
 * Full browser card crop, homography deskew, enhancement, serial boost, loupe & WebP encode pipeline.
 */
export async function processCardImage({ sourceCanvas, aiResult = {}, options = {} }) {
  if (!sourceCanvas) {
    throw new Error('processCardImage requires sourceCanvas');
  }

  const {
    customQuadPx = null,
    rotationOverride = null,
    useFullImage = false,
    enhance = true,
    boostSerial = true,
    serialBoxOverrideNorm = null
  } = options || {};

  const rotationDegrees = normalizeRotationDegrees(
    typeof rotationOverride === 'number' ? rotationOverride : (aiResult?.rotationDegrees ?? 0)
  );
  const rotatedCanvas = rotateCanvasCW(sourceCanvas, rotationDegrees);
  const rotW = rotatedCanvas.width;
  const rotH = rotatedCanvas.height;

  const orientation = aiResult?.orientation === 'landscape' ? 'landscape' : 'portrait';
  const caseType = aiResult?.caseType || 'raw';
  const rotCardBox = transformNormalizedBox(aiResult?.cardBox, rotationDegrees);
  const rotCardQuad = transformNormalizedQuad(aiResult?.cardQuad, rotationDegrees);
  const serialBoxNorm = isValidBox(serialBoxOverrideNorm)
    ? serialBoxOverrideNorm
    : transformNormalizedBox(aiResult?.serialBox, rotationDegrees);

  const { hasCustomQuad, isGradedSlab, skipWarp, dstW, dstH } = resolveWarpMode({
    rotW,
    rotH,
    rotCardBox,
    orientation,
    caseType,
    customQuadPx,
    useFullImage
  });

  const rotCtx = rotatedCanvas.getContext('2d');
  const rotImageData = rotCtx.getImageData(0, 0, rotW, rotH);

  const cv = getReadyOpenCv();
  let engineUsed = 'pure-js';
  let finalQuadPx = [[0, 0], [rotW, 0], [rotW, rotH], [0, rotH]];
  let cropConfidence = 0.96;

  if (skipWarp) {
    finalQuadPx = [[0, 0], [rotW, 0], [rotW, rotH], [0, rotH]];
    cropConfidence = isGradedSlab ? 0.5 : 0.96;
  } else if (hasCustomQuad) {
    finalQuadPx = cloneQuad(customQuadPx);
    cropConfidence = 1.0;
  } else if (rotCardBox) {
    let labData = null;
    if (cv) {
      try {
        labData = extractLabBytesOpenCv(cv, rotImageData);
      } catch {
        labData = null;
      }
    }
    const snapped = snapCardQuadFromRgba(rotImageData.data, rotW, rotH, rotCardBox, orientation, caseType, labData);
    if (snapped) {
      finalQuadPx = snapped.quadPx;
      cropConfidence = snapped.cropConfidence;
    } else if (rotCardQuad) {
      const quadPx = normQuadToQuadPx(rotCardQuad, rotW, rotH);
      finalQuadPx = quadPx;
      cropConfidence = validateQuadGeometry(quadPx, orientation).valid ? 0.78 : 0.65;
    } else {
      finalQuadPx = normBoxToQuadPx(rotCardBox, rotW, rotH);
      cropConfidence = 0.65;
    }
  } else if (rotCardQuad) {
    finalQuadPx = normQuadToQuadPx(rotCardQuad, rotW, rotH);
    cropConfidence = 0.7;
  } else {
    finalQuadPx = [[0, 0], [rotW, 0], [rotW, rotH], [0, rotH]];
    cropConfidence = 0.5;
  }

  let unenhancedRgba;
  if (skipWarp) {
    const tmpCanvas = createCanvas(dstW, dstH);
    const tCtx = tmpCanvas.getContext('2d');
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    tCtx.drawImage(rotatedCanvas, 0, 0, dstW, dstH);
    unenhancedRgba = new Uint8ClampedArray(tCtx.getImageData(0, 0, dstW, dstH).data);
    tmpCanvas.width = 0;
    tmpCanvas.height = 0;
    engineUsed = cv ? 'opencv' : 'pure-js';
  } else if (cv) {
    try {
      unenhancedRgba = runOpenCvWarpRgba(cv, rotImageData, finalQuadPx, dstW, dstH);
      engineUsed = 'opencv';
    } catch {
      unenhancedRgba = warpRgbaPureJs(rotImageData.data, rotW, rotH, finalQuadPx, dstW, dstH);
      engineUsed = 'pure-js';
    }
  } else {
    unenhancedRgba = warpRgbaPureJs(rotImageData.data, rotW, rotH, finalQuadPx, dstW, dstH);
    engineUsed = 'pure-js';
  }

  const serialRectPx = projectSerialRectPx(serialBoxNorm, rotW, rotH, finalQuadPx, dstW, dstH, skipWarp);

  const beforeCanvas = createCanvas(dstW, dstH);
  beforeCanvas.getContext('2d').putImageData(new ImageData(unenhancedRgba, dstW, dstH), 0, 0);

  let finalRgba = unenhancedRgba;
  if (enhance || (boostSerial && serialRectPx)) {
    if (cv && engineUsed === 'opencv') {
      try {
        finalRgba = runOpenCvEnhanceRgba(cv, unenhancedRgba, dstW, dstH, { enhance, boostSerial, serialRectPx });
      } catch {
        finalRgba = applyPureJsEnhancement(unenhancedRgba, dstW, dstH, { enhance, boostSerial, serialRectPx });
        engineUsed = 'pure-js';
      }
    } else {
      finalRgba = applyPureJsEnhancement(unenhancedRgba, dstW, dstH, { enhance, boostSerial, serialRectPx });
    }
  }

  const fullCanvas = createCanvas(dstW, dstH);
  fullCanvas.getContext('2d').putImageData(new ImageData(finalRgba, dstW, dstH), 0, 0);

  const thumbScale = Math.min(1, THUMB_MAX_DIM / Math.max(dstW, dstH));
  const thumbW = Math.max(1, Math.round(dstW * thumbScale));
  const thumbH = Math.max(1, Math.round(dstH * thumbScale));
  const thumbCanvas = createCanvas(thumbW, thumbH);
  const thumbCtx = thumbCanvas.getContext('2d');
  thumbCtx.imageSmoothingEnabled = true;
  thumbCtx.imageSmoothingQuality = 'high';
  thumbCtx.drawImage(fullCanvas, 0, 0, thumbW, thumbH);

  const fullEncoded = await encodeCanvasWithWebpFallback(fullCanvas, FULL_QUALITY);
  const thumbEncoded = await encodeCanvasWithWebpFallback(thumbCanvas, THUMB_QUALITY);
  const dHash = computeDHashFromRgba(finalRgba, dstW, dstH);

  const serialLoupeBeforeUrl = serialRectPx ? encodeLoupeDataUrl(beforeCanvas, serialRectPx, 3) : null;
  const serialLoupeAfterUrl = serialRectPx ? encodeLoupeDataUrl(fullCanvas, serialRectPx, 3) : null;

  beforeCanvas.width = 0;
  beforeCanvas.height = 0;
  if (rotatedCanvas && rotatedCanvas !== sourceCanvas) {
    rotatedCanvas.width = 0;
    rotatedCanvas.height = 0;
  }

  return {
    fullCanvas,
    thumbCanvas,
    fullBlob: fullEncoded.blob,
    thumbBlob: thumbEncoded.blob,
    fullExt: fullEncoded.ext,
    dHash,
    quadPx: cloneQuad(finalQuadPx),
    serialRectPx,
    cropConfidence,
    engineUsed,
    serialLoupeBeforeUrl,
    serialLoupeAfterUrl
  };
}

/**
 * Mount interactive 4-corner crop editor canvas with outside dim mask, draggable corner handles,
 * optional serial region indicator, and 3x magnifying cursor loupe while dragging.
 */
export function mountCropEditorCanvas({ canvas, sourceCanvas, initialQuadPx, serialBoxNorm = null, onQuadChange }) {
  if (!canvas || !sourceCanvas) {
    throw new Error('mountCropEditorCanvas requires canvas and sourceCanvas');
  }

  const ctx = canvas.getContext('2d');
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  const defaultQuad = isValidPointList(initialQuadPx)
    ? cloneQuad(initialQuadPx)
    : [[0, 0], [sw, 0], [sw, sh], [0, sh]];

  let quadPx = cloneQuad(defaultQuad);
  let activeHandle = -1;
  let pointerPos = null;
  let destroyed = false;

  const getTransform = () => {
    const cw = canvas.width || 1;
    const ch = canvas.height || 1;
    const scale = Math.min(cw / sw, ch / sh);
    const drawW = sw * scale;
    const drawH = sh * scale;
    const offsetX = (cw - drawW) / 2;
    const offsetY = (ch - drawH) / 2;
    return { cw, ch, scale, drawW, drawH, offsetX, offsetY };
  };

  const srcToCanvas = (pt, tf) => [tf.offsetX + pt[0] * tf.scale, tf.offsetY + pt[1] * tf.scale];
  const canvasToSrc = (cx, cy, tf) => [
    clamp((cx - tf.offsetX) / tf.scale, 0, sw),
    clamp((cy - tf.offsetY) / tf.scale, 0, sh)
  ];

  const getCanvasPointer = (ev) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return [(ev.clientX - rect.left) * scaleX, (ev.clientY - rect.top) * scaleY];
  };

  const draw = () => {
    if (destroyed) return;
    const tf = getTransform();
    ctx.clearRect(0, 0, tf.cw, tf.ch);
    ctx.fillStyle = '#0e1118';
    ctx.fillRect(0, 0, tf.cw, tf.ch);
    ctx.drawImage(sourceCanvas, tf.offsetX, tf.offsetY, tf.drawW, tf.drawH);

    const pts = quadPx.map(p => srcToCanvas(p, tf));

    // Semi-transparent mask outside the active quad.
    ctx.save();
    ctx.beginPath();
    ctx.rect(tf.offsetX, tf.offsetY, tf.drawW, tf.drawH);
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.lineTo(pts[3][0], pts[3][1]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(8, 10, 16, 0.58)';
    ctx.fill('evenodd');
    ctx.restore();

    // Optional serialBox overlay hint.
    if (isValidBox(serialBoxNorm)) {
      const [sy0, sx0, sy1, sx1] = serialBoxNorm;
      const p0 = srcToCanvas([(sx0 / 1000) * sw, (sy0 / 1000) * sh], tf);
      const p1 = srcToCanvas([(sx1 / 1000) * sw, (sy1 / 1000) * sh], tf);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 2;
      ctx.strokeRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
      ctx.restore();
    }

    // Crisp quad outline.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.strokeStyle = '#38e8ff';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();

    // 4 draggable corner handles.
    const labels = ['TL', 'TR', 'BR', 'BL'];
    for (let i = 0; i < 4; i++) {
      const [hx, hy] = pts[i];
      const isActive = i === activeHandle;
      ctx.save();
      ctx.beginPath();
      ctx.arc(hx, hy, isActive ? 11 : 9, 0, Math.PI * 2);
      ctx.fillStyle = isActive ? '#ffd166' : '#38e8ff';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0d1017';
      ctx.stroke();
      ctx.fillStyle = '#0d1017';
      ctx.font = 'bold 8px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labels[i], hx, hy);
      ctx.restore();
    }

    // Magnified 3x cursor loupe while actively dragging a corner.
    if (activeHandle >= 0 && pointerPos) {
      const srcPt = quadPx[activeHandle];
      const loupeR = 48;
      const zoom = 3;
      const sampleR = loupeR / (zoom * tf.scale);
      const lx = clamp(pointerPos[0], loupeR + 8, tf.cw - loupeR - 8);
      const ly = pointerPos[1] - loupeR - 26 > 8
        ? pointerPos[1] - loupeR - 26
        : Math.min(tf.ch - loupeR - 8, pointerPos[1] + loupeR + 26);

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#0e1118';
      ctx.fillRect(lx - loupeR, ly - loupeR, loupeR * 2, loupeR * 2);
      ctx.drawImage(
        sourceCanvas,
        srcPt[0] - sampleR,
        srcPt[1] - sampleR,
        sampleR * 2,
        sampleR * 2,
        lx - loupeR,
        ly - loupeR,
        loupeR * 2,
        loupeR * 2
      );
      ctx.strokeStyle = 'rgba(56, 232, 255, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(lx - 12, ly);
      ctx.lineTo(lx + 12, ly);
      ctx.moveTo(lx, ly - 12);
      ctx.lineTo(lx, ly + 12);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();
    }
  };

  const emitChange = () => {
    if (typeof onQuadChange === 'function') {
      onQuadChange(cloneQuad(quadPx));
    }
  };

  const handlePointerDown = (ev) => {
    if (destroyed) return;
    const [cx, cy] = getCanvasPointer(ev);
    const tf = getTransform();
    let closest = -1;
    let minDist = 28;
    for (let i = 0; i < 4; i++) {
      const [hx, hy] = srcToCanvas(quadPx[i], tf);
      const d = Math.hypot(cx - hx, cy - hy);
      if (d < minDist) {
        minDist = d;
        closest = i;
      }
    }
    if (closest >= 0) {
      activeHandle = closest;
      pointerPos = [cx, cy];
      try { canvas.setPointerCapture(ev.pointerId); } catch {}
      ev.preventDefault();
      draw();
    }
  };

  const handlePointerMove = (ev) => {
    if (destroyed || activeHandle < 0) return;
    const [cx, cy] = getCanvasPointer(ev);
    const tf = getTransform();
    pointerPos = [cx, cy];
    quadPx[activeHandle] = canvasToSrc(cx, cy, tf);
    ev.preventDefault();
    draw();
    emitChange();
  };

  const handlePointerEnd = (ev) => {
    if (destroyed || activeHandle < 0) return;
    try { canvas.releasePointerCapture(ev.pointerId); } catch {}
    activeHandle = -1;
    pointerPos = null;
    draw();
    emitChange();
  };

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerEnd);
  canvas.addEventListener('pointercancel', handlePointerEnd);

  draw();

  return {
    setQuad(nextQuadPx) {
      if (destroyed || !isValidPointList(nextQuadPx)) return;
      quadPx = cloneQuad(nextQuadPx);
      draw();
    },
    reset() {
      if (destroyed) return;
      quadPx = cloneQuad(defaultQuad);
      draw();
      emitChange();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerEnd);
      canvas.removeEventListener('pointercancel', handlePointerEnd);
    }
  };
}
