// Visual matching: recognises a cover by comparing a new photo with the photos and covers
// already saved on your items. Uses ORB feature matching (jsfeat library), so it copes with
// tilt, glare, different sizes and backgrounds, and runs fully on the device (works offline).

// The same code also runs in a background thread (fingerprint-worker.js), where there is no page:
// it uses `globalThis` instead of `window`, and an off-screen canvas.
let jsfeatReady;
function loadJsfeat() {
  if (!jsfeatReady) jsfeatReady = new Promise((ok, bad) => {
    if (globalThis.jsfeat) return ok();
    const s = document.createElement('script');
    s.src = 'jsfeat.min.js'; s.onload = ok; s.onerror = () => { jsfeatReady = null; bad(new Error('Could not load jsfeat')); };
    document.head.appendChild(s);
  });
  return jsfeatReady;
}

// v2 adds the quick part (q) to each fingerprint.
export const FEATURE_VERSION = 2;
const MAX_SIDE = 640;          // images are reduced to this size before analysis
const LEVELS = [1, 0.75, 0.55, 0.4]; // several sizes, so a cover can be matched near or far away
const PER_LEVEL = { query: 260, ref: 150 }; // strongest corners kept per size
const QUICK_PER_LEVEL = 16;    // the strongest of those, kept apart to find the likely covers quickly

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
  const J = globalThis.jsfeat;
  const w0 = source.naturalWidth || source.videoWidth || source.width, h0 = source.naturalHeight || source.videoHeight || source.height;
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const w = Math.max(32, Math.round(w0 * s)), h = Math.max(32, Math.round(h0 * s));
  const c = typeof document === 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
  c.width = w; c.height = h;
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

/**
 * Extract features from an image/canvas/bitmap.
 * Returns { v, n, desc: Uint8Array, pts: Float32Array, q: Uint8Array } (q: the quick part, a copy of
 * the strongest descriptions of each size).
 */
export async function extractFeatures(source, kind = 'ref') {
  const perLevel = PER_LEVEL[kind] || PER_LEVEL.ref;
  await loadJsfeat();
  const J = globalThis.jsfeat;
  const base = grayFrom(source);
  const descAll = [], ptsAll = [], quick = [];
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
    quick.push(desc.data.slice(0, Math.min(count, QUICK_PER_LEVEL) * 32));
    for (const k of found) ptsAll.push(k.x / f, k.y / f);
  }
  const n = ptsAll.length / 2;
  const join = parts => { const out = new Uint8Array(parts.reduce((s, d) => s + d.length, 0)); let o = 0; for (const d of parts) { out.set(d, o); o += d.length; } return out; };
  return { v: FEATURE_VERSION, n, desc: join(descAll), pts: new Float32Array(ptsAll), q: join(quick) };
}
export const featuresUpToDate = f => f && f.v === FEATURE_VERSION;

let kernel;
const homographyKernel = () => (kernel ||= new globalThis.jsfeat.motion_model.homography2d());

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
  const J = globalThis.jsfeat;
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
// With more pictures than QUICK_FROM, a quick look at every one picks the CANDIDATES likeliest, and only
// those are looked at properly. With fewer, all of them are (the same as before there was a quick look).
const QUICK_FROM = 600;
const CANDIDATES = 200;

// The quick look. Each point's description (256 bits) is cut into 16 pieces of 16 bits. The same spot of
// a cover, seen in two pictures, nearly always has at least one piece that is alike or differs in just
// one bit, and unrelated spots rarely do. So the photo's points are listed once by each piece (and each
// one-bit change of it), and each stored point is only compared with the few photo points found there.
// The photo points listed under a piece value ("slot") are side by side in `points`, from start[slot] to
// start[slot + 1] (kept like this, the quick look takes about half the time of separate little lists).
function pieceIndex(query) {
  const n = query.n, d = query.desc;
  const start = new Int32Array((16 << 16) + 1), points = new Int32Array(n * 16 * 17);
  const eachSlot = fn => {
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 16; c++) {
        const o = i * 32 + c * 2, v = d[o] | (d[o + 1] << 8);
        fn(i, (c << 16) | v);
        for (let b = 0; b < 16; b++) fn(i, (c << 16) | (v ^ (1 << b)));
      }
    }
  };
  eachSlot((i, slot) => { start[slot + 1]++; }); // count, then turn the counts into places
  for (let s = 1; s < start.length; s++) start[s] += start[s - 1];
  const fill = start.slice(0, -1);
  eachSlot((i, slot) => { points[fill[slot]++] = i; });
  return { start, points, qw: words(query.desc), seen: new Int32Array(n).fill(-1), stamp: 0 };
}

// Number of bits set in a 32-bit number.
const bits = v => {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24;
};

