// Visual matching: recognises a cover by comparing a new photo with the photos and covers
// already saved on your items. Uses ORB feature matching (jsfeat library), so it copes with
// tilt, glare, different sizes and backgrounds, and runs fully on the device (works offline).

let jsfeatReady;
function loadJsfeat() {
  if (!jsfeatReady) jsfeatReady = new Promise((ok, bad) => {
    if (window.jsfeat) return ok();
    const s = document.createElement('script');
    s.src = 'jsfeat.min.js'; s.onload = ok; s.onerror = () => { jsfeatReady = null; bad(new Error('Could not load jsfeat')); };
    document.head.appendChild(s);
  });
  return jsfeatReady;
}

export const FEATURE_VERSION = 1;
const MAX_SIDE = 640;          // images are reduced to this size before analysis
const LEVELS = [1, 0.75, 0.55, 0.4]; // several sizes, so a cover can be matched near or far away
const PER_LEVEL = { query: 260, ref: 150 }; // strongest corners kept per size

// Orientation of a corner (intensity centroid), needed so matching works when the photo is rotated.
const U_MAX = (() => { const r = 15, u = new Int32Array(r + 1); const vmax = Math.floor(r * Math.SQRT1_2 + 1), vmin = Math.ceil(r * Math.SQRT1_2);
  for (let v = 0; v <= vmax; v++) u[v] = Math.round(Math.sqrt(r * r - v * v));
  for (let v = r, v0 = 0; v >= vmin; v--) { while (u[v0] === u[v0 + 1]) v0++; u[v] = v0; v0++; } return u; })();
function icAngle(img, px, py) {
  const half = 15, step = img.cols, d = img.data, center = py * step + px;
  let m01 = 0, m10 = 0;
  for (let u = -half; u <= half; u++) m10 += u * d[center + u];
  for (let v = 1; v <= half; v++) {
    let vsum = 0; const dx = U_MAX[v];
    for (let u = -dx; u <= dx; u++) {
      const a = d[center + u + v * step], b = d[center + u - v * step];
      vsum += a - b; m10 += u * (a + b);
    }
    m01 += v * vsum;
  }
  return Math.atan2(m01, m10);
}

function grayFrom(source) {
  const J = window.jsfeat;
  const w0 = source.naturalWidth || source.videoWidth || source.width, h0 = source.naturalHeight || source.videoHeight || source.height;
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(32, Math.round(w0 * s)); c.height = Math.max(32, Math.round(h0 * s));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, c.width, c.height);
  const img = new J.matrix_t(c.width, c.height, J.U8_t | J.C1_t);
  J.imgproc.grayscale(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, img);
  J.imgproc.equalize_histogram(img, img); // evens out light and dark photos
  return img;
}

// Corner slots for the detector, made once and reused (making them for every picture was slow).
// A corner must be stronger than all 8 neighbours, so at most a quarter of the pixels can be one.
const pool = [];
function cornerPool(J, w, h) {
  const need = ((w + 1) >> 1) * ((h + 1) >> 1);
  while (pool.length < need) pool.push(new J.keypoint_t(0, 0, 0, 0, -1));
  return pool;
}

/** Extract features from an image/canvas. Returns { v, n, desc: Uint8Array, pts: Float32Array } */
export async function extractFeatures(source, kind = 'ref') {
  const perLevel = PER_LEVEL[kind] || PER_LEVEL.ref;
  await loadJsfeat();
  const J = window.jsfeat;
  const base = grayFrom(source);
  const descAll = [], ptsAll = [];
  for (const f of LEVELS) {
    const w = Math.round(base.cols * f), h = Math.round(base.rows * f);
    if (w < 64 || h < 64) continue;
    const lvl = new J.matrix_t(w, h, J.U8_t | J.C1_t);
    if (f === 1) base.copy_to(lvl); else J.imgproc.resample(base, lvl, w, h);
    const blur = new J.matrix_t(w, h, J.U8_t | J.C1_t);
    J.imgproc.gaussian_blur(lvl, blur, 5, 0);
    const corners = cornerPool(J, w, h);
    J.yape06.laplacian_threshold = 30; J.yape06.min_eigen_value_threshold = 25;
    let count = J.yape06.detect(lvl, corners, 17);
    const found = corners.slice(0, count).sort((a, b) => b.score - a.score).slice(0, perLevel);
    count = found.length;
    if (!count) continue;
    for (const k of found) k.angle = icAngle(lvl, k.x, k.y);
    const desc = new J.matrix_t(32, count, J.U8_t | J.C1_t);
    J.orb.describe(blur, found, count, desc);
    descAll.push(desc.data.slice(0, count * 32));
    for (const k of found) ptsAll.push(k.x / f, k.y / f);
  }
  const n = ptsAll.length / 2;
  const desc = new Uint8Array(n * 32); let o = 0;
  for (const d of descAll) { desc.set(d, o); o += d.length; }
  return { v: FEATURE_VERSION, n, desc, pts: new Float32Array(ptsAll) };
}
export const featuresUpToDate = f => f && f.v === FEATURE_VERSION;

let kernel;
const homographyKernel = () => (kernel ||= new window.jsfeat.motion_model.homography2d());

