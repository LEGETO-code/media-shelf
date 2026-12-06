// Photo adjuster: crop (drag the corners or edges), rotate, brightness and contrast.
// Opens full screen; resolves with the adjusted canvas, or null when cancelled.

const $ = s => document.querySelector(s);
const MIN = 0.08;     // smallest crop, as a share of the photo's width / height
const OUT_MAX = 1800; // longest side of the result (the app shrinks it further when saving)

let session = null; // the photo being adjusted right now

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function rotate(src, quarterTurns) {
  const t = ((quarterTurns % 4) + 4) % 4;
  if (!t) return src;
  const c = document.createElement('canvas');
  c.width = t % 2 ? src.height : src.width;
  c.height = t % 2 ? src.width : src.height;
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate(t * Math.PI / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

// Brightness then contrast, the same way the preview (CSS filters) shows it.
function adjustPixels(canvas, bright, contrast) {
  if (!bright && !contrast) return;
  const b = 1 + bright / 100, k = 1 + contrast / 100;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = ((v * b) / 255 - 0.5) * k * 255 + 127.5;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  ctx.putImageData(img, 0, 0);
}

function layout() {
  const s = session; if (!s) return;
  const stage = $('#editStage'), canvas = $('#editCanvas');
  const pad = 20;
  const sw = stage.clientWidth - pad * 2, sh = stage.clientHeight - pad * 2;
  const r = s.rotated;
  const scale = Math.min(sw / r.width, sh / r.height);
  s.dispW = Math.max(1, Math.round(r.width * scale));
  s.dispH = Math.max(1, Math.round(r.height * scale));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(s.dispW * dpr); canvas.height = Math.round(s.dispH * dpr);
  canvas.style.width = s.dispW + 'px'; canvas.style.height = s.dispH + 'px';
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(r, 0, 0, canvas.width, canvas.height);
  s.left = Math.round((stage.clientWidth - s.dispW) / 2);
  s.top = Math.round((stage.clientHeight - s.dispH) / 2);
  canvas.style.left = s.left + 'px'; canvas.style.top = s.top + 'px';
  placeBox();
  preview();
}

function placeBox() {
  const s = session, box = $('#cropBox');
  box.style.left = s.left + s.crop.x * s.dispW + 'px';
  box.style.top = s.top + s.crop.y * s.dispH + 'px';
  box.style.width = s.crop.w * s.dispW + 'px';
  box.style.height = s.crop.h * s.dispH + 'px';
}

function preview() {
  const { bright, contrast } = session;
  $('#editCanvas').style.filter = bright || contrast ? `brightness(${1 + bright / 100}) contrast(${1 + contrast / 100})` : '';
  $('#editBrightVal').textContent = bright > 0 ? `+${bright}` : bright;
  $('#editContrastVal').textContent = contrast > 0 ? `+${contrast}` : contrast;
}

function setTurns(turns) {
  const s = session;
  const diff = ((turns - s.turns) % 4 + 4) % 4;
  // Turn the crop frame with the photo.
  for (let i = 0; i < diff; i++) { const { x, y, w, h } = s.crop; s.crop = { x: 1 - y - h, y: x, w: h, h: w }; }
  s.turns = ((turns % 4) + 4) % 4;
  s.rotated = rotate(s.source, s.turns);
  layout();
}

// The starting crop: the whole photo, or the biggest centred square (etc.) when the shape is fixed.
function fullCrop() {
  const s = session;
  if (!s.aspect) return { x: 0, y: 0, w: 1, h: 1 };
  const R = s.rotated.width / (s.aspect * s.rotated.height); // crop height = width × R, as shares of the photo
  const w = Math.min(1, 1 / R), h = w * R;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

function reset() {
  const s = session;
  s.bright = s.contrast = 0;
  $('#editBright').value = 0; $('#editContrast').value = 0;
  s.turns = 0; s.rotated = s.source;
  s.crop = fullCrop();
  layout();
}

// Resize while keeping the shape (e.g. square for a profile picture). The opposite side stays put.
function resizeLocked(hd, a, dx, dy) {
  const R = session.rotated.width / (session.aspect * session.rotated.height);
  const sx = hd.includes('w') ? 'w' : hd.includes('e') ? 'e' : '';
  const sy = hd.includes('n') ? 'n' : hd.includes('s') ? 's' : '';
  const ax = sx === 'w' ? a.x + a.w : sx === 'e' ? a.x : a.x + a.w / 2;
  const ay = sy === 'n' ? a.y + a.h : sy === 's' ? a.y : a.y + a.h / 2;
  const fromW = sx === 'w' ? a.w - dx : sx === 'e' ? a.w + dx : null;
  const fromH = sy === 'n' ? (a.h - dy) / R : sy === 's' ? (a.h + dy) / R : null;
  let w = fromW != null && fromH != null ? Math.max(fromW, fromH) : (fromW ?? fromH);
  const roomW = sx === 'w' ? ax : sx === 'e' ? 1 - ax : 2 * Math.min(ax, 1 - ax);
  const roomH = sy === 'n' ? ay : sy === 's' ? 1 - ay : 2 * Math.min(ay, 1 - ay);
  w = clamp(w, Math.min(MIN, roomW), Math.min(roomW, roomH / R));
  const h = w * R;
  return {
    x: sx === 'w' ? ax - w : sx === 'e' ? ax : ax - w / 2,
    y: sy === 'n' ? ay - h : sy === 's' ? ay : ay - h / 2,
    w, h,
  };
}

function result() {
  const s = session, r = s.rotated;
  const sx = Math.round(s.crop.x * r.width), sy = Math.round(s.crop.y * r.height);
  const cw = Math.max(1, Math.round(s.crop.w * r.width)), ch = Math.max(1, Math.round(s.crop.h * r.height));
  const k = Math.min(1, OUT_MAX / Math.max(cw, ch));
  const out = document.createElement('canvas');
  out.width = Math.round(cw * k); out.height = Math.round(ch * k);
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(r, sx, sy, cw, ch, 0, 0, out.width, out.height);
  adjustPixels(out, s.bright, s.contrast);
  return out;
}

// ---------- dragging the crop frame ----------
let drag = null;
function onDown(e) {
  if (!session) return;
  const h = e.target.dataset?.h || (e.target.id === 'cropBox' ? 'move' : null);
  if (!h) return;
  e.preventDefault();
  try { $('#editStage').setPointerCapture(e.pointerId); } catch { /* still works without it */ }
  drag = { id: e.pointerId, h, x: e.clientX, y: e.clientY, start: { ...session.crop } };
  $('#cropBox').classList.add('dragging');
}
function onMove(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const s = session;
  const dx = (e.clientX - drag.x) / s.dispW, dy = (e.clientY - drag.y) / s.dispH;
  let { x, y, w, h } = drag.start;
  if (drag.h === 'move') {
    x = clamp(x + dx, 0, 1 - w); y = clamp(y + dy, 0, 1 - h);
  } else if (s.aspect) {
    ({ x, y, w, h } = resizeLocked(drag.h, drag.start, dx, dy));
  } else {
    if (drag.h.includes('w')) { const nx = clamp(x + dx, 0, x + w - MIN); w = x + w - nx; x = nx; }
    if (drag.h.includes('e')) w = clamp(w + dx, MIN, 1 - x);
    if (drag.h.includes('n')) { const ny = clamp(y + dy, 0, y + h - MIN); h = y + h - ny; y = ny; }
    if (drag.h.includes('s')) h = clamp(h + dy, MIN, 1 - y);
  }
  s.crop = { x, y, w, h };
  placeBox();
}
function onUp(e) {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  $('#cropBox').classList.remove('dragging');
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  const stage = $('#editStage');
  stage.addEventListener('pointerdown', onDown);
  stage.addEventListener('pointermove', onMove);
  stage.addEventListener('pointerup', onUp);
  stage.addEventListener('pointercancel', onUp);
  $('#editRotL').addEventListener('click', () => setTurns(session.turns - 1));
  $('#editRotR').addEventListener('click', () => setTurns(session.turns + 1));
  $('#editReset').addEventListener('click', reset);
  $('#editBright').addEventListener('input', e => { session.bright = +e.target.value; preview(); });
  $('#editContrast').addEventListener('input', e => { session.contrast = +e.target.value; preview(); });
  $('#editCancel').addEventListener('click', () => finish(null));
  $('#editDone').addEventListener('click', () => finish(result()));
  $('#editDialog').addEventListener('cancel', e => { e.preventDefault(); finish(null); });
  window.addEventListener('resize', () => { if (session) layout(); });
}

function finish(value) {
  if (!session) return;
  const { resolve } = session;
  session = null; drag = null;
  $('#editDialog').close();
  resolve(value);
}

/**
 * Let the user adjust a photo. source: a canvas (or image) at good resolution.
 * options.title: dialog heading; options.note: small line under it (e.g. "Photo 2 of 3").
 * options.aspect: keep the crop this shape (width ÷ height, e.g. 1 for a square); options.round: show it as a circle.
 */
export function editPhoto(source, { title = 'Adjust photo', note = '', aspect = 0, round = false } = {}) {
  wire();
  if (session) finish(null);
  $('#editTitle').textContent = title;
  $('#editNote').textContent = note;
  $('#editNote').hidden = !note;
  $('#editBright').value = 0; $('#editContrast').value = 0;
  $('#cropBox').classList.toggle('round', round);
  return new Promise(resolve => {
    session = { source, rotated: source, turns: 0, aspect, crop: null, bright: 0, contrast: 0, resolve };
    session.crop = fullCrop();
    $('#editDialog').showModal();
    layout();                       // the dialog has its size as soon as it is open
    requestAnimationFrame(layout);  // and once more after the browser has settled the layout
  });
}