// How many of a picture's strongest points (its quick part, q) have a clear partner in the photo: a
// close one, clearly closer than the next closest (covers share look-alike details such as lettering,
// so "has a close partner" alone says little; tested on real covers).
function quickLook(ix, q) {
  const rn = q.length >> 5;
  if (!rn) return 0;
  const rw = q.byteOffset % 4 ? new Uint32Array(q.slice().buffer) : new Uint32Array(q.buffer, q.byteOffset, q.length >> 2);
  const { start, points, qw, seen } = ix;
  let good = 0;
  for (let j = 0, ro = 0; j < rn; j++, ro += 8) {
    const stamp = ++ix.stamp;
    let best = FAR, second = FAR;
    const r0 = rw[ro], r1 = rw[ro + 1], r2 = rw[ro + 2], r3 = rw[ro + 3], r4 = rw[ro + 4], r5 = rw[ro + 5], r6 = rw[ro + 6], r7 = rw[ro + 7];
    for (let c = 0; c < 16; c++) {
      const o = j * 32 + c * 2, slot = (c << 16) | q[o] | (q[o + 1] << 8);
      for (let e = start[slot], end = start[slot + 1]; e < end; e++) {
        const i = points[e];
        if (seen[i] === stamp) continue;
        seen[i] = stamp;
        // Bits that differ, 64 at a time, stopping once it can't be one of the two closest.
        const qo = i * 8;
        let dist = bits(qw[qo] ^ r0) + bits(qw[qo + 1] ^ r1);
        if (dist < second) dist += bits(qw[qo + 2] ^ r2) + bits(qw[qo + 3] ^ r3);
        if (dist < second) dist += bits(qw[qo + 4] ^ r4) + bits(qw[qo + 5] ^ r5);
        if (dist < second) dist += bits(qw[qo + 6] ^ r6) + bits(qw[qo + 7] ^ r7);
        if (dist < best) { second = best; best = dist; } else if (dist < second) second = dist;
      }
    }
    if (best < 60 && best < 0.75 * second) good++;
  }
  return good;
}

// On the page, a long comparison stops for a moment every 15 ms, so the page (and its progress bar) never
// freezes. In the background thread it needn't stop: it only says how far it is, now and then.
const onPage = typeof document !== 'undefined';
function slicer(report, ms = onPage ? 15 : 100) {
  let t = performance.now();
  return done => {
    if (performance.now() - t < ms) return null;
    report?.(done);
    t = performance.now();
    if (!onPage) return null;
    const pause = globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise(r => setTimeout(r));
    return pause.then(() => { t = performance.now(); });
  };
}

/**
 * Compare a photo with the fingerprints of your pictures, without ever holding them all in memory.
 * src.total: about how many there are; src.each(fn): calls fn with the quick records, a few hundred
 * at a time; src.use(rec): whether a quick record belongs to a picture still on an item;
 * src.full(keys): the full fingerprints for those keys (a Map).
 * Returns [{ key, item, score }] best first. onProgress(share done, 0 to 1).
 */
export async function findMatches(query, src, onProgress) {
  await loadJsfeat();
  // ~120 of the photo's points are enough to pick the likely covers (tested: same results as 180, half the time).
  const sample = []; const step = Math.max(1, Math.floor(query.n / 120));
  for (let i = 0; i < query.n; i += step) sample.push(i);
  const tick = slicer(onProgress);
  const big = src.total > QUICK_FROM;
  const share = big ? 0.6 : 0.05;
  const ix = big && pieceIndex(query);

  // 1. The quick look, using only the strongest points of each picture.
  const cands = [];
  let seen = 0;
  await src.each(async recs => {
    for (const rec of recs) {
      seen++;
      if (!src.use(rec)) continue;
      cands.push({ key: rec.key, item: rec.item, a: big && rec.q ? quickLook(ix, rec.q) : 0 });
      const p = tick(share * Math.min(1, seen / (src.total || 1)));
      if (p) await p;
    }
  });
  if (big) cands.sort((x, y) => y.a - x.a);
  const pick = big ? cands.slice(0, CANDIDATES) : cands;

  // 2. The likeliest ones with all their points, read a hundred at a time; the best 8 are kept.
  const top = [];
  for (let i = 0; i < pick.length; i += 100) {
    const part = pick.slice(i, i + 100);
    const full = await src.full(part.map(c => c.key));
    for (let k = 0; k < part.length; k++) {
      const f = full.get(part[k].key);
      if (f?.n) {
        const q = quickScore(query.desc, sample, f);
        if (q >= 3 && (top.length < 8 || q > top[top.length - 1].q)) {
          top.push({ ...part[k], q, f });
          top.sort((x, y) => y.q - x.q);
          if (top.length > 8) top.pop();
        }
      }
      const p = tick(share + (1 - share) * (i + k + 1) / pick.length);
      if (p) await p;
    }
  }

  // 3. The final check involves some randomness, so a borderline result is checked again
  // (the look-alike pairs are found once; only the placement check is repeated).
  const confirmed = f => {
    if (!query.n || !f.n) return 0;
    const p = pairs(query, f);
    let best = 0;
    for (let t = 0; t < 3 && best < STRONG; t++) best = Math.max(best, consistent(p));
    return best;
  };
  const out = [];
  for (const t of top) {
    out.push({ key: t.key, item: t.item, score: confirmed(t.f) });
    if (onPage) await new Promise(r => setTimeout(r)); // a moment for the page between these heavier checks
  }
  return out.filter(x => x.score >= POSSIBLE).sort((a, b) => b.score - a.score);
}