// Each corner's description is 32 bytes; they are compared 4 bytes at a time (8 numbers),
// counting the bits that differ. Same answers as byte by byte, several times faster.
const wordViews = new WeakMap();
function words(desc) {
  let w = wordViews.get(desc);
  if (!w) {
    w = desc.byteOffset % 4 ? new Uint32Array(desc.slice().buffer) : new Uint32Array(desc.buffer, desc.byteOffset, desc.length >> 2);
    wordViews.set(desc, w);
  }
  return w;
}

// Closest and second-closest reference corner for one corner of the photo (results in nnBest / nnSecond / nnJ).
// Corners 80 or more bits apart never count as a match (the tests below need under 60-64, or under
// 75-80% of the second best), so the search gives up on those early. The answers are the same.
const FAR = 80;
let nnBest = FAR, nnSecond = FAR, nnJ = -1;
function nearest(qw, qo, rw, rn) {
  let best = FAR, second = FAR, bestJ = -1;
  for (let j = 0, ro = 0; j < rn; j++, ro += 8) {
    let dist = 0;
    for (let k = 0; k < 8; k++) {
      let v = qw[qo + k] ^ rw[ro + k];
      v -= (v >>> 1) & 0x55555555;
      v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
      dist += Math.imul((v + (v >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24;
      if (dist >= second) break; // can't be one of the two closest any more
    }
    if (dist < best) { second = best; best = dist; bestJ = j; } else if (dist < second) second = dist;
  }
  nnBest = best; nnSecond = second; nnJ = bestJ;
}

// Pairs of points that look alike in the photo and the reference.
function pairs(query, ref) {
  const qw = words(query.desc), rw = words(ref.desc);
  const from = [], to = [];
  const usedRef = new Map();
  for (let i = 0; i < query.n; i++) {
    nearest(qw, i * 8, rw, ref.n);
    const best = nnBest, bestJ = nnJ;
    if (bestJ >= 0 && best < 64 && best < 0.8 * nnSecond) {
      const prev = usedRef.get(bestJ);
      if (prev !== undefined && prev.d <= best) continue;
      usedRef.set(bestJ, { d: best, i: from.length });
      from.push({ x: query.pts[i * 2], y: query.pts[i * 2 + 1] });
      to.push({ x: ref.pts[bestJ * 2], y: ref.pts[bestJ * 2 + 1] });
    }
  }
  return { from, to };
}

// How many of those pairs agree on one consistent placement of the cover (the rest are chance look-alikes).
function consistent({ from, to }) {
  const J = window.jsfeat;
  const count = from.length;
  if (count < 8) return 0;
  const model = new J.matrix_t(3, 3, J.F32_t | J.C1_t);
  const mask = new J.matrix_t(count, 1, J.U8_t | J.C1_t);
  const params = new J.ransac_params_t(4, 4, 0.5, 0.995);
  const ok = J.motion_estimator.ransac(params, homographyKernel(), from, to, count, model, mask, 1000);
  if (!ok) return 0;
  let inliers = 0; for (let i = 0; i < count; i++) inliers += mask.data[i];
  return inliers;
}

/** Number of consistent matching points between a query and a reference (0 = no match). */
export function matchScore(query, ref) {
  if (!query.n || !ref.n) return 0;
  return consistent(pairs(query, ref));
}

// Quick first pass: how many of a small sample of the photo's points have a clear partner.
function quickScore(qd, idx, ref) {
  const qw = words(qd), rw = words(ref.desc);
  let good = 0;
  for (const i of idx) {
    nearest(qw, i * 8, rw, ref.n);
    if (nnBest < 60 && nnBest < 0.75 * nnSecond) good++;
  }
  return good;
}

export const STRONG = 25;   // matching points needed to say "this is it"
export const POSSIBLE = 14; // matching points for "possibly"

/**
 * Compare a photo with many stored references. refs: [{ key, f }]. Returns [{ key, score }] best first.
 * onProgress(done, total) is called during the quick pass.
 */
export async function findMatches(query, refs, onProgress) {
  await loadJsfeat();
  // ~120 of the photo's points are enough to pick the likely covers (tested: same results as 180, half the time).
  const sample = []; const step = Math.max(1, Math.floor(query.n / 120));
  for (let i = 0; i < query.n; i += step) sample.push(i);
  const quick = [];
  for (let r = 0; r < refs.length; r++) {
    quick.push({ r, q: quickScore(query.desc, sample, refs[r].f) });
    if (r % 20 === 19) { onProgress?.(r + 1, refs.length); await new Promise(res => setTimeout(res)); }
  }
  quick.sort((a, b) => b.q - a.q);
  const shortlist = quick.slice(0, 8).filter(x => x.q >= 3);
  // The final check involves some randomness, so a borderline result is checked again
  // (the look-alike pairs are found once; only the placement check is repeated).
  const confirmed = r => {
    if (!query.n || !refs[r].f.n) return 0;
    const p = pairs(query, refs[r].f);
    let best = 0;
    for (let t = 0; t < 3 && best < STRONG; t++) best = Math.max(best, consistent(p));
    return best;
  };
  return shortlist.map(({ r }) => ({ key: refs[r].key, score: confirmed(r) }))
    .filter(x => x.score >= POSSIBLE).sort((a, b) => b.score - a.score);
}
