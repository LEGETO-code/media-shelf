import * as db from './db.js';
import * as sync from './sync.js';
import { searchOnline, lookupBarcode, coverToDataURL, canLoad, FILM_GENRES, findFilmGenres } from './lookup.js';
import { openScanner, readText, fileToCanvas } from './scanner.js';
import { editPhoto } from './editor.js';
import { extractFeatures, featuresUpToDate, findMatches, STRONG, FEATURE_VERSION } from './match.js';
import { isBlob, isDataURL, picSig, picURL, itemAsText } from './pics.js';
import { resolvePrefs, isBooksName, LABEL_FIELDS, VIEW_NAMES } from './prefs.js';
import { openCustomize } from './customize.js';
import { makeXlsx, sheetDate, colName, fitWidths } from './xlsx.js';

const APP_VERSION = '2.17.0';
// Film & TV labels (Type, Style, Audience). Each is optional; tap a selected choice again to clear it.
// Their names and choices can be changed in Settings → Names & categories (see prefs.js).
const noLabels = () => Object.fromEntries(LABEL_FIELDS.map(f => [f, '']));
// Music (and audiobooks): a main genre for the filter chips, plus a finer style shown on the card.
const GENRES = ['Pop', 'Rock & Indie', 'Soul, Funk & R&B', 'Jazz & Swing', 'Classical & Choral', 'Easy Listening',
  'Folk & Country', 'Christmas', 'Soundtracks & Other'];
const FORMATS = ['DVD', 'Blu-ray', '4K UHD Blu-ray', 'VHS', 'LaserDisc', 'CD', 'Vinyl', 'Cassette', 'MiniDisc', 'MP3 CD'];
const VIDEO_FORMATS = ['DVD', 'Blu-ray', '4K UHD Blu-ray', 'VHS', 'LaserDisc'];
const AUDIO_FORMATS = ['CD', 'Vinyl', 'Cassette', 'MiniDisc', 'MP3 CD'];
const KIND_FORMAT = { Movies: 'DVD', Music: 'CD', Audiobooks: 'CD' };
const FORMAT_ICON = { DVD: '📀', 'Blu-ray': '📀', '4K UHD Blu-ray': '📀', LaserDisc: '📀', CD: '💿', 'MP3 CD': '💿', MiniDisc: '💽', VHS: '📼', Cassette: '📼', Vinyl: '🎶' };
const MAX_PHOTOS = 4;
const DETAIL_FIELDS = ['barcode', 'edition', 'condition', 'price', 'purchase_date', 'location', 'loaned_to', 'loaned_date'];

// Your names for tabs, categories and choices (see prefs.js), and your profile.
let settingsRec = {};
let prefs = resolvePrefs({});
const catOf = id => prefs.catMap.get(id);
// The stored value stays "Movies" so older copies of the app and synced data keep working; it is shown as "Film & TV".
const catLabel = id => catOf(id)?.name || id;
const kindOf = id => catOf(id)?.like ?? '';
const isFilm = id => kindOf(id) === 'Movies';
const optLabel = (field, value) => prefs.labels[field]?.options.find(o => o.value === value)?.label || value;
// Each category's own choices (Version, Binding…): items keep them in item.choices, under the group's id.
const groupsIn = id => catOf(id)?.groups || [];
const choiceLabel = (cat, g, value) => groupsIn(cat).find(x => x.id === g)?.options.find(o => o.value === value)?.label || value;
// The choices an item has, in its category's order, as [group, value, label] (ones no longer listed come last).
function choicesOf(i) {
  const c = i.choices;
  if (!c) return [];
  const groups = groupsIn(i.category);
  const out = groups.filter(g => c[g.id]).map(g => [g, c[g.id], choiceLabel(i.category, g.id, c[g.id])]);
  for (const [k, v] of Object.entries(c)) if (v && !groups.some(g => g.id === k)) out.push([{ id: k, name: k }, v, v]);
  return out;
}

const $ = sel => document.querySelector(sel);
const state = {
  items: [], view: 'owned', category: 'All', format: '', query: '',
  labels: noLabels(), inSet: false, genre: '', choices: {},
  picked: new Set(), // on All: the categories switched on under it (none = every category)
  sort: ['title', 'recent', 'creator', 'year', 'format', 'genre'].includes(localStorage.getItem('sort')) ? localStorage.getItem('sort') : 'title',
  editing: null, photos: [], cover: null, prefill: null,
};

// ---------- helpers ----------
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const sortKey = s => norm(s).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(the|a|an) /, '');
// Strict A–Z for display: "The …" files under T, and numbers sort naturally (Book 2 before Book 10).
const orderKey = s => norm(s).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const collator = new Intl.Collator(undefined, { numeric: true });
const cmp = (a, b) => collator.compare(a || '', b || '');
// Each title's sort text is worked out once, not again at every comparison. Numbers in it are
// padded ("book 000000000002") so a plain, very quick comparison still puts Book 2 before Book 10.
const orderKeys = new Map();
const orderKeyOf = s => {
  s = s ?? '';
  let k = orderKeys.get(s);
  if (k === undefined) {
    if (orderKeys.size > 100000) orderKeys.clear();
    orderKeys.set(s, k = orderKey(s).replace(/\d+/g, d => d.padStart(12, '0')));
  }
  return k;
};
const plain = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byKey = (a, b) => plain(orderKeyOf(a), orderKeyOf(b));
const today = () => new Date().toISOString().slice(0, 10);
const live = () => state.items.filter(i => !i.deleted);
const owned = i => i.status !== 'wishlist';
// The main picture: the first photo, or the cover (when there's no photo, or you made the cover the main one).
const imageOf = i => (i.cover_main && i.cover) || i.photos?.[0] || i.cover || null;

function normalizeItem(i) {
  if (!i.photos) i.photos = i.photo ? [i.photo] : [];
  if (!i.status) i.status = 'owned';
  return i;
}

let toastTimer;
function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function canvasToJpeg(canvas, max = 1200, quality = 0.78) {
  const s = Math.min(1, max / Math.max(canvas.width, canvas.height));
  if (s === 1) return canvas.toDataURL('image/jpeg', quality);
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s); c.height = Math.round(canvas.height * s);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}

// Fuzzy text matching, used to recognise items from the words read off a cover.
const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'de', 'la', 'le', 'dvd', 'blu', 'ray',
  'bluray', 'disc', 'discs', 'cd', 'edition', 'special', 'collection', 'vol', 'volume', 'part', 'widescreen', 'region', 'pg', 'uhd', '4k']);
const words = s => norm(s).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length >= 2);
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]; prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}
const compact = s => sortKey(s).replace(/[^a-z0-9]+/g, '');
const trigrams = s => { const set = new Set(); for (let i = 0; i + 3 <= s.length; i++) set.add(s.slice(i, i + 3)); return set; };
// Goes through a few thousand items at a time, so the page carries on in between (with tens of thousands
// of items, one go held it up for almost half a second).
async function textMatches(text) {
  const seen = new Set(words(text)), seenList = [...seen];
  const textTri = trigrams(norm(text).replace(/[^a-z0-9]+/g, ''));
  // Many titles share words, so each word is only looked up once.
  const known = new Map();
  const has = w => {
    let r = known.get(w);
    if (r === undefined) known.set(w, (r = seen.has(w) || (w.length >= 5 && seenList.some(o => lev(o, w) <= 1))));
    return r;
  };
  const results = [], list = live();
  for (let k = 0; k < list.length; k++) {
    if (k && k % 3000 === 0) await new Promise(r => setTimeout(r));
    const item = list[k];
    let tw = words(item.title).filter(w => !STOP.has(w));
    if (!tw.length) tw = words(item.title);
    if (!tw.length) continue;
    const hits = tw.filter(has).length;
    let score = hits / tw.length;
    if (tw.length === 1 && tw[0].length < 4 && !seen.has(tw[0])) score = 0;
    const cw = words(item.creator).filter(w => !STOP.has(w) && w.length >= 3);
    // Letter-level check: copes with misread letters and words run together ("RHEMATRIX").
    const t = compact(item.title);
    if (t.length >= 5) {
      const tt = trigrams(t); let hit = 0;
      tt.forEach(x => { if (textTri.has(x)) hit++; });
      const ts = hit / tt.size;
      if (ts >= 0.6) score = Math.max(score, ts);
    }
    if (score > 0 && cw.some(has)) score = Math.min(1, score + 0.25);
    if (score >= 0.5) results.push({ item, score });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 8);
}

function findDuplicates({ id, title, format, barcode }) {
  const key = sortKey(title);
  const others = live().filter(i => i.id !== id);
  const exact = others.filter(i => (barcode && i.barcode === barcode) || (key && sortKey(i.title) === key && i.format === format));
  const similar = others.filter(i => !exact.includes(i) && key && sortKey(i.title) === key);
  return { exact, similar };
}

// ---------- picture fingerprints (for "Do I already have it?") ----------
// Only a small note per picture is kept in memory (is it done? for which picture?); the fingerprints
// themselves stay in storage and are read a part at a time when a scan needs them.
const featureMeta = new Map(); // key -> { sig, v, failed }
const metaOf = rec => rec && { sig: rec.sig, v: rec.v, failed: rec.failed };
const refImages = item => [item.photos?.[0], item.cover].filter((v, n, a) => v && a.indexOf(v) === n);
const isWeb = src => typeof src === 'string' && /^https?:/i.test(src);

async function loadImage(src) {
  const img = new Image();
  if (isWeb(src)) img.crossOrigin = 'anonymous';
  img.src = src;
  await img.decode();
  return img;
}

// A picture that couldn't be analysed (e.g. a site that doesn't share its covers) is tried again after a week.
const RETRY_FAILED = 7 * 24 * 3600 * 1000;
const fresh = (rec, sig) => rec && rec.sig === sig && featuresUpToDate(rec) && !(rec.failed && Date.now() - rec.failed > RETRY_FAILED);

// Read the notes for all pictures (once per session), a few hundred at a time.
let metaLoaded = false;
async function loadFeatureMeta() {
  if (metaLoaded) return;
  await db.eachQuick(recs => { for (const rec of recs) featureMeta.set(rec.key, metaOf(rec)); });
  metaLoaded = true;
}

// Fingerprints are made in a background thread where the browser allows it (fingerprint-worker.js),
// so the app stays smooth however many there are to make. Otherwise they are made here, in quiet moments.
const WORKER_OFF = new Error('No background thread');
let fpWorker = null, fpOff = !(window.Worker && window.OffscreenCanvas && window.createImageBitmap), fpMisses = 0, fpSeq = 0;
const fpWaiting = new Map();
function stopWorker() {
  fpOff = true;
  if (!fpWorker) return;
  fpWorker.terminate();
  fpWorker.setReady(false);
  fpWorker = null;
  for (const w of fpWaiting.values()) w.bad(WORKER_OFF);
  fpWaiting.clear();
}
function fingerprintWorker() {
  if (fpOff) return null;
  if (!fpWorker) {
    try { fpWorker = new Worker('fingerprint-worker.js'); } catch { fpOff = true; return null; }
    const w = fpWorker;
    w.ready = new Promise(ok => { w.setReady = ok; setTimeout(() => ok(false), 15000); });
    w.ready.then(ok => { if (!ok && fpWorker === w) stopWorker(); });
    w.onmessage = ({ data }) => {
      if (data.ready) return w.setReady(true);
      if (data.fatal) return stopWorker();
      const job = fpWaiting.get(data.id);
      if (!job) return;
      if (data.progress != null) return job.progress?.(data.progress);
      fpWaiting.delete(data.id);
      if (data.error) job.bad(new Error(data.error)); else job.ok(data.found || data.f);
    };
    w.onerror = e => { e.preventDefault?.(); stopWorker(); };
  }
  return fpWorker;
}
async function extractInWorker(src, kind = 'ref') {
  const w = fingerprintWorker();
  if (!w || !(await w.ready) || fpWorker !== w) throw WORKER_OFF;
  return new Promise((ok, bad) => {
    const id = ++fpSeq;
    fpWaiting.set(id, { ok, bad });
    w.postMessage({ id, src, kind }, src instanceof ImageBitmap ? [src] : []);
  });
}
// The fingerprint of a photo you just took, also made in the background thread where possible
// (on the page it held everything up for about a tenth of a second).
async function photoFeatures(canvas) {
  if (fingerprintWorker()) {
    try { return await extractInWorker(await createImageBitmap(canvas), 'query'); } catch { /* made here instead */ }
  }
  return extractFeatures(canvas, 'query');
}
// A scan, in the background thread (see fingerprint-worker.js). pics: key -> picture signature.
async function scanInWorker(query, pics, onProgress) {
  const w = fingerprintWorker();
  if (!w || !(await w.ready) || fpWorker !== w) throw WORKER_OFF;
  return new Promise((ok, bad) => {
    const id = ++fpSeq;
    fpWaiting.set(id, { ok, bad, progress: onProgress });
    // As one piece of text: handing over tens of thousands of small pieces took the page ~0.1 s.
    let list = '';
    for (const [key, sig] of pics) list += `${key}\t${sig}\n`;
    w.postMessage({ id, scan: { query, pics: list } });
  });
}
async function extractHere(src) {
  const url = isBlob(src) ? URL.createObjectURL(src) : src;
  try { return await extractFeatures(await loadImage(url), 'ref'); } finally { if (url !== src) URL.revokeObjectURL(url); }
}

// Make (and store) the fingerprint of one picture. Returns it, or null when offline.
async function makeFeature(item, n, src) {
  const key = `${item.id}:${n}`, sig = picSig(src);
  if (isWeb(src) && !navigator.onLine) return null; // try again when online
  let f = null;
  try {
    f = await extractInWorker(src);
  } catch (err) {
    try {
      f = await extractHere(src);
      // It works here but not in the background thread (three times): stop using that thread.
      if (err !== WORKER_OFF && ++fpMisses >= 3) stopWorker();
    } catch { f = null; }
  }
  const rec = { key, item: item.id, sig, ...(f || { v: FEATURE_VERSION, n: 0, desc: new Uint8Array(0), pts: new Float32Array(0), q: new Uint8Array(0), failed: Date.now() }) };
  featureMeta.set(key, metaOf(rec));
  await db.putFeature(rec).catch(() => {});
  return rec;
}

// The pictures on your items, with what each looks like now: key -> picture signature. Given a `todo`
// list, it also adds the pictures whose fingerprint is missing or out of date ([item, n, picture]).
// Goes through a few thousand items at a time, so the page carries on in between (with tens of
// thousands, one go held it up for a tenth of a second, longer on a phone).
async function currentPictures(todo) {
  const out = new Map(), list = live();
  for (let i = 0; i < list.length; i++) {
    if (i && i % 3000 === 0) await new Promise(r => setTimeout(r));
    const item = list[i];
    refImages(item).forEach((src, n) => {
      const key = `${item.id}:${n}`, sig = picSig(src);
      out.set(key, sig);
      if (todo && !fresh(featureMeta.get(key), sig)) todo.push([item, n, src]);
    });
  }
  return out;
}

// Before a scan: make the fingerprints still missing (`todo`, e.g. pictures added since the last time). Very
// many can take a long time, so after about 40 seconds the rest is left to the background (and checked next
// time). Returns how many pictures are still not ready.
async function prepareFingerprints(todo, onProgress, budget = 40000) {
  const t0 = performance.now();
  let made = 0;
  for (const [item, n, src] of todo) {
    if (performance.now() - t0 > budget || !matchDlg.open) break;
    await makeFeature(item, n, src);
    onProgress?.(++made / todo.length);
  }
  return todo.length - made;
}

// Background work waits until you haven't scrolled, tapped or typed for a moment.
let lastInput = 0;
['scroll', 'wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(t =>
  addEventListener(t, () => { lastInput = performance.now(); }, { passive: true, capture: true }));
// With idle = false it only waits for the pause, not for the page to have nothing else to do.
function whenQuiet(ms = 1500, idle = true) {
  return new Promise(resolve => {
    const check = () => {
      const left = lastInput + ms - performance.now();
      if (left > 0) return setTimeout(check, left + 30);
      if (idle && window.requestIdleCallback) requestIdleCallback(() => resolve(), { timeout: 1000 }); else setTimeout(resolve);
    };
    check();
  });
}

// Prepare fingerprints quietly in the background, so scanning is quick.
let warming = false;
async function warmFeatures() {
  if (warming) return;
  warming = true;
  try {
    await loadFeatureMeta();
    const todo = [];
    await currentPictures(todo);
    for (const [{ id }, n] of todo) {
      // Made here (no background thread): wait for a quiet moment, so scrolling and typing stay smooth.
      // In the background thread it hardly touches the page, so it just carries on.
      await (fpOff ? whenQuiet(1500) : new Promise(r => setTimeout(r)));
      if (document.visibilityState !== 'visible' || document.querySelector('dialog[open]')) return;
      // The item as it is now (it may have been changed or deleted meanwhile).
      const item = state.items[itemAt(id)], src = item && !item.deleted && refImages(item)[n];
      if (src && !fresh(featureMeta.get(`${id}:${n}`), picSig(src))) await makeFeature(item, n, src);
    }
    // Forget the fingerprints of pictures that are gone.
    const valid = await currentPictures();
    const gone = [...featureMeta.keys()].filter(key => !valid.has(key));
    for (let k = 0; k < gone.length; k += 500) {
      const part = gone.slice(k, k + 500);
      await db.deleteFeatures(part);
      part.forEach(key => featureMeta.delete(key));
    }
  } catch (err) { console.warn('Preparing pictures', err); } finally { warming = false; }
}
// (Started in an idle moment, or after 5 seconds at the latest: a busy page may not have one for a long time.)
const scheduleWarm = (ms = 3000) => setTimeout(() => (window.requestIdleCallback || setTimeout)(() => warmFeatures(), { timeout: 5000 }), ms);

// ---------- rendering ----------
// The whole list in each of the app's orders, kept until an item changes: sorting tens of thousands of
// items takes a moment, picking the ones to show out of a list already in order hardly any.
const ordered = new Map(); // order -> every item, in that order
const listChanged = () => ordered.clear();
function inOrderAll(sort, inSet) {
  const key = inSet ? 'sets' : sort;
  let list = ordered.get(key);
  if (!list) ordered.set(key, list = inOrder(live(), sort, inSet));
  return list;
}

async function load() {
  const [items, saved] = await Promise.all([db.allItems(), db.getMeta('settings')]);
  state.items = items.map(normalizeItem);
  listChanged();
  settingsRec = saved || {};
  applyPrefs();
  render();
  if (!moving && state.items.some(hasTextPicture)) setTimeout(movePicturesToFiles, 1500);
}

// Where an item is in state.items (worked out once, and again only when the list changed).
let itemIndex = new Map(), indexedList = null;
function itemAt(id) {
  let k = indexedList === state.items ? itemIndex.get(id) : undefined;
  if (k === undefined || state.items[k]?.id !== id) {
    itemIndex = new Map(state.items.map((i, n) => [i.id, n]));
    indexedList = state.items;
    k = itemIndex.get(id);
  }
  return k ?? -1;
}

// Put saved items in the list shown, without reading the whole collection again.
function putInList(items) {
  for (const item of [].concat(items)) {
    if (!item) continue;
    const k = itemAt(item.id);
    if (k >= 0) state.items[k] = normalizeItem(item); else state.items.push(normalizeItem(item));
  }
  listChanged();
  applyPrefs();
  render();
}

// Pictures kept as text by earlier versions are moved into files in the background, a few at a time,
// and the copies in memory are swapped for the files, which frees that memory.
const hasTextPicture = i => isDataURL(i.cover) || i.photos.some(isDataURL);
let moving = false;
async function movePicturesToFiles() {
  if (moving) return;
  moving = true;
  let after = null, moved = 0;
  try {
    for (;;) {
      await whenQuiet(1000, false);
      const r = await db.movePicturesToFiles(after);
      if (!r) return; // this device keeps pictures as text
      if (r.changed.length) {
        moved += r.changed.length;
        for (const item of await Promise.all(r.changed.map(id => db.getItem(id)))) {
          const k = item ? itemAt(item.id) : -1;
          if (k >= 0) state.items[k] = normalizeItem(item);
        }
        listChanged(); // the kept orders still hold the old copies
      }
      if (r.next == null) break;
      after = r.next;
    }
    if (moved) render(); // the list lets go of the old copies too
  } catch (err) { console.warn('Moving pictures into files', err); } finally { moving = false; }
}

// Work out the names to show; redraw the tabs only when they actually changed.
let prefsSig = '';
function applyPrefs() {
  prefs = resolvePrefs(settingsRec, [...new Set(live().map(i => i.category).filter(Boolean))]);
  const sig = JSON.stringify([prefs.views, prefs.cats, prefs.labels]);
  if (sig !== prefsSig) {
    prefsSig = sig;
    searchCache = new WeakMap(); // search also finds the new names
    warmSearch();
    renderNav();
  }
  renderProfile();
}

function renderNav() {
  $('#views').innerHTML = Object.keys(VIEW_NAMES).map(v =>
    `<button type="button" data-view="${v}">${esc(prefs.views[v])} <span class="count"></span></button>`).join('');
  $('#tabs').innerHTML = '<button type="button" data-cat="All">All <span class="count"></span></button>' +
    prefs.cats.map(c => `<button type="button" data-cat="${esc(c.id)}">${esc(c.name)} <span class="count"></span></button>`).join('');
  $('#loanSummary').textContent = prefs.views.loaned;
  $('#wishOption').textContent = prefs.views.wishlist === VIEW_NAMES.wishlist ? 'Want it (wishlist)' : `Want it (${prefs.views.wishlist})`;
}

// ---------- profile ----------
const GEAR = $('#settingsBtn').innerHTML;
const firstLetter = name => ([...(name || '').trim()][0] || '').toUpperCase();
const avatarHTML = (p, cls = 'avatar') =>
  `<span class="${cls}" aria-hidden="true">${p.photo ? `<img src="${esc(p.photo)}" alt="">` : esc(firstLetter(p.name) || '🙂')}</span>`;

// Top right: your picture and name (or the gear, until you set them). Either way it opens Settings.
function renderProfile() {
  const p = settingsRec.profile || {};
  const name = (p.name || '').trim();
  const btn = $('#settingsBtn');
  const sig = `${name}|${p.photo ? p.photo.length + p.photo.slice(-24) : ''}`;
  if (btn.dataset.sig === sig) return;
  btn.dataset.sig = sig;
  const has = !!(name || p.photo);
  btn.classList.toggle('profile', has);
  btn.innerHTML = has
    ? `${name ? `<span class="profile-name">${esc(name)}</span>` : ''}<span class="avatar-wrap">${avatarHTML(p)}<span class="gear-mini">${GEAR}</span></span>`
    : GEAR;
  btn.setAttribute('aria-label', name ? `${name}: profile and settings` : 'Settings');
}

async function saveSettings(next) {
  const { dirty, ...rest } = next;
  settingsRec = { ...rest, updated_at: new Date().toISOString(), dirty: true };
  await db.setMeta('settings', settingsRec);
  applyPrefs();
  render();
  scheduleSync(800);
}
const saveProfile = patch => saveSettings({ ...settingsRec, profile: { ...(settingsRec.profile || {}), ...patch } });

function fillProfileCard() {
  const p = settingsRec.profile || {};
  const input = $('#profileName');
  if (document.activeElement !== input) input.value = p.name || '';
  $('#profileAvatar').innerHTML = p.photo ? `<img src="${esc(p.photo)}" alt="">` : esc(firstLetter(p.name) || '🙂');
  $('#profilePickText').textContent = p.photo ? 'Change picture' : 'Choose picture';
  $('#profileRemove').hidden = !p.photo;
}

async function pickProfilePhoto(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  let canvas;
  try { canvas = await fileToCanvas(file, 1600); } catch (err) { return toast(err.message); }
  const edited = await editPhoto(canvas, { title: 'Profile picture', note: 'Move and resize the circle', aspect: 1, round: true });
  if (!edited) return;
  await saveProfile({ photo: canvasToJpeg(edited, 320, 0.85) });
  fillProfileCard();
}

function inView(i) {
  if (state.view === 'wishlist') return i.status === 'wishlist';
  if (state.view === 'loaned') return owned(i) && !!i.loaned_to;
  return owned(i);
}

// Search ignores accents, punctuation and word order: "spider man", "spiderman" and "Spider-Man" all match.
const searchKey = s => norm(s).replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
let searchCache = new WeakMap(); // items are replaced on every change; renaming something starts a new one
function searchText(i) {
  let t = searchCache.get(i);
  if (!t) {
    const s = searchKey([i.title, i.creator, i.format, i.year, i.notes, i.barcode, i.edition, i.location, i.loaned_to,
      i.collection, ...LABEL_FIELDS.flatMap(f => (i[f] ? [i[f], optLabel(f, i[f])] : [])), i.genre, i.subgenre,
      ...choicesOf(i).flatMap(([, v, label]) => [v, label])]
      .filter(v => v != null).join(' '));
    t = { words: s, compact: s.replace(/ /g, '') };
    searchCache.set(i, t);
  }
  return t;
}
// Every item's search text is worked out in quiet moments after start-up (and after a rename), a little
// at a time, so the first letter typed in a big collection doesn't wait for all of it.
const whenIdle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1000 }) : setTimeout(fn, 30));
let searchRun = 0;
function warmSearch() {
  const run = ++searchRun;
  let k = 0;
  const step = () => {
    const list = state.items;
    if (run !== searchRun) return; // started again since
    const end = performance.now() + 8;
    while (k < list.length && performance.now() < end) { const i = list[k++]; if (!i.deleted) searchText(i); }
    if (k < list.length) whenIdle(step);
  };
  whenIdle(step);
}
function matchesQuery(i, q) {
  const t = searchText(i);
  return q.words.every(w => t.words.includes(w)) || t.compact.includes(q.compact);
}

// In the category shown: its tab, or on All the categories switched on under it (or every one).
const inCats = i => (state.category === 'All' ? !state.picked.size || state.picked.has(i.category) : i.category === state.category);
// The one category shown, if there is one (a tab, or a single one switched on under All).
const onlyCat = () => (state.category !== 'All' ? state.category : state.picked.size === 1 ? [...state.picked][0] : '');

function filtered() {
  const key = searchKey(state.query);
  const q = key && { words: key.split(' '), compact: key.replace(/ /g, '') };
  const chosen = Object.entries(state.labels).filter(([, v]) => v);
  const picks = Object.entries(state.choices).filter(([, v]) => v);
  // The list is already in the chosen order, so picking items out keeps it.
  return inOrderAll(state.sort, state.inSet).filter(i => inView(i) &&
    inCats(i) &&
    (!state.format || i.format === state.format) &&
    chosen.every(([f, v]) => i[f] === v) &&
    picks.every(([g, v]) => i.choices?.[g] === v) &&
    (!state.inSet || !!i.collection) &&
    (!state.genre || i.genre === state.genre) &&
    (!q || matchesQuery(i, q)));
}

/** A list in one of the app's orders (the Sort menu, or the box set view). The spreadsheet uses it too. */
function inOrder(list, sort, inSet = false) {
  // Each item's sort text is looked up once (t: title, k: the field sorted by), then the list is sorted on it.
  const rows = list.map(i => ({ i, t: orderKeyOf(i.title), k: '' }));
  const sortOn = f => rows.forEach(r => { r.k = orderKeyOf(r.i[f]); });
  const byTitle = (a, b) => plain(a.t, b.t);
  let by = byTitle;
  if (inSet) {
    // Box sets & collections: each set together (A–Z), its films in release order (anything not in a set last).
    sortOn('collection');
    by = (a, b) => (!a.i.collection - !b.i.collection) || plain(a.k, b.k) || (a.i.year || 9999) - (b.i.year || 9999) || byTitle(a, b);
  } else if (sort === 'recent') {
    by = (a, b) => plain(b.i.created_at || '', a.i.created_at || '');
  } else if (sort === 'creator') {
    // Items with no artist / director / author go to the end, not the top.
    sortOn('creator');
    by = (a, b) => (!a.i.creator - !b.i.creator) || plain(a.k, b.k) || byTitle(a, b);
  } else if (sort === 'year') {
    by = (a, b) => (b.i.year || 0) - (a.i.year || 0) || byTitle(a, b);
  } else if (sort === 'format' || sort === 'genre') {
    // By format / genre, then A–Z (two spellings such as "Rock" and "rock" stay apart); none goes last.
    const f = sort;
    sortOn(f);
    by = (a, b) => (!a.i[f] - !b.i[f]) || plain(a.k, b.k) || plain(a.i[f] || '', b.i[f] || '') || byTitle(a, b);
  }
  return rows.sort(by).map(r => r.i);
}

// A picture kept on the device (a file, or text from older versions) is never written into the card's
// HTML. The HTML gets a short mark instead (the same for a picture as text and as a file, so moving it
// into a file doesn't redraw the card), and the image is given a link to the picture directly.
function thumbHTML(i, cls = 'thumb') {
  const img = imageOf(i);
  if (!img) return `<div class="${cls} placeholder noimg" aria-hidden="true">${esc(FORMAT_ICON[i.format] || catOf(i.category)?.icon || '💿')}</div>`;
  return isWeb(img)
    ? `<img class="${cls}" src="${esc(img)}" alt="" loading="lazy" decoding="async">`
    : `<img class="${cls}" data-local="${esc(picSig(img))}" alt="" loading="lazy" decoding="async">`;
}
// Give the marked images inside `root` their pictures (each sits inside an element with the item's data-id).
function fillLocalImages(root) {
  root.querySelectorAll('img[data-local]:not([src])').forEach(img => {
    const k = itemAt(img.closest('[data-id]')?.dataset.id);
    const item = state.items[k];
    if (item) img.src = picURL(imageOf(item), item.id);
  });
}

const AUDIENCE_CLASS = { Adults: ' aud-adults', 'Kids & family': ' aud-kids' };

// A filter button that would show nothing (with the other choices made) stays visible but greyed out.
// The chosen one always stays tappable, so it can be switched off.
const chipOff = (n, active) => (n || active ? '' : ' disabled title="Nothing matches together with your other choices"');

// On All: every category you have, with how many items it has here (0 when none). Each switches on
// and off, so All can show any mix of them (Music and Audiobooks together…); none on shows them all.
const catChips = perCat => `<div class="chip-group" role="group" aria-label="Categories">${prefs.cats.map(c => {
  const on = state.picked.has(c.id);
  return `<button type="button" class="chip${on ? ' active' : ''}" data-pick="${esc(c.id)}" aria-pressed="${on}"><span aria-hidden="true">${esc(c.icon)}</span> ${esc(c.name)} <span class="count">${perCat.get(c.id) || 0}</span></button>`;
}).join('')}</div>`;

// The buttons under the menus. All: only your categories with their counts (no filters, so All shows
// everything). Film & TV: Type / Style / Audience. Music and the other categories: their genres. Then
// the category's own choices (Version, Binding…) and the "Box sets & series" button. Only what your
// items have gets a filter button.
function renderLabelFilters(viewItems, perCat) {
  const box = $('#labelFilters');
  const all = state.category === 'All';
  const cat = all ? null : catOf(state.category);
  const film = !all && isFilm(state.category);
  if (!film) state.labels = noLabels();
  // A choice of another category (or of a group since removed) no longer applies.
  for (const g of Object.keys(state.choices)) if (!cat?.groups.some(x => x.id === g)) delete state.choices[g];
  box.classList.toggle('wrap', all); // on All the categories wrap, so you see them all at once
  if (all) {
    state.inSet = false;
    box.setAttribute('aria-label', 'Categories');
    box.hidden = !prefs.cats.length;
    box.innerHTML = catChips(perCat);
    return;
  }

  // Each row of buttons: what it reads from an item, its choices in your order, and the one chosen.
  const facets = film ? LABEL_FIELDS.map(f => ({ kind: 'label', key: f, name: prefs.labels[f].name, get: i => i[f], options: prefs.labels[f].options, label: v => optLabel(f, v), on: state.labels[f] }))
    : [{ kind: 'genre', key: 'genre', name: 'Genre', get: i => i.genre, options: GENRES.map(v => ({ value: v })), label: v => v, on: state.genre, cls: ' genre' }];
  for (const g of cat?.groups || []) {
    facets.push({ kind: 'choice', key: g.id, name: g.name, get: i => i.choices?.[g.id], options: g.options, label: v => choiceLabel(cat.id, g.id, v), on: state.choices[g.id] || '' });
  }
  const sets = { kind: 'sets', key: '', get: i => (i.collection ? 'yes' : ''), on: state.inSet ? 'yes' : '' };
  const every = [...facets, sets];
  // With genre buttons the genre menu works through them; otherwise it is a filter of its own.
  const genreMenu = !facets.some(f => f.kind === 'genre') && state.genre;

  // Count what each button would show, given the other buttons already chosen: one pass over the items.
  // An item is counted under a row if it matches every chosen button of the other rows.
  const counts = every.map(() => new Map()), present = every.map(() => new Set());
  const chosen = every.map((f, n) => n).filter(n => every[n].on);
  const add = (n, v) => { if (v) counts[n].set(v, (counts[n].get(v) || 0) + 1); };
  const R = every.length, vals = new Array(R);
  for (const i of viewItems) {
    if (i.category !== state.category) continue;
    for (let n = 0; n < R; n++) { const v = vals[n] = every[n].get(i); if (v) present[n].add(v); }
    if ((state.format && i.format !== state.format) || (genreMenu && i.genre !== state.genre)) continue;
    let missed = -1, misses = 0;
    for (const n of chosen) if (vals[n] !== every[n].on) { missed = n; if (++misses > 1) break; }
    if (misses === 1) add(missed, vals[missed]);
    else if (!misses) for (let n = 0; n < R; n++) add(n, vals[n]);
  }

  let html = facets.map((f, n) => {
    // Your choices in your order, then any value an item has that isn't in the list (so nothing is unreachable).
    const values = f.options.map(o => o.value);
    values.push(...[...present[n]].filter(v => !values.includes(v)).sort(cmp));
    // Every button you have stays in place; ones that would show nothing with the current choice are greyed out.
    const chips = values.filter(v => v === f.on || present[n].has(v));
    return chips.length ? `<div class="chip-group" role="group" aria-label="${esc(f.name)}">${chips.map(v => {
      const c = counts[n].get(v) || 0, on = v === f.on;
      return `<button type="button" class="chip${f.cls || ''}${on ? ' active' : ''}" data-facet="${f.kind}" data-key="${esc(f.key)}" data-value="${esc(v)}" aria-pressed="${on}"${chipOff(c, on)}>${esc(f.label(v))} <span class="count">${c}</span></button>`;
    }).join('')}</div>` : '';
  }).join('');
  // "Box sets & series": only what belongs to one, grouped by set.
  const s = every.length - 1;
  if (state.inSet || present[s].size) {
    const c = counts[s].get('yes') || 0;
    html += `<div class="chip-group"><button type="button" class="chip${state.inSet ? ' active' : ''}" data-toggle="inSet" aria-pressed="${!!state.inSet}"${chipOff(c, state.inSet)}>Box sets &amp; series <span class="count">${c}</span></button></div>`;
  } else state.inSet = false;

  box.setAttribute('aria-label', `${catLabel(state.category)} filters`);
  box.hidden = !html;
  box.innerHTML = html;
}

// The line above the cards when something narrows the list: how many are shown, what they're narrowed
// by, and Clear. Hidden when the list is the whole tab (its number is on the tab already).
function renderResults(n, sets) {
  const by = [];
  if (state.category === 'All' && state.picked.size) by.push(prefs.cats.filter(c => state.picked.has(c.id)).map(c => c.name).join(' + '));
  if (searchKey(state.query)) by.push(`“${state.query.trim()}”`);
  if (state.format) by.push(state.format);
  if (state.genre) by.push(state.genre);
  for (const f of LABEL_FIELDS) if (state.labels[f]) by.push(optLabel(f, state.labels[f]));
  for (const [g, v] of Object.entries(state.choices)) if (v) by.push(choiceLabel(state.category, g, v));
  if (state.inSet) by.push('Box sets & series');
  $('#results').hidden = !by.length;
  if (!by.length) return;
  $('#resultsCount').textContent = `${n} ${n === 1 ? 'item' : 'items'}${sets ? ` in ${sets} ${sets === 1 ? 'set' : 'sets'}` : ''}`;
  $('#resultsBy').textContent = ` · ${by.join(' · ')}`;
}

// The suggestions under the Genre, Subgenre and Collection boxes: filled when the item form opens,
// not on every redraw of the list.
function fillSuggestions() {
  const items = live(), opts = list => list.map(v => `<option value="${esc(v)}">`).join('');
  $('#datalistGenres').innerHTML = opts([...new Set([...GENRES, ...items.filter(i => !isFilm(i.category)).map(i => i.genre).filter(Boolean)])]);
  $('#datalistFilmGenres').innerHTML = opts([...new Set([...FILM_GENRES, ...items.filter(i => isFilm(i.category)).map(i => i.genre).filter(Boolean)])]);
  $('#datalistSubgenres').innerHTML = opts([...new Set(items.map(i => i.subgenre).filter(Boolean))].sort());
  $('#datalistCollections').innerHTML = opts([...new Set(items.map(i => i.collection).filter(Boolean))].sort());
}

// Cards are kept and reused while they look the same, so switching tabs or filters (or a sync
// finishing) only rearranges them: covers aren't loaded and drawn again each time.
const cardCache = new Map(); // item id -> { html, el }
// Turn items (and group headings) into card elements, reusing the cards made before.
function cardEls(nodes, card) {
  const fresh = [];
  const els = nodes.map(n => {
    if (n instanceof Node) return n;
    const html = card(n).trim();
    const hit = cardCache.get(n.id);
    if (hit && hit.html === html) return hit.el;
    const entry = { html, el: null };
    cardCache.set(n.id, entry);
    fresh.push(entry);
    return entry;
  });
  if (fresh.length) {
    const t = document.createElement('template');
    t.innerHTML = fresh.map(e => e.html).join('');
    [...t.content.children].forEach((el, k) => { fresh[k].el = el; });
    fillLocalImages(t.content);
  }
  return els.map(e => (e instanceof Node ? e : e.el));
}

// Big collections: only the first cards are put on the page, and more are added as you scroll
// towards the end. A page with tens of thousands of cards scrolls slowly and redraws slowly;
// this way the page stays small however many items there are.
const BATCH = 120;
const paging = { nodes: [], card: null, shown: 0, key: '' };
// (Made here if the page is an older copy without it.)
const moreMark = $('#more') || $('#grid').insertAdjacentElement('afterend',
  Object.assign(document.createElement('div'), { id: 'more', className: 'more-mark' }));
const moreWatch = window.IntersectionObserver &&
  new IntersectionObserver(([e]) => { if (e.isIntersecting) showMore(); }, { rootMargin: '0px 0px 1500px 0px' });

// `key` describes what is listed (tab, filters, sort, search). While it stays the same (an item was
// edited, a sync finished), the cards you have already scrolled through stay, so nothing jumps.
function showCards(nodes, card, key) {
  const grid = $('#grid');
  const keep = key === paging.key ? paging.shown : 0;
  Object.assign(paging, { nodes, card, key, shown: moreWatch ? Math.min(nodes.length, Math.max(keep, BATCH)) : nodes.length });
  const els = cardEls(nodes.slice(0, paging.shown), card);
  const same = els.length === grid.children.length && els.every((el, k) => grid.children[k] === el);
  if (!same) grid.replaceChildren(...els);
  watchForMore();
  // Forget cards of items that were deleted.
  if (cardCache.size > state.items.length + 50) {
    const ids = new Set(state.items.map(i => i.id));
    for (const id of cardCache.keys()) if (!ids.has(id)) cardCache.delete(id);
  }
}

// Add the next cards (or, with `upTo`, enough cards to include that position).
function showMore(upTo = 0) {
  const { nodes, card, shown } = paging;
  const next = Math.min(nodes.length, Math.max(shown + BATCH, upTo + 1));
  if (next <= shown) return;
  $('#grid').append(...cardEls(nodes.slice(shown, next), card));
  paging.shown = next;
  watchForMore();
}

// Watching again makes the browser report straight away whether the end of the list is still close
// (a tall screen may need several batches at once).
function watchForMore() {
  if (!moreWatch) return;
  moreWatch.unobserve(moreMark);
  if (paging.shown < paging.nodes.length) moreWatch.observe(moreMark);
}

function render() {
  const items = live();
  if (state.category !== 'All' && !catOf(state.category)) state.category = 'All'; // that category was removed
  for (const id of state.picked) if (!catOf(id)) state.picked.delete(id);
  // Everything is counted in one pass over the items, so it stays quick with tens of thousands:
  // the three lists, each tab, and the formats and genres found in this category (no "CD" under Film & TV).
  const counts = { owned: 0, wishlist: 0, loaned: 0 };
  const viewItems = [], perCat = new Map(), formatSet = new Set(), genreSet = new Set();
  for (const i of items) {
    if (!owned(i)) counts.wishlist++;
    else { counts.owned++; if (i.loaned_to) counts.loaned++; }
    if (!inView(i)) continue;
    viewItems.push(i);
    perCat.set(i.category, (perCat.get(i.category) || 0) + 1);
    if (!inCats(i)) continue;
    if (i.format) formatSet.add(i.format);
    if (i.genre) genreSet.add(i.genre);
  }
  document.querySelectorAll('#views button').forEach(b => {
    b.classList.toggle('active', b.dataset.view === state.view);
    b.querySelector('.count').textContent = counts[b.dataset.view]; // 0 when empty, like the tabs
  });
  document.querySelectorAll('#tabs button').forEach(b => {
    const cat = b.dataset.cat;
    // An empty category says 0, so every category's count is there to read.
    b.querySelector('.count').textContent = (cat === 'All' ? viewItems.length : perCat.get(cat)) || 0;
    b.classList.toggle('active', cat === state.category);
  });
  const formats = [...formatSet].sort(cmp);
  if (state.format && !formats.includes(state.format)) state.format = '';
  // On a phone the three menus share one row, so the "all" choices use the shorter words.
  const narrow = innerWidth < 480;
  $('#formatFilter').innerHTML = `<option value="">${narrow ? 'Formats' : 'All formats'}</option>` + formats.map(f => `<option${f === state.format ? ' selected' : ''}>${esc(f)}</option>`).join('');
  // The genres found in this category, A–Z.
  const genres = [...genreSet].sort(cmp);
  if (state.genre && !genres.includes(state.genre)) state.genre = '';
  const genreMenu = $('#genreFilter');
  genreMenu.disabled = !genres.length;
  genreMenu.innerHTML = genres.length
    ? `<option value="">${narrow ? 'Genres' : 'All genres'}</option>` + genres.map(g => `<option${g === state.genre ? ' selected' : ''}>${esc(g)}</option>`).join('')
    : `<option value="">${narrow ? 'Genres' : 'No genres yet'}</option>`;
  renderLabelFilters(viewItems, perCat);

  const list = filtered();
  // Box sets: one heading per set. Sorted by genre: one heading per genre.
  const groupOf = state.inSet ? i => i.collection : state.sort === 'genre' ? i => i.genre || 'No genre' : null;
  const grouped = !!groupOf;
  const card = i => `
    <button class="item" type="button" data-id="${esc(i.id)}">
      ${thumbHTML(i)}
      <div class="info">
        <div class="title">${esc(i.title)}</div>
        <div class="creator">${esc([i.creator, i.year].filter(Boolean).join(' · ')) || '&nbsp;'}</div>
        ${i.collection && !state.inSet ? `<div class="collection">${esc(i.collection)}</div>` : ''}
        ${!isFilm(i.category) && i.subgenre ? `<div class="collection">${esc(i.subgenre)}</div>` : ''}
        <div class="tags">
          <span class="tag">${esc(i.format || '—')}</span>
          ${isFilm(i.category) && (i.media_type || i.style || i.audience || i.genre)
            ? ['media_type', 'style'].filter(f => i[f]).map(f => `<span class="tag cat-Movies">${esc(optLabel(f, i[f]))}</span>`).join('') +
              (i.genre ? `<span class="tag genre">${esc(i.genre)}</span>` : '') +
              (i.audience ? `<span class="tag${AUDIENCE_CLASS[i.audience] || ''}">${esc(optLabel('audience', i.audience))}</span>` : '')
            : !isFilm(i.category) && i.genre ? `<span class="tag cat-${esc(kindOf(i.category))}">${esc(i.genre)}</span>`
            : `<span class="tag cat-${esc(kindOf(i.category))}">${esc(catLabel(i.category))}</span>`}
          ${choicesOf(i).map(([, , label]) => `<span class="tag">${esc(label)}</span>`).join('')}
          ${i.loaned_to && owned(i) ? `<span class="tag loan">Lent to ${esc(i.loaned_to)}</span>` : ''}
        </div>
      </div>
    </button>`;
  const nodes = [];
  let groups = 0;
  if (grouped) {
    // Each box set / collection under its own heading (the list is already in set order).
    const count = n => `${n} ${n === 1 ? 'title' : 'titles'}`;
    let name, head, n = 0;
    const finish = () => { if (head) head.innerHTML = `${esc(name)} <span>· ${count(n)}</span>`; };
    for (const i of list) {
      const g = groupOf(i);
      if (!head || name !== g) {
        finish();
        name = g; n = 0; groups++;
        head = document.createElement('h3');
        head.className = 'group-head';
        nodes.push(head);
      }
      n++;
      nodes.push(i);
    }
    finish();
  } else nodes.push(...list);
  renderResults(list.length, state.inSet ? groups : 0);
  showCards(nodes, card,JSON.stringify([state.view, state.category, [...state.picked], state.format, state.genre, state.labels, state.choices, state.inSet, state.sort, state.query]));

  const empty = $('#empty');
  const renamed = v => prefs.views[v] !== VIEW_NAMES[v];
  const shownCats = state.category !== 'All' ? [state.category] : prefs.cats.map(c => c.id).filter(id => state.picked.has(id));
  if (!viewItems.length) {
    empty.innerHTML = {
      owned: `<div class="big">📀</div><h2>Your shelf is empty</h2><p>Tap <b>+</b> to add your first DVD, Blu-ray, CD, vinyl, VHS or audiobook. Tip: use <b>Scan barcode</b> to fill in the details.</p>`,
      wishlist: `<div class="big">⭐</div><h2>${renamed('wishlist') ? `Nothing in ${esc(prefs.views.wishlist)} yet` : 'Your wishlist is empty'}</h2><p>Add something with <b>+</b> and choose <b>${esc($('#wishOption').textContent)}</b>.</p>`,
      loaned: `<div class="big">🤝</div><h2>${renamed('loaned') ? `Nothing in ${esc(prefs.views.loaned)}` : 'Nothing is lent out'}</h2><p>Open an item and fill in <b>${esc(prefs.views.loaned)}</b> to keep track of who has it.</p>`,
    }[state.view];
    empty.hidden = false;
  } else if (!list.length && shownCats.length && !state.query && !viewItems.some(inCats)) {
    // Only empty categories shown: "Nothing in Games yet", "Nothing in Books or Games yet".
    const names = shownCats.map(id => esc(catOf(id).name));
    const icon = shownCats.length === 1 ? `<div class="big">${esc(catOf(shownCats[0]).icon)}</div>` : '';
    empty.innerHTML = `${icon}<h2>Nothing in ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]} yet</h2><p>Tap <b>+</b> to add the first one.</p>`;
    empty.hidden = false;
  } else if (!list.length) {
    empty.innerHTML = `<h2>Nothing matches</h2><p>Try a different search or filter.</p>`;
    empty.hidden = false;
  } else empty.hidden = true;
}

// ---------- item form ----------
const dlg = $('#itemDialog');
const form = $('#itemForm');

// The usual formats, then any of your own you've typed before (e.g. "Paperback", "PS5").
const formatList = () => [...FORMATS, ...[...new Set(live().map(i => i.format).filter(f => f && !FORMATS.includes(f)))].sort((a, b) => a.localeCompare(b))];

// With no format given (a new category of your own), "Other…" is chosen so you can type it.
function fillFormatSelect(value) {
  const sel = $('#formatSelect');
  const list = formatList();
  const custom = !value || !list.includes(value);
  sel.innerHTML = list.map(f => `<option${f === value ? ' selected' : ''}>${esc(f)}</option>`).join('') +
    `<option value="__other"${custom ? ' selected' : ''}>Other…</option>`;
  $('#customFormatField').hidden = !custom;
  $('#customFormat').value = custom ? value || '' : '';
}

// The format a new item starts with: the one you use most in that category, or the usual one for its kind
// ("Book" in a Books category).
function defaultFormat(cat) {
  const n = new Map();
  for (const i of live()) if (i.category === cat && i.format) n.set(i.format, (n.get(i.format) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] || KIND_FORMAT[kindOf(cat)] || (isBookCat(catOf(cat)) ? 'Book' : '');
}

// The category buttons and the Film & TV choices are built from your names each time the form opens.
function buildCategoryField() {
  const n = prefs.cats.length;
  const box = $('#categoryField');
  box.style.gridTemplateColumns = `repeat(${n <= 3 ? n : n === 4 ? 2 : 3}, 1fr)`;
  box.innerHTML = prefs.cats.map(c =>
    `<label><input type="radio" name="category" value="${esc(c.id)}"><span>${esc(c.name)}</span></label>`).join('');
}

// One row of tap choices. A choice this item has that's no longer in the list stays available, so saving doesn't drop it.
function choiceRowHTML(name, title, options, value, attrs = '', note = '') {
  const opts = [...options];
  if (value && !opts.some(o => o.value === value)) opts.push({ value, label: value });
  if (!opts.length) return '';
  const cols = opts.length <= 4 ? opts.length : 3;
  return `<div class="field"><span>${esc(title)}</span>
    <div class="segmented${cols === 4 ? ' four' : ''}" style="grid-template-columns:repeat(${cols},1fr)" role="radiogroup" aria-label="${esc(title)}">
      ${opts.map(o => `<label><input type="radio" name="${esc(name)}"${attrs} value="${esc(o.value)}"${o.value === value ? ' checked' : ''}><span>${esc(o.label)}</span></label>`).join('')}
    </div>${note}
  </div>`;
}

function buildLabelFields(src) {
  $('#labelFields').innerHTML = LABEL_FIELDS.map(f => {
    const { name, options } = prefs.labels[f];
    const live = f === 'style' && options.find(o => o.value === 'Live action');
    return choiceRowHTML(f, name, options, src[f], '', live
      ? `<small class="muted small">${esc(live.label)} = a live-action version of a cartoon, anime or game (e.g. The Lion King 2019, Sonic). Leave empty for ordinary films.</small>` : '');
  }).join('');
}

// The category's own choices (Version, Binding…), built for the category picked in the form. Switching
// to another category and back keeps what you chose, and a group both have (e.g. Audience) carries over.
let choiceMemo = {};
const choiceBox = () => $('#choiceFields');
const formChoices = () => Object.fromEntries([...choiceBox().querySelectorAll('input:checked')].map(r => [r.dataset.group, r.value]));
function buildChoiceFields(cat) {
  const box = choiceBox(), now = formChoices();
  for (const g of groupsIn(box.dataset.cat)) choiceMemo[g.id] = now[g.id] || '';
  box.dataset.cat = cat;
  const groups = groupsIn(cat);
  box.innerHTML = groups.map(g => choiceRowHTML(`choice_${g.id}`, g.name, g.options, choiceMemo[g.id], ` data-group="${esc(g.id)}"`)).join('');
  groups.forEach(g => { lastChecked[`choice_${g.id}`] = choiceMemo[g.id] || ''; });
}
const currentFormat = () => ($('#formatSelect').value === '__other' ? $('#customFormat').value.trim() : $('#formatSelect').value);

// The form's main picture: the cover when you made it the main one (or there's no photo), else the first photo.
const coverIsMain = () => !!state.cover && (state.coverMain || !state.photos.length);

function renderPhotos() {
  const coverMain = coverIsMain();
  const main = coverMain ? state.cover : state.photos[0];
  const prev = $('#photoPreview');
  prev.hidden = !main;
  if (main) prev.src = picURL(main); else prev.removeAttribute('src');
  $('#photoPlaceholder').hidden = !!main;
  $('#coverNote').hidden = !coverMain;
  $('#adjustPhotoBtn').hidden = !main;
  // Every picture once there's a photo, the main one first and marked; tap another to make it the main one.
  // Each is a real button (an iPhone ignores taps on plain boxes). Photos taken just now are long pieces of
  // text: they are handed to the images, not written into the HTML.
  const pics = state.photos.map((p, n) => ({ key: String(n), src: p, label: `Photo ${n + 1}`, remove: 'photo' }));
  if (state.cover && state.photos.length) pics.push({ key: 'cover', src: state.cover, label: 'Cover from the internet', remove: 'cover' });
  const mainKey = coverMain ? 'cover' : '0';
  pics.sort((a, b) => (b.key === mainKey) - (a.key === mainKey));
  const strip = $('#photoStrip');
  strip.innerHTML = state.photos.length ? pics.map(p => {
    const isMain = p.key === mainKey;
    return `<div class="ph${isMain ? ' main' : ''}">
      <button type="button" class="pick" data-main="${p.key}" aria-pressed="${isMain}" aria-label="${p.label}${isMain ? ' (the main picture)' : ': make it the main picture'}"><img alt=""></button>
      <button type="button" class="x" data-remove="${p.key}" aria-label="Remove ${p.remove}">×</button>
    </div>`;
  }).join('') : '';
  strip.querySelectorAll('[data-main]').forEach(b => {
    const k = b.dataset.main;
    b.querySelector('img').src = picURL(k === 'cover' ? state.cover : state.photos[+k]);
  });
}

// The details that fit the category picked in the form.
function updateCreatorLabel() {
  const cat = form.category.value, c = catOf(cat), film = isFilm(cat);
  $('#creatorLabel').textContent = c?.creator || 'Creator';
  $('#labelFields').hidden = !film;
  $('#filmGenreField').hidden = !film;
  $('#genreField').hidden = film;
  $('#subgenreField').hidden = film;
  if (choiceBox().dataset.cat !== cat) buildChoiceFields(cat);
  // The box set / series box: for the categories that have it, and for anything already in a set.
  $('#seriesField').hidden = !c?.series && !form.collection.value.trim();
  form.collection.placeholder = film ? 'e.g. Harry Potter Collection' : 'e.g. Harry Potter series';
  const taps = (film && LABEL_FIELDS.some(f => prefs.labels[f].options.length)) || !!choiceBox().children.length;
  $('#detailLegend').textContent = taps ? 'Optional. Tap a choice again to clear it.' : 'Optional';
}

// Tap choices (Film & TV labels and each category's own) can be cleared by tapping the selected one again.
const lastChecked = {};
function setFilmLabels(src) {
  LABEL_FIELDS.forEach(f => {
    form.querySelectorAll(`input[name=${f}]`).forEach(r => { r.checked = r.value === src[f]; });
    lastChecked[f] = src[f] || '';
  });
  form.collection.value = src.collection || '';
  form.genre.value = src.genre || '';
  form.film_genre.value = src.genre || '';
  form.subgenre.value = src.subgenre || '';
}
function onFilmLabelClick(e) {
  const r = e.target.closest('input[type=radio]');
  if (!r || !(LABEL_FIELDS.includes(r.name) || r.dataset.group)) return;
  if (lastChecked[r.name] === r.value) { r.checked = false; lastChecked[r.name] = ''; }
  else lastChecked[r.name] = r.value;
}

function setRadio(name, value) {
  const r = form.querySelector(`input[name=${name}][value="${CSS.escape(String(value))}"]`);
  if (r) r.checked = true;
  return !!r;
}

function checkDuplicatesLive() {
  const el = $('#dupWarning');
  const title = form.title.value.trim();
  if (!title && !form.barcode.value.trim()) { el.hidden = true; return; }
  const { exact, similar } = findDuplicates({ id: state.editing?.id, title, format: currentFormat(), barcode: form.barcode.value.trim() });
  const describe = i => `“${esc(i.title)}” (${esc(i.format)}${i.status === 'wishlist' ? ', on your wishlist' : ''})`;
  if (exact.length) {
    el.innerHTML = `⚠️ You already have ${exact.map(describe).join(', ')}.`;
    el.hidden = false;
  } else if (similar.length) {
    el.innerHTML = `ℹ️ You also have ${similar.map(describe).join(', ')}.`;
    el.hidden = false;
  } else el.hidden = true;
}

function openItem(item, prefill = null) {
  state.editing = item || null;
  form.reset();
  $('#formError').hidden = true;
  $('#onlineResults').hidden = true;
  $('#itemDialogTitle').textContent = item ? 'Edit item' : 'Add item';
  $('#deleteBtn').hidden = !item;
  const src = item || prefill || {};
  // Something found online (a scanned barcode) goes where it belongs, unless you're looking at a category of
  // your own (as when filling the form from a result); otherwise the category you're looking at.
  const here = onlyCat();
  const category = item ? item.category
    : (here && !catOf(here)?.builtin ? here : prefill && resultCategory(prefill, here)) || here || prefs.cats[0].id;
  fillSuggestions();
  buildCategoryField();
  setRadio('category', category);
  setRadio('status', src.status || (state.view === 'wishlist' ? 'wishlist' : 'owned'));
  // A found result's format only where it fits (no "CD" for a printed book).
  fillFormatSelect((item || kindOf(category) === src.category ? src.format : '') || defaultFormat(category));
  form.title.value = src.title || '';
  form.creator.value = src.creator || '';
  form.year.value = src.year || '';
  form.notes.value = src.notes || '';
  const hasMovie = prefs.labels.media_type.options.some(o => o.value === 'Movie');
  const labels = item ? src : { ...(hasMovie ? { media_type: 'Movie' } : {}), ...src };
  buildLabelFields(labels);
  setFilmLabels(labels);
  choiceBox().dataset.cat = '';
  choiceMemo = { ...(src.choices || {}) };
  buildChoiceFields(category);
  DETAIL_FIELDS.forEach(f => { form[f].value = src[f] ?? ''; });
  $('#moreDetails').open = DETAIL_FIELDS.slice(0, 6).some(f => src[f]);
  $('#loanDetails').open = !!src.loaned_to;
  state.photos = [...(src.photos || [])];
  state.cover = src.cover || null;
  state.coverMain = !!src.cover_main;
  pictureHealed = false;
  coverTurn++; // a cover still loading for the item shown before is let go
  // A new item's internet cover is shown once it has loaded, kept as a small picture (shop links can stop
  // working). Existing items are left as they are, so just opening one doesn't change it.
  if (!item && isWeb(state.cover)) { const url = state.cover; state.cover = null; useCover(url, true); }
  renderPhotos();
  updateCreatorLabel();
  checkDuplicatesLive();
  dlg.showModal();
  dlg.querySelector('.sheet-body').scrollTop = 0;
}

// Save runs once at a time: a quick second tap would otherwise add the same new item twice.
let savingItem = false;
async function saveItem(e) {
  e.preventDefault();
  if (savingItem) return;
  savingItem = true;
  try { await saveItemNow(); } finally { savingItem = false; }
}

async function saveItemNow() {
  const title = form.title.value.trim();
  const format = currentFormat();
  const err = $('#formError');
  if (!title) { err.textContent = 'Please enter a title.'; err.hidden = false; form.title.focus(); return; }
  if (!format) { err.textContent = 'Please enter the format name.'; err.hidden = false; $('#customFormat').focus(); return; }
  const barcode = form.barcode.value.replace(/\s/g, '');
  const { exact } = findDuplicates({ id: state.editing?.id, title, format, barcode });
  if (exact.length && !state.editing &&
      !confirm(`You already have “${exact[0].title}” (${exact[0].format}).\n\nSave this as another copy anyway?`)) return;
  // A cover from "Find details" or a barcode that is still loading is waited for, so it isn't lost.
  if (coverWait) { toast('Getting the cover…', 12000); await coverWait; }

  const year = parseInt(form.year.value, 10);
  const now = new Date().toISOString();
  const item = {
    ...(state.editing || { id: uuid(), created_at: now }),
    title,
    creator: form.creator.value.trim(),
    year: Number.isFinite(year) ? year : null,
    category: form.category.value,
    status: form.status.value,
    format,
    photos: state.photos.slice(0, MAX_PHOTOS),
    cover: state.cover,
    cover_main: (state.coverMain && !!state.cover && state.photos.length > 0) || null, // kept only when it matters
    notes: form.notes.value.trim(),
    deleted: false,
    updated_at: now,
    dirty: true,
  };
  DETAIL_FIELDS.forEach(f => { item[f] = form[f].value.trim() || null; });
  const film = isFilm(item.category);
  LABEL_FIELDS.forEach(f => { item[f] = film ? (form.querySelector(`input[name=${f}]:checked`)?.value || null) : null; });
  // The category's own choices. One of a group that isn't in the list any more (removed on another
  // device, say) is kept, unless the item moved to another category.
  const choices = formChoices();
  const known = new Set(groupsIn(item.category).map(g => g.id));
  if (state.editing?.category === item.category) {
    for (const [k, v] of Object.entries(state.editing.choices || {})) if (v && !known.has(k)) choices[k] = v;
  }
  item.choices = Object.keys(choices).length ? choices : null;
  item.collection = form.collection.value.trim() || null;
  item.genre = (film ? form.film_genre.value : form.genre.value).trim() || null;
  item.subgenre = film ? null : (form.subgenre.value.trim() || null);
  item.barcode = barcode || null;
  if (item.loaned_to && !item.loaned_date) item.loaned_date = today();
  if (!item.loaned_to) item.loaned_date = null;
  delete item.photo; // an old extra copy of the first photo (sync still sends one)
  await db.putItem(item);
  scheduleWarm(500);
  dlg.close();
  toast(state.editing ? 'Saved' : item.status === 'wishlist' ? `Added “${title}” to your wishlist` : `Added “${title}”`);
  // Only this item changes in the list (it is read back as stored, with its pictures as files).
  putInList((await db.getItem(item.id)) || item);
  if (!state.editing) showItem(item);
  scheduleSync();
}

// Switch off everything that narrows the list: search, the menus, the filter buttons and the categories
// picked on All. The tab, the view and the sort order stay.
function clearFilters() {
  Object.assign(state, { format: '', genre: '', inSet: false, query: '', labels: noLabels(), choices: {} });
  state.picked.clear();
  $('#search').value = '';
}

// After adding: if the new item is hidden by the tab, filters or search, switch to where it is, then scroll to it.
function showItem(item) {
  if (!paging.nodes.some(n => n.id === item.id)) {
    clearFilters();
    Object.assign(state, { view: item.status === 'wishlist' ? 'wishlist' : 'owned', category: item.category });
    render();
  }
  // It may be further down than the cards shown so far: those are added first. In a very big list it can
  // be thousands of cards further on; then the list stays as it is (the "Added" message still shows).
  const at = paging.nodes.findIndex(n => n.id === item.id);
  if (at >= paging.shown && at < paging.shown + 1000) showMore(at);
  const card = $('#grid').querySelector(`.item[data-id="${CSS.escape(item.id)}"]`);
  if (!card) return;
  card.scrollIntoView({ block: 'center' });
  // Cards on the way only get their real height once drawn, which can move it: centre it again after that.
  requestAnimationFrame(() => requestAnimationFrame(() => card.scrollIntoView({ block: 'center' })));
}

async function deleteItem() {
  const item = state.editing;
  if (!item || !confirm(`Delete “${item.title}”? This can't be undone.`)) return;
  const gone = { ...item, deleted: true, photos: [], cover: null, updated_at: new Date().toISOString(), dirty: true };
  delete gone.photo;
  await db.putItem(gone);
  dlg.close();
  toast('Deleted');
  putInList(gone);
  scheduleSync();
}

// Each new photo opens the adjuster first (crop, rotate, brightness). Cancel leaves that photo out.
async function onPhotosPicked(e) {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  const room = MAX_PHOTOS - state.photos.length;
  if (files.length > room) toast(`Up to ${MAX_PHOTOS} photos per item`);
  const take = files.slice(0, Math.max(0, room));
  for (let n = 0; n < take.length; n++) {
    let canvas;
    try { canvas = await fileToCanvas(take[n], 2400); } catch (err) { toast(err.message); continue; }
    const edited = await editPhoto(canvas, { note: take.length > 1 ? `Photo ${n + 1} of ${take.length}` : '' });
    if (!edited) continue;
    const first = !state.photos.length;
    state.photos.push(canvasToJpeg(edited, first ? 1200 : 900, first ? 0.8 : 0.74));
    renderPhotos();
  }
}

// "Adjust" on the big picture: edit the main picture (a photo, or the cover).
async function adjustMainPhoto() {
  const usePhoto = !coverIsMain() && state.photos.length > 0;
  const src = usePhoto ? state.photos[0] : state.cover;
  if (!src) return;
  let canvas;
  try {
    const img = await loadImage(picURL(src));
    canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    ctx.getImageData(0, 0, 1, 1); // fails if the website doesn't allow its picture to be changed
  } catch {
    return toast("This cover comes from a website that doesn't allow changes. Take a photo instead.");
  }
  const edited = await editPhoto(canvas);
  if (!edited) return;
  if (usePhoto) state.photos[0] = canvasToJpeg(edited, 1200, 0.82);
  else state.cover = canvasToJpeg(edited, 900, 0.82);
  renderPhotos();
}

function onPhotoStripClick(e) {
  const rm = e.target.closest('[data-remove]');
  if (rm) {
    if (rm.dataset.remove === 'cover') { state.cover = null; state.coverMain = false; }
    else state.photos.splice(+rm.dataset.remove, 1);
    return renderPhotos();
  }
  const pick = e.target.closest('[data-main]');
  if (!pick) return;
  if (pick.dataset.main === 'cover') state.coverMain = true;
  else {
    const n = +pick.dataset.main;
    if (n > 0) state.photos.unshift(...state.photos.splice(n, 1));
    state.coverMain = false;
  }
  renderPhotos();
}

// A category for printed books: one called Books (or My books), or one with a Binding choice.
const isBookCat = c => !!c && !c.builtin && (isBooksName(c.name) || c.groups.some(g => g.id === 'binding'));
const booksCatId = () => prefs.cats.find(isBookCat)?.id || '';
// What "Find details" searches for a category: its kind (films, music, audiobooks), books, or anything.
const searchKind = id => kindOf(id) || (isBookCat(catOf(id)) ? 'Books' : '');

// The category a found result goes to. A printed book goes to your Books category (Audiobooks if you have
// none); a book's barcode that doesn't say what it is stays in Audiobooks or Books when one of those is
// chosen, and otherwise counts as a book.
function resultCategory(r, current) {
  const books = booksCatId();
  if (r.category === 'Books') return books || 'Audiobooks';
  if (r.isbn && !r.category) return current && [books, 'Audiobooks'].includes(current) ? current : books || 'Audiobooks';
  return catOf(r.category) ? r.category : '';
}

// Fill the form from an online result. Only empty fields are filled unless overwrite is true.
async function applyResult(r, overwrite = false) {
  const set = (input, value) => { if (value != null && value !== '' && (overwrite || !input.value)) input.value = value; };
  set(form.title, r.title);
  set(form.creator, r.creator);
  set(form.year, r.year);
  if (r.barcode) form.barcode.value = r.barcode;
  // The result's category (Film & TV, Music, Audiobooks, or your Books) is only used while one of the
  // three built-in ones is chosen: a category of your own stays as it is.
  const target = resultCategory(r, form.category.value);
  if (target && target !== form.category.value && (overwrite || !state.editing) && catOf(form.category.value)?.builtin && setRadio('category', target)) updateCreatorLabel();
  // Its format only where it fits (no "CD" for a printed book, or in a category of your own).
  if (r.format && (overwrite || !state.editing) && kindOf(form.category.value) === r.category) fillFormatSelect(r.format);
  // Choices it knows, such as a book's binding, where the category has them and none is picked yet.
  for (const [g, v] of Object.entries(r.choices || {})) {
    const radio = form.querySelector(`input[name="choice_${CSS.escape(g)}"][value="${CSS.escape(v)}"]`);
    if (radio && (overwrite || !form.querySelector(`input[name="choice_${CSS.escape(g)}"]:checked`))) { radio.checked = true; lastChecked[`choice_${g}`] = v; }
  }
  if (r.subgenre && !form.subgenre.value) form.subgenre.value = r.subgenre;
  if (r.genre) {
    const input = isFilm(form.category.value) ? form.film_genre : form.genre;
    if (overwrite || !input.value) input.value = r.genre;
  }
  ['media_type', 'style'].forEach(f => {
    if (!r[f]) return;
    const current = form.querySelector(`input[name=${f}]:checked`)?.value;
    if (overwrite || !current || (f === 'media_type' && current === 'Movie' && !state.editing)) {
      const radio = form.querySelector(`input[name=${f}][value="${r[f]}"]`);
      if (radio) { radio.checked = true; lastChecked[f] = r[f]; }
    }
  });
  checkDuplicatesLive();
  // The cover follows once it has loaded (Save waits for it), so the details show straight away.
  if (r.cover) useCover(r.cover);
}

// An internet cover takes its place only once it has loaded (kept as a small picture where the site
// allows it), so a dead link never replaces the picture you had. If another result is tapped, or the
// form is closed, before it has loaded, it is let go.
let coverTurn = 0, coverWait = null;
function useCover(url, quiet = false) {
  const p = loadCover(url, quiet);
  coverWait = p;
  p.finally(() => { if (coverWait === p) coverWait = null; });
  return p;
}
async function loadCover(url, quiet) {
  const turn = ++coverTurn;
  const data = await coverToDataURL(url);
  const ok = !!data || await canLoad(url);
  if (turn !== coverTurn || !dlg.open) return;
  if (ok) { state.cover = data || url; renderPhotos(); }
  else if (!quiet) toast(state.cover || state.photos.length ? "That cover couldn't be loaded, so your picture stays as it was." : "That cover couldn't be loaded.");
}

async function findDetails() {
  const q = form.title.value.trim();
  const box = $('#onlineResults');
  if (!q) { toast('Type a title first'); form.title.focus(); return; }
  if (!navigator.onLine) { toast('You are offline. Finding details needs internet.'); return; }
  box.hidden = false;
  box.innerHTML = '<p class="muted">Searching…</p>';
  const results = await searchOnline(q, searchKind(form.category.value));
  if (!results.length) { box.innerHTML = '<p class="muted">Nothing found online. Check the spelling, or fill the details in yourself.</p>'; return; }
  box.innerHTML = results.map((r, n) => `
    <button type="button" class="result" data-n="${n}">
      ${r.cover ? `<img src="${esc(r.cover)}" alt="" loading="lazy">` : '<span class="noimg">?</span>'}
      <span><b>${esc(r.title)}</b><small>${esc([r.creator, r.year, r.source].filter(Boolean).join(' · '))}</small>${r.detail ? `<small>${esc(r.detail)}</small>` : ''}</span>
    </button>`).join('') + '<p class="muted small">Tap the right one to fill in the details.</p>';
  box.onclick = async e => {
    const b = e.target.closest('.result'); if (!b) return;
    box.hidden = true;
    await applyResult(results[+b.dataset.n], true);
    toast('Details filled in');
  };
}

// "Scan barcode" at the top of the form: the barcode, and the details found for it online.
// The scan button in the Barcode box does the same on an empty form; once a title is typed in, it only
// fills in the barcode, so nothing already chosen or typed (category, format, title…) changes.
async function scanInForm(e) {
  const codeOnly = e?.currentTarget?.id === 'barcodeScanBtn' && !!form.title.value.trim();
  const r = await openScanner({ photo: false, title: 'Scan barcode' });
  if (!r || r.type !== 'barcode') return;
  form.barcode.value = r.code;
  $('#moreDetails').open = true;
  checkDuplicatesLive();
  if (codeOnly) { toast(`Barcode ${r.code} added`); return; }
  if (!navigator.onLine) { toast(`Barcode ${r.code} saved. You're offline, so type the title yourself.`, 4000); return; }
  toast('Looking up the barcode…', 8000);
  const found = await lookupBarcode(r.code);
  if (found) { await applyResult(found); toast(`Found: ${found.title}`); }
  else toast(`Barcode ${r.code} saved, but no details were found online. Type the title and try "Find details".`, 5000);
}

// ---------- "Do I already have it?" ----------
const matchDlg = $('#matchDialog');
const matchBody = $('#matchBody');

function matchListHTML(list) {
  return `<div class="match-list">${list.map(({ item, score }) => `
    <button type="button" class="match" data-id="${esc(item.id)}">
      ${thumbHTML(item, '')}
      <span><b>${esc(item.title)}</b>
        <small>${esc([item.creator, item.year].filter(Boolean).join(' · '))}</small>
        <small>${esc(item.format)} · ${item.status === 'wishlist' ? '⭐ On your wishlist' : item.loaned_to ? `Lent to ${esc(item.loaned_to)}` : 'In your collection'}${score && score < 0.8 ? ' · possible match' : ''}</small>
      </span>
    </button>`).join('')}</div>`;
}

function showMatches({ icon, heading, text, list = [], extra = '' }) {
  matchBody.innerHTML = `<div class="match-head"><div class="big">${icon}</div><h3>${heading}</h3>${text ? `<p>${text}</p>` : ''}</div>${list.length ? matchListHTML(list) : ''}${extra}`;
  matchBody.querySelectorAll('img[data-local]').forEach(img => {
    const hit = list.find(m => m.item.id === img.closest('[data-id]')?.dataset.id);
    if (hit) img.src = picURL(imageOf(hit.item), hit.item.id);
  });
  if (!matchDlg.open) matchDlg.showModal();
}

function addButtons(prefill) {
  state.prefill = prefill;
  return `<div class="row"><button type="button" class="btn" data-add="owned">Add to collection</button><button type="button" class="btn ghost" data-add="wishlist">Add to wishlist</button></div>
    <button type="button" class="btn ghost wide" data-rescan>Scan something else</button>`;
}

async function checkByCamera() {
  const r = await openScanner({ photo: true, title: 'Do I already have it?' });
  if (!r) return;
  if (r.type === 'barcode') return checkBarcode(r.code);
  return checkPhoto(r.canvas);
}

async function checkBarcode(code) {
  const hits = live().filter(i => i.barcode === code);
  if (hits.length) {
    const wish = hits.every(i => i.status === 'wishlist');
    return showMatches({ icon: wish ? '⭐' : '✅', heading: wish ? "It's on your wishlist" : 'You already have it', list: hits.map(item => ({ item })), extra: '<button type="button" class="btn ghost wide" data-rescan>Scan something else</button>' });
  }
  showMatches({ icon: '🔎', heading: 'Checking…', text: `Barcode ${esc(code)} isn't saved on any of your items. Looking it up…` });
  const found = navigator.onLine ? await lookupBarcode(code) : null;
  if (!matchDlg.open) return; // closed while looking it up
  const prefill = found ? { ...found, barcode: code } : { barcode: code };
  const similar = found ? (await textMatches(`${found.title} ${found.creator}`)).filter(m => m.score >= 0.8) : [];
  if (!matchDlg.open) return;
  if (similar.length) {
    return showMatches({ icon: '🤔', heading: 'You may already have it', text: `This barcode is <b>${esc(found.title)}</b>${found.creator ? ` by ${esc(found.creator)}` : ''}. You have:`, list: similar, extra: addButtons(prefill) });
  }
  showMatches({
    icon: '🆕', heading: "You don't have this yet",
    text: found ? `<b>${esc(found.title)}</b>${found.creator ? ` · ${esc(found.creator)}` : ''}${found.year ? ` · ${found.year}` : ''}`
      : navigator.onLine ? `Barcode ${esc(code)}: no details found online.` : `Barcode ${esc(code)}. You're offline, so details can't be looked up.`,
    extra: addButtons(prefill),
  });
}

async function checkPhoto(canvas) {
  const bar = p => { const el = $('#ocrBar'); if (el) el.style.width = `${Math.round(p * 100)}%`; };
  const progress = '<div class="progress"><div id="ocrBar"></div></div>';

  // 1. Compare with the pictures of your items (best for covers, works offline).
  let visual = [], notReady = 0;
  if (live().some(i => refImages(i).length)) {
    showMatches({ icon: '🔍', heading: 'Comparing with your photos…', text: 'The first time takes longer while your photos are prepared.', extra: progress });
    try {
      const query = await photoFeatures(canvas);
      await loadFeatureMeta();
      const todo = [];
      const pics = await currentPictures(todo);
      notReady = await prepareFingerprints(todo, p => bar(0.4 * p));
      if (!matchDlg.open) return;
      const progress = p => bar(0.4 + 0.6 * p);
      let found;
      try {
        found = await scanInWorker(query, pics, progress);
      } catch (err) {
        if (!matchDlg.open) return;
        if (err !== WORKER_OFF) console.warn('Scan in the background thread', err);
        found = await findMatches(query, {
          total: pics.size,
          each: db.eachQuick,
          use: rec => !rec.failed && pics.get(rec.key) === rec.sig && featuresUpToDate(rec),
          full: db.getFeatures,
        }, progress);
      }
      const best = new Map();
      for (const m of found) best.set(m.item, Math.max(best.get(m.item) || 0, m.score));
      visual = [...best].map(([id, score]) => ({ item: state.items[itemAt(id)], score })).filter(v => v.item && !v.item.deleted);
    } catch (err) { console.warn('Visual matching', err); }
    if (!matchDlg.open) return; // closed meanwhile
  }
  const later = notReady ? ` (${notReady} of your pictures are still being prepared, so they weren't compared this time.)` : '';
  const strong = visual.filter(v => v.score >= STRONG).sort((a, b) => b.score - a.score);
  if (strong.length) {
    const wish = strong[0].item.status === 'wishlist';
    return showMatches({ icon: wish ? '⭐' : '✅', heading: wish ? "It's on your wishlist" : 'You already have it', text: 'Recognised from your photos.', list: strong.map(v => ({ item: v.item })), extra: '<button type="button" class="btn ghost wide" data-rescan>Scan something else</button>' });
  }

  // 2. Read the text on the cover (helps for items without a photo).
  showMatches({ icon: '📖', heading: 'Reading the cover…', text: 'This takes a few seconds (longer the first time).', extra: progress });
  bar(0);
  let text = '';
  try {
    text = await readText(canvas, m => { if (m.status === 'recognizing text') bar(m.progress); });
  } catch (err) {
    console.warn(err);
    if (!matchDlg.open) return;
    return showMatches({ icon: '⚠️', heading: "Couldn't read the photo", text: navigator.onLine ? 'Please try again.' : 'The text reader has to be downloaded once with internet. Try again when you are online.', extra: '<button type="button" class="btn ghost wide" data-rescan>Try again</button>' });
  }
  if (!matchDlg.open) return; // closed while reading
  const merged = new Map();
  for (const m of await textMatches(text)) merged.set(m.item.id, m);
  if (!matchDlg.open) return;
  for (const v of visual) if (!merged.has(v.item.id)) merged.set(v.item.id, { item: v.item, score: 0.6 });
  const matches = [...merged.values()].sort((a, b) => b.score - a.score);
  const lines = text.split('\n').map(l => l.trim()).filter(l => /[a-z]{3}/i.test(l));
  const guess = lines.sort((a, b) => b.replace(/[^a-z]/gi, '').length - a.replace(/[^a-z]/gi, '').length)[0] || '';
  const prefill = { title: guess.replace(/[^\p{L}\p{N} '&:!?.,-]/gu, '').trim().slice(0, 80), photos: [canvasToJpeg(canvas, 1200)] }; // (only made now: it takes a moment)
  const readBox = text.trim() ? `<details class="more"><summary>Text read from the photo</summary><pre class="ocr-text">${esc(text.trim())}</pre></details>` : '';
  if (matches.length && matches[0].score >= 0.8) {
    const wish = matches[0].item.status === 'wishlist';
    return showMatches({ icon: wish ? '⭐' : '✅', heading: wish ? 'Looks like it\'s on your wishlist' : 'Looks like you already have it', list: matches, extra: readBox + '<button type="button" class="btn ghost wide" data-rescan>Scan something else</button>' });
  }
  if (matches.length) {
    return showMatches({ icon: '🤔', heading: 'Possibly one of these', text: `Tap one to check it. If none is right, you probably don't have it.${later}`, list: matches, extra: readBox + addButtons(prefill) });
  }
  showMatches({
    icon: '🆕',
    heading: 'No match in your collection',
    text: `Nothing you own looks like this cover.${later} For the most reliable check, scan the barcode, or photograph the front cover so it fills the screen.`,
    extra: readBox + addButtons(prefill),
  });
}

// ---------- settings / sync ----------
const settings = $('#settingsDialog');
const STATUS_TEXT = { local: 'On this device', offline: 'Offline', syncing: 'Syncing…', synced: 'Synced', error: 'Sync problem' };
let lastError = '';

function setBadge(status, detail) {
  const b = $('#syncBadge');
  b.dataset.state = status;
  b.textContent = STATUS_TEXT[status] || status;
  lastError = status === 'error' ? (detail?.message || 'Unknown error') : '';
}

sync.onStatus(async (status, detail) => {
  setBadge(status, detail);
  if (status === 'synced') {
    // Many items sent at once (after importing a backup, say) are read back in one go.
    if (detail?.changed || (detail?.pushed?.length || 0) > 200) {
      const editing = state.editing;
      await load(); scheduleWarm();
      // The item open in the form gets the new copies of its pictures too.
      const now = editing && dlg.open && state.items[itemAt(editing.id)];
      if (now) swapFormPictures(pictureSwaps(editing, now));
    } else {
      // Nothing came down from the cloud: only the items just sent up change (they are no longer waiting).
      for (const p of detail?.pushed || []) {
        const item = state.items[itemAt(p.id)];
        if (item && item.updated_at === p.updated_at) item.dirty = false;
      }
      // Sending them saved them again, so their pictures are new copies now.
      freshPictures((detail?.pushed || []).map(p => p.id));
    }
  }
  if (settings.open) refreshSettings();
});

// An iPhone keeps each stored picture as a file that is replaced whenever its item is saved again (sync
// does that just after sending an item), and a picture read before then stops working there: it shows
// as broken. So when that happens the pictures in memory are swapped for the new copies: in the list (in
// place, so nothing has to be sorted or redrawn), on the cards showing them, and in the form if it's open.
// A picture that fails to show anyway gets the same repair (see wirePictureRepair).
function pictureSwaps(old, fresh, swaps = new Map()) {
  const pair = (a, b) => { if (isBlob(a) && isBlob(b) && a !== b && picSig(a) === picSig(b)) swaps.set(a, b); };
  (old.photos || []).forEach((p, n) => pair(p, fresh.photos?.[n]));
  pair(old.cover, fresh.cover);
  return swaps;
}
async function freshPictures(ids) {
  const swaps = new Map();
  for (const id of ids) {
    const item = state.items[itemAt(id)];
    if (!item || !(item.photos.some(isBlob) || isBlob(item.cover))) continue;
    const fresh = await db.getItem(id).catch(() => null);
    if (!fresh) continue;
    const found = pictureSwaps(item, normalizeItem(fresh), new Map());
    if (!found.size) continue;
    item.photos = item.photos.map(p => found.get(p) || p);
    if (found.has(item.cover)) item.cover = found.get(item.cover);
    for (const img of document.querySelectorAll(`#grid [data-id="${CSS.escape(id)}"] img[data-local]`)) img.src = picURL(imageOf(item), item.id);
    found.forEach((b, a) => swaps.set(a, b));
  }
  swapFormPictures(swaps);
}
function swapFormPictures(swaps) {
  if (!swaps.size || !dlg.open) return;
  state.photos = state.photos.map(p => swaps.get(p) || p);
  if (swaps.has(state.cover)) state.cover = swaps.get(state.cover);
  renderPhotos();
}
// Once per opening of the form: a picture in it that doesn't show is read again from storage.
let pictureHealed = false;
function wirePictureRepair() {
  $('#grid').addEventListener('error', e => {
    const img = e.target;
    if (img.tagName !== 'IMG' || !img.dataset.local || img.dataset.healed) return;
    img.dataset.healed = '1';
    const id = img.closest('[data-id]')?.dataset.id;
    if (id) freshPictures([id]);
  }, true);
  $('#itemDialog').addEventListener('error', e => {
    if (e.target.tagName !== 'IMG' || pictureHealed || !state.editing || !e.target.src.startsWith('blob:')) return;
    pictureHealed = true;
    freshPictures([state.editing.id]);
  }, true);
}

let syncTimer;
function scheduleSync(delay = 1500) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync.syncNow().catch(() => {}), delay);
}

async function fillConfigInputs() {
  const cfg = await sync.getConfig();
  $('#cfgUrl').value = cfg.url;
  $('#cfgKey').value = cfg.anonKey;
}

async function refreshSettings() {
  const items = live().filter(owned);
  fillProfileCard();
  refreshGenreCard();
  refreshPicCard();
  const byCat = prefs.cats.map(c => [c.name, items.filter(i => i.category === c.id).length]).filter(([, n], k) => n || prefs.cats[k].builtin);
  const byFormat = Object.entries(items.reduce((m, i) => (m[i.format] = (m[i.format] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]);
  const wish = live().length - items.length;
  const lent = items.filter(i => i.loaned_to).length;
  const spent = items.reduce((s, i) => s + (parseFloat(String(i.price || '').replace(',', '.')) || 0), 0);
  $('#stats').innerHTML = [['Owned', items.length], ...byCat, [prefs.views.wishlist, wish], [prefs.views.loaned, lent], ...byFormat]
    .map(([k, v]) => `<div class="stat"><b>${v}</b><span>${esc(k)}</span></div>`).join('') +
    (spent ? `<div class="stat"><b>${spent.toFixed(2)}</b><span>Total paid</span></div>` : '');

  const cfg = await sync.getConfig();
  const session = await sync.getSession();
  const configured = sync.isConfigured(cfg);
  $('#syncSetup').hidden = configured && !state.editConfig;
  $('#signInForm').hidden = !configured || !!session || state.editConfig;
  $('#signedIn').hidden = !configured || !session || state.editConfig;
  if (session) {
    $('#accountEmail').textContent = session.email || 'your account';
    const last = await db.getMeta('lastSync');
    const pending = state.items.filter(i => i.dirty).length;
    $('#lastSync').textContent = (lastError ? `Last attempt failed: ${lastError} ` : '') +
      (last ? `Last synced ${new Date(last).toLocaleString()}.` : 'Not synced yet.') +
      (pending ? ` ${pending} change${pending > 1 ? 's' : ''} waiting to upload.` : '');
  }

  let info = 'Everything is stored on this device and works without internet.';
  if (navigator.storage?.estimate) {
    const { usage } = await navigator.storage.estimate();
    if (usage) info += ` Using about ${(usage / 1024 / 1024).toFixed(1)} MB.`;
  }
  if (navigator.storage?.persisted && !(await navigator.storage.persisted())) {
    info += ' Tip: install the app to your home screen so the device keeps your data safe.';
  }
  $('#storageInfo').textContent = info;
  $('#appVersion').textContent = APP_VERSION;
}

// ---------- film genres ----------
// Films and series without a genre can have one looked up on Wikipedia / Wikidata, all at once.
// Only empty genres are filled; anything you set yourself is never changed.
let genreRun = null;
const filmsWithoutGenre = () => live().filter(i => isFilm(i.category) && !i.genre);

function refreshGenreCard() {
  const missing = filmsWithoutGenre().length;
  $('#genreCard').hidden = !missing && !genreRun;
  if (genreRun) return;
  $('#genreProgress').hidden = true;
  $('#genreFillBtn').textContent = 'Fill in genres';
  $('#genreInfo').textContent = `${missing} film${missing === 1 ? '' : 's'} and series ${missing === 1 ? 'has' : 'have'} no genre yet. ` +
    'The app can look them up on Wikipedia and fill them in (a minute or two, needs internet). You can change any of them afterwards.';
}

async function fillGenres() {
  if (genreRun) { genreRun.stopped = true; $('#genreFillBtn').textContent = 'Stopping…'; return; }
  const films = filmsWithoutGenre();
  if (!films.length) return;
  if (!navigator.onLine) return toast('You are offline. Looking up genres needs internet.');
  const run = genreRun = { stopped: false };
  const bar = $('#genreProgress');
  bar.hidden = false; bar.firstElementChild.style.width = '0%';
  $('#genreFillBtn').textContent = 'Stop';
  let found = new Map();
  try {
    found = await findFilmGenres(films.map(f => ({ id: f.id, title: f.title, year: f.year, media_type: f.media_type })), {
      stop: () => run.stopped,
      onProgress: (done, total) => {
        bar.firstElementChild.style.width = `${Math.round(100 * done / total)}%`;
        $('#genreInfo').textContent = done < total - 1 ? `Looking up ${done + 1} of ${films.length}…` : 'Almost done…';
      },
    });
    // Save into the latest copy of each item, and only where there is still no genre.
    const current = new Map((await db.allItems()).map(i => [i.id, i]));
    const now = new Date().toISOString();
    const updates = [];
    for (const [id, genre] of found) {
      const cur = current.get(id);
      if (cur && !cur.deleted && !cur.genre) updates.push({ ...cur, genre, updated_at: now, dirty: true });
    }
    await db.putItems(updates);
    putInList(updates);
    toast(updates.length ? `Added a genre to ${updates.length} of ${films.length}. Tap an item to change its genre.`
      : run.stopped ? 'Stopped' : 'No genres were found. Please try again later.', 5000);
    if (updates.length) scheduleSync();
  } catch (err) {
    toast(`Looking up genres stopped: ${err.message}`);
  } finally {
    genreRun = null;
    refreshGenreCard();
  }
}

// ---------- missing pictures ----------
// Items with no photo and no cover, one at a time, with the covers found online for each: you tap the
// right one or skip. Nothing is saved without a tap (picked automatically, it was too often a different
// album, book or film with the same name).
let picRun = null; // { list, at, found, choices, picked, last, busy, token }
const itemsWithoutPicture = () => live().filter(i => !i.photos?.length && !i.cover && searchKind(i.category))
  .sort((a, b) => byKey(a.title, b.title));

function refreshPicCard() {
  const n = itemsWithoutPicture().length;
  $('#picCard').hidden = !n;
  $('#picInfo').textContent = `${n} item${n === 1 ? ' has' : 's have'} no picture. Go through them one at a time and tap ` +
    'the right cover from the ones found online, or skip. Nothing is saved without your tap (needs internet).';
}

// How alike two names are: the share of their words in common (small words like "the" don't count).
const SMALL_WORDS = new Set(['the', 'a', 'an', 'and', 'of', 'in', 'on', 'to', 'for', 'by', 'la', 'le', 'les', 'de']);
const nameWords = s => new Set(norm(s).replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(w => w && !SMALL_WORDS.has(w)));
function alike(a, b) {
  const A = nameWords(a), B = nameWords(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.max(A.size, B.size);
}
const vagueCreator = s => !s || /^(various( artists)?|unknown( artist)?|v\.?a\.?)$/i.test(s.trim());

// The covers found online for one item, the closest match first.
async function coverChoices(item, query = '') {
  const kind = searchKind(item.category);
  const queries = query ? [query] : [...new Set([
    kind !== 'Movies' && !vagueCreator(item.creator) ? `${item.title} ${item.creator}` : null,
    item.title, item.title.split(' – ')[0],
  ].filter(Boolean))].slice(0, 2);
  const lists = await Promise.all(queries.map(q => searchOnline(q, kind).catch(() => [])));
  const seen = new Set();
  return lists.flat().filter(r => r.cover && !seen.has(r.cover) && seen.add(r.cover))
    .map(r => ({ ...r, score: 2 * alike(item.title, r.title) + (vagueCreator(item.creator) ? 0 : alike(item.creator, r.creator)) +
      (item.year && r.year && +item.year === +r.year ? 0.5 : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
}
const choicesFor = (run, item) => {
  if (!run.found.has(item.id)) run.found.set(item.id, coverChoices(item));
  return run.found.get(item.id);
};

function findPictures() {
  const list = itemsWithoutPicture();
  if (!list.length) return;
  if (!navigator.onLine) return toast('You are offline. Finding pictures needs internet.');
  picRun = { list, at: 0, found: new Map(), choices: [], picked: new Set(), last: null, busy: false, token: null };
  $('#picDialog').showModal();
  showPicItem();
}

const undoBar = run => run.last
  ? `<div class="pic-undo"><span>Picture saved for “${esc(run.last.before.title)}”.</span><button type="button" class="link" data-pic="undo">Undo</button></div>` : '';
const NO_COVERS = '<p class="muted">No covers found (or the catalogues didn\'t answer). Tap Search to try again, try other words ' +
  '(fewer words, or the artist or author), or skip. For compilations, a photo of the case works best.</p>';

async function showPicItem(query = '') {
  const run = picRun, item = run?.list[run.at];
  if (!run) return;
  if (!item) return showPicEnd();
  const token = run.token = {};
  $('#picStep').textContent = `${run.at + 1} of ${run.list.length}`;
  $('#picBody').innerHTML = `${undoBar(run)}
    <div class="pic-item">
      <span class="pic-icon" aria-hidden="true">${esc(FORMAT_ICON[item.format] || catOf(item.category)?.icon || '💿')}</span>
      <span><b>${esc(item.title)}</b><small>${esc([item.creator, item.year, item.format].filter(Boolean).join(' · '))}</small></span>
    </div>
    <form class="pic-search"><input name="q" type="search" value="${esc(query || item.title)}" aria-label="Search for" autocomplete="off" enterkeyhint="search">
      <button type="submit" class="btn ghost">Search</button></form>
    <div class="pic-grid" aria-live="polite"><p class="muted">Looking for covers…</p></div>
    <p class="muted small">Tap the cover that matches your copy. Another edition can look a little different.</p>
    <div class="row pic-actions"><button type="button" class="btn ghost" data-pic="back"${run.at ? '' : ' disabled'}>Back</button>
      <button type="button" class="btn" data-pic="skip">Skip</button></div>`;
  // Wait a moment first: items you skip straight past aren't searched for (the catalogues turn away too many questions at once).
  if (!query && !run.found.has(item.id)) {
    await new Promise(r => setTimeout(r, 350));
    if (picRun !== run || run.token !== token) return;
  }
  const choices = await (query ? coverChoices(item, query) : choicesFor(run, item));
  if (picRun !== run || run.token !== token) return; // moved on meanwhile
  if (!choices.length) run.found.delete(item.id); // asked again if you come back to it
  run.choices = choices;
  // Get the next one ready while you look at this one.
  const next = run.list[run.at + 1];
  if (next) choicesFor(run, next);
  const grid = $('#picBody .pic-grid');
  if (!grid) return;
  grid.innerHTML = choices.length ? choices.map((r, n) => `
    <button type="button" class="pic-pick" data-n="${n}">
      <img src="${esc(r.cover)}" alt="" loading="lazy" decoding="async">
      <b>${esc(r.title)}</b>
      <small>${esc([r.creator, r.year].filter(Boolean).join(' · '))}</small>
      <small>${esc(r.source || '')}</small>
    </button>`).join('') : NO_COVERS;
}

function showPicEnd() {
  const run = picRun, n = run.picked.size, left = itemsWithoutPicture().length;
  run.token = {}; // a search still under way for the last item is ignored
  $('#picStep').textContent = '';
  $('#picBody').innerHTML = `${undoBar(run)}
    <div class="match-head"><div class="big">${n ? '🖼️' : '👍'}</div>
      <h3>${n ? `Added ${n} picture${n === 1 ? '' : 's'}` : 'All done'}</h3>
      <p>${n ? 'You can change any of them by opening the item.' : 'No pictures were added.'}
        ${left ? `${left} item${left === 1 ? '' : 's'} still ${left === 1 ? 'has' : 'have'} no picture: a photo of the case works best for those.` : ''}</p>
    </div>
    <button type="button" class="btn wide" data-pic="close">Done</button>`;
}

async function pickPicture(n, tile) {
  const run = picRun, item = run?.list[run.at], r = run?.choices[n];
  if (!r || run.busy) return;
  run.busy = true;
  tile.classList.add('saving');
  try {
    // Save into the latest copy, and only if it still has no picture (or one you picked just now).
    const before = await db.getItem(item.id);
    if (!before || before.deleted) toast('That item was deleted meanwhile');
    else if (before.photos?.length || (before.cover && !run.picked.has(item.id))) toast('That item has a picture now');
    else {
      // Kept as a small picture on the device, as when adding an item (shop links can stop working).
      const cover = (await coverToDataURL(r.cover)) || r.cover;
      const saved = { ...before, cover, updated_at: new Date().toISOString(), dirty: true };
      await db.putItem(saved);
      putInList((await db.getItem(item.id)) || saved);
      run.picked.add(item.id);
      run.last = { before, at: run.at };
      scheduleSync();
    }
  } catch (err) {
    toast(`The picture could not be saved: ${err.message}`);
    tile.classList.remove('saving');
    run.busy = false;
    return;
  }
  run.busy = false;
  if (picRun !== run) return;
  run.at++;
  showPicItem();
}

async function undoPicture() {
  const run = picRun, last = run?.last;
  if (!last) return;
  run.last = null;
  const restored = { ...last.before, updated_at: new Date().toISOString(), dirty: true };
  await db.putItem(restored);
  putInList(restored);
  if (!restored.cover) run.picked.delete(restored.id);
  scheduleSync();
  run.at = last.at;
  showPicItem();
}

function wirePictures() {
  const body = $('#picBody');
  $('#picFindBtn').addEventListener('click', findPictures);
  body.addEventListener('click', e => {
    const run = picRun;
    if (!run) return;
    const tile = e.target.closest('.pic-pick');
    if (tile) return pickPicture(+tile.dataset.n, tile);
    const act = e.target.closest('[data-pic]')?.dataset.pic;
    if (act === 'skip' || act === 'back') {
      if (run.busy) return;
      run.at = act === 'skip' ? run.at + 1 : Math.max(0, run.at - 1);
      run.last = null;
      showPicItem();
    } else if (act === 'undo') undoPicture();
    else if (act === 'close') $('#picDialog').close();
  });
  body.addEventListener('submit', e => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (q && picRun) showPicItem(q);
  });
  // A cover that doesn't load (some catalogues list albums without one) is left out.
  body.addEventListener('error', e => {
    if (e.target.tagName !== 'IMG') return;
    const grid = e.target.closest('.pic-grid');
    e.target.closest('.pic-pick')?.remove();
    if (grid && !grid.querySelector('.pic-pick')) grid.innerHTML = NO_COVERS;
  }, true);
  $('#picDialog').addEventListener('close', () => {
    if ($('#picDialog').open) return; // a late "close" from the last time: it has been opened again since
    picRun = null;
    if ($('#settingsDialog').open) refreshSettings();
    scheduleWarm();
  });
}

function showAuthError(msg) {
  const el = $('#authError');
  el.textContent = msg || ''; el.hidden = !msg;
}

async function withBusy(btn, fn) {
  btn.disabled = true; showAuthError('');
  try { await fn(); } catch (err) { showAuthError(err.message); } finally { btn.disabled = false; }
}

async function saveFile(blob, name, title) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// A backup bigger than this is made as several files (…-part1.json, …-part2.json), each made and saved
// before the next: one file of gigabytes (tens of thousands of photos) comes out broken on many devices.
// Import backup takes all the parts at once.
const BACKUP_PART = 400e6;

async function exportBackup() {
  const { dirty, ...settings } = settingsRec; // your profile and names come along too
  const head = JSON.stringify({ app: 'media-shelf', version: 2, exported_at: new Date().toISOString(), settings });
  const all = (await db.allItems()).filter(i => !i.deleted);
  const busy = all.length > 2000;
  if (busy) toast('Making the backup…', 600000);
  // The file is put together a few items at a time, with their pictures as text, so even a very big
  // collection never needs all its pictures in memory at once.
  let chunks, size, first, part = 0;
  const begin = () => { chunks = [`${head.slice(0, -1)},"items":[\n`]; size = 0; first = true; };
  const save = async last => {
    chunks.push('\n]}');
    const file = new Blob(chunks, { type: 'application/json' });
    chunks = null;
    part++;
    if (busy) $('#toast').hidden = true;
    await saveFile(file, `media-shelf-backup-${today()}${last && part === 1 ? '' : `-part${part}`}.json`, 'Media Shelf backup');
    if (!last) toast(`Part ${part} of the backup is saved. Making part ${part + 1}…`, 600000);
  };
  begin();
  for (let k = 0; k < all.length; k += 25) {
    // 25 at a time: reading the pictures one by one took most of the time.
    let parts = [];
    for (const { dirty: _, ...rest } of await Promise.all(all.slice(k, k + 25).map(itemAsText))) {
      const text = JSON.stringify(rest);
      if (!first && size + text.length > BACKUP_PART) {
        chunks.push(new Blob(parts)); parts = [];
        await save(false);
        begin();
      }
      parts.push((first ? '' : ',\n') + text);
      first = false;
      size += text.length;
    }
    chunks.push(new Blob(parts)); // a few megabytes at a time: more at once held up the page
  }
  await save(true);
}

// The collection as an Excel file. Its first tab, "Media Shelf", works like the app: the same menus along
// the top (Collection / Wishlist / Lent out, the categories, format, genre, sort, search, the Film & TV
// labels, each category's own choices and box sets) and the list they give underneath, in exactly the app's order. A formula does that
// (FILTER and SORT, in Excel 2021 and later, Microsoft 365, Excel on the web and phones, and Google Sheets);
// the list as the app shows it now is saved with it, so it shows even before anything is worked out.
// The "All items" tab holds everything it reads from: a filter button on every column heading, and a
// "Sort:" column for each of the app's orders (1, 2, 3… in that order), which Excel's own A–Z can't always give.
async function exportSpreadsheet() {
  const base = live();
  const items = inOrder(base, state.sort);
  const N = items.length;
  const busy = N > 3000;
  if (busy) toast('Making the spreadsheet…', 600000);
  // A moment for the page when it has been busy for a while (scheduler.yield, unlike a timer, is not slowed
  // to a second when the app is in the background).
  let last = performance.now();
  const breath = async () => {
    if (performance.now() - last < 25) return;
    await (globalThis.scheduler?.yield ? scheduler.yield() : new Promise(r => setTimeout(r)));
    last = performance.now();
  };
  try {
    // Prices: the sign most of them were typed with (£, $, €) is kept; a price in another one stays as typed.
    const PRICE = /^\s*([£$€]?)\s*(\d+(?:[.,]\d{1,2})?)\s*([£$€]?)\s*$/;
    const signs = {};
    for (const i of base) { const m = PRICE.exec(String(i.price ?? '')); const s = m && (m[1] || m[3]); if (s) signs[s] = (signs[s] || 0) + 1; }
    const currency = Object.keys(signs).sort((a, b) => signs[b] - signs[a])[0] || '';
    const amount = v => {
      const m = PRICE.exec(String(v ?? ''));
      if (!m || (m[1] && m[3])) return v;
      const s = m[1] || m[3];
      return !s || s === currency ? Number(m[2].replace(',', '.')) : v;
    };
    const yearOf = v => (/^\d{1,4}$/.test(String(v ?? '').trim()) ? Number(v) : v);
    const dateOf = v => sheetDate(v) ?? v;
    // The Film & TV labels and each category's own choices: one column per name, so Audience in Books
    // and in Audiobooks (and the Film & TV Audience) share one.
    const choiceCols = new Map();
    for (const f of LABEL_FIELDS) {
      const k = prefs.labels[f].name.toLowerCase();
      choiceCols.set(choiceCols.has(k) ? f : k, { key: f, name: prefs.labels[f].name, field: f, groups: new Map(), order: prefs.labels[f].options.map(o => o.label) });
    }
    for (const c of prefs.cats) {
      for (const g of c.groups) {
        const k = g.name.trim().toLowerCase();
        if (!choiceCols.has(k)) choiceCols.set(k, { key: `choice:${k}`, name: g.name, groups: new Map(), order: [] });
        const col = choiceCols.get(k);
        col.groups.set(c.id, g.id);
        // Its choices in their order: one the column doesn't have yet goes after the one before it (Teens between Kids & family and Adults).
        let at = -1;
        for (const o of g.options) { const k = col.order.indexOf(o.label); if (k >= 0) at = k; else col.order.splice(++at, 0, o.label); }
      }
    }
    const choiceOf = col => i => {
      if (col.field && i[col.field]) return optLabel(col.field, i[col.field]);
      const g = col.groups.get(i.category), v = g && i.choices?.[g];
      return v ? choiceLabel(i.category, g, v) : null;
    };
    const all = [
      { key: 'title', name: 'Title', get: i => i.title, max: 60 },
      { key: 'creator', name: 'Artist / Director / Author', get: i => i.creator, max: 40 },
      { key: 'category', name: 'Category', get: i => catLabel(i.category) },
      { key: 'format', name: 'Format', get: i => i.format },
      ...[...choiceCols.values()].map(col => ({ key: col.key, name: col.name, get: choiceOf(col) })),
      { key: 'collection', name: 'Box set / series', get: i => i.collection, max: 40 },
      { key: 'genre', name: 'Genre', get: i => i.genre }, { key: 'subgenre', name: 'Genre detail', get: i => i.subgenre, max: 30 },
      { key: 'year', name: 'Year', get: i => yearOf(i.year) },
      { key: 'status', name: 'Status', get: i => (i.status === 'wishlist' ? 'Wishlist' : 'Own') },
      { key: 'barcode', name: 'Barcode', get: i => (i.barcode == null ? '' : String(i.barcode)), text: true },
      { key: 'edition', name: 'Edition', get: i => i.edition, max: 30 }, { key: 'condition', name: 'Condition', get: i => i.condition },
      { key: 'price', name: 'Price paid', get: i => amount(i.price), style: 'money' },
      { key: 'bought', name: 'Date bought', get: i => dateOf(i.purchase_date), style: 'date' },
      { key: 'location', name: 'Where kept', get: i => i.location, max: 30 },
      { key: 'lentTo', name: 'Lent to', get: i => (owned(i) ? i.loaned_to : '') },
      { key: 'lentSince', name: 'Lent since', get: i => (owned(i) && i.loaned_to ? dateOf(i.loaned_date) : ''), style: 'date' },
      { key: 'notes', name: 'Notes', get: i => i.notes, max: 60 },
      { key: 'added', name: 'Added', get: i => sheetDate(i.created_at), style: 'date' },
    ];
    // Each item's row is worked out once (a few hundred at a time); columns nobody uses are left out.
    const filled = all.map(() => false);
    const full = [];
    for (let k = 0; k < N; k++) {
      full.push(all.map((c, n) => { const v = c.get(items[k]); if (v != null && v !== '') filled[n] = true; return v; }));
      if (k % 500 === 499) await breath();
    }
    const keep = all.map((c, n) => n === 0 || filled[n]);
    const cols = all.filter((c, n) => keep[n]);
    const rows = [];
    for (let k = 0; k < N; k++) {
      rows.push(full[k].filter((v, n) => keep[n]));
      full[k] = null;
      if (k % 500 === 499) await breath();
    }

    // The app's orders, named as in its Sort menu (an order on a field nobody fills in is left out), and
    // where each item comes in each of them.
    const used = f => base.some(i => i[f]);
    const orders = [...$('#sort').options]
      .filter(o => !['creator', 'year', 'format', 'genre'].includes(o.value) || used(o.value))
      .map(o => ({ name: o.textContent, sort: o.value }));
    const sorts = orders.length; // the Sort menu; box sets are their own choice
    if (used('collection')) orders.push({ name: 'Box sets & series', inSet: true });
    const where = new Map(items.map((i, k) => [i, k]));
    const ranks = [];
    for (const o of orders) {
      await breath();
      const seq = !o.inSet && o.sort === state.sort ? items : inOrder(base, o.sort, o.inSet);
      const rank = new Int32Array(N);
      for (let s = 0; s < N; s++) rank[where.get(seq[s])] = s + 1;
      ranks.push(rank);
    }
    // What search looks through, as the app does (accents, punctuation and spaces left out).
    const found = [];
    for (let k = 0; k < N; k++) { found.push(searchText(items[k]).compact); if (k % 500 === 499) await breath(); }

    // ---- "All items": everything, with a filter button on each heading. ----
    const columns = [
      ...cols,
      ...orders.map(o => ({ name: `Sort: ${o.name}`, look: 'sort' })),
      { name: 'Search text', hidden: true, max: 12 },
    ];
    const dataRow = k => rows[k].concat(Array.from(ranks, a => a[k]), found[k]);
    const widths = await fitWidths(columns, N, dataRow);
    const sheets = [{ name: 'All items', columns, count: N, row: dataRow, widths }];

    // ---- "Media Shelf": the app's menus, and the list they give. ----
    if (N) {
      const L = colName, end = N + 1;
      const range = (a, b = a) => `'All items'!$${L(a)}$2:$${L(b)}$${end}`;
      const at = key => cols.findIndex(c => c.key === key);
      const ref = key => (at(key) < 0 ? null : range(at(key)));
      const q = s => `"${String(s).replace(/"/g, '""')}"`;
      const distinct = key => {
        const n = at(key), seen = new Map();
        for (const r of rows) { const v = r[n]; if (v != null && v !== '' && !seen.has(String(v).toLowerCase())) seen.set(String(v).toLowerCase(), String(v)); }
        return [...seen.values()].sort(byKey);
      };
      const views = prefs.views, EVERY = 'Everything', ALL = 'All', ONLY_SETS = 'Only box sets & series', ALL_SETS = 'Show all';
      const status = ref('status'), lentTo = ref('lentTo');
      const controls = [{
        label: 'Show', options: [views.owned, views.wishlist, views.loaned, EVERY], value: views.owned,
        test: c => `((${c}=${q(EVERY)})+(${c}=${q(views.owned)})*(${status}="Own")+(${c}=${q(views.wishlist)})*(${status}="Wishlist")` +
          `${lentTo ? `+(${c}=${q(views.loaned)})*(${status}="Own")*(${lentTo}<>"")` : ''})`,
      }, {
        label: 'Category', options: [ALL, ...prefs.cats.map(c => c.name)], value: ALL,
        test: c => `((${c}=${q(ALL)})+(${ref('category')}=${c}))`,
      }];
      for (const [key, label, none] of [['format', 'Format', 'All formats'], ['genre', 'Genre', 'All genres']]) {
        if (ref(key)) controls.push({ label, options: [none, ...distinct(key)], value: none, test: c => `((${c}=${q(none)})+(${ref(key)}=${c}))` });
      }
      const sortNames = orders.slice(0, sorts).map(o => o.name);
      const first = Math.max(0, orders.findIndex(o => !o.inSet && o.sort === state.sort));
      controls.push({ label: 'Sort by', options: sortNames, value: sortNames[first], sort: true });
      // Search: what's typed, without spaces and punctuation, found anywhere in an item's search text.
      let typed = 'SEARCHED';
      for (const ch of [' ', '-', "'", '.', ',', ':', ';', '!', '?', '*', '~', '(', ')', '/']) typed = `SUBSTITUTE(${typed},${q(ch)},"")`;
      const searchRange = range(columns.length - 1);
      controls.push({ label: 'Search', value: '', search: true,
        test: c => `((TRIM(${c})="")+ISNUMBER(SEARCH(${typed.replace('SEARCHED', `SUBSTITUTE(${c},"&","and")`)},${searchRange})))` });
      for (const { key, name, order } of choiceCols.values()) {
        if (!ref(key)) continue;
        const place = v => (order.indexOf(v) < 0 ? order.length : order.indexOf(v));
        const options = distinct(key).sort((a, b) => place(a) - place(b));
        controls.push({ label: name, options: [ALL, ...options], value: ALL, test: c => `((${c}=${q(ALL)})+(${ref(key)}=${c}))` });
      }
      if (ref('collection')) controls.push({ label: 'Box sets & series', options: [ALL_SETS, ONLY_SETS], value: ALL_SETS, box: true,
        test: c => `((${c}<>${q(ONLY_SETS)})+(${ref('collection')}<>""))` });
      controls.forEach((c, n) => { c.cell = `$${L(n)}$3`; c.list = `Lists!$${L(n)}$1:$${L(n)}$${c.options?.length || 1}`; });
      const box = controls.find(c => c.box), sortBy = controls.find(c => c.sort);
      const keys = `${cols.length}+${box ? `IF(${box.cell}=${q(ONLY_SETS)},${orders.length},` : ''}MATCH(${sortBy.cell},${sortBy.list},0)${box ? ')' : ''}`;
      const data = range(0, columns.length - 1);
      const formula = `IFERROR(_xlfn._xlws.SORT(_xlfn._xlws.FILTER(IF(${data}="","",${data}),` +
        `${controls.filter(c => c.test).map(c => c.test(c.cell)).join('*')}),${keys},1),"Nothing to show")`;

      // The list as the app's Collection shows it now (in the chosen order), saved with the formula.
      const shown = [];
      for (let k = 0; k < N; k++) if (owned(items[k])) shown.push(k);
      const firstRank = ranks[first];
      shown.sort((a, b) => firstRank[a] - firstRank[b]);
      const HEAD = 5, M = shown.length, lastCol = L(columns.length - 1);
      const countF = `IF($A$${HEAD + 1}="Nothing to show","0 items",COUNTA($A$${HEAD + 1}:$A$${HEAD + N})&IF(COUNTA($A$${HEAD + 1}:$A$${HEAD + N})=1," item"," items"))`;
      const hidden = n => n >= cols.length;
      const page = [
        [{ v: 'Media Shelf', look: 'title' }, { f: countF, v: `${M} ${M === 1 ? 'item' : 'items'}`, look: 'bold' }],
        controls.map(c => ({ v: c.label, look: 'label' })),
        controls.map(c => ({ v: c.value, look: c.search ? 'input' : 'choice' })),
        [{ v: "Choose in the blue boxes (click one, then its ▼ arrow), or type in Search: the list below follows, like in the app. If Excel shows 'Enable Editing' at the top, click it first.", look: 'hint' }],
        columns.map((c, n) => (hidden(n) ? null : { v: c.name, look: 'heading' })),
      ];
      const pageRow = r => {
        if (r < HEAD) return page[r];
        const k = shown[r - HEAD], values = dataRow(k);
        const out = values.map((v, n) => (hidden(n) || v == null || v === '' ? null : { v, calc: true }));
        if (r === HEAD) out[0] = { v: values[0], f: formula, spill: `A${HEAD + 1}:${lastCol}${HEAD + M}`, calc: true };
        return out;
      };
      const pageCols = columns.map((c, n) => ({
        width: n < controls.length ? Math.max(widths[n], Math.min(28, 3 + Math.max(c.name.length, ...(controls[n].options || ['']).map(o => String(o).length)))) : widths[n],
        style: c.look === 'sort' ? null : c.style,
        hidden: hidden(n),
      }));
      const longest = Math.max(...controls.map(c => c.options?.length || 1));
      sheets.unshift({
        name: 'Media Shelf', page: true, cols: pageCols,
        count: HEAD + Math.max(M, 1),
        row: M ? pageRow : r => (r < HEAD ? page[r] : [{ v: 'Nothing to show', f: formula, spill: `A${HEAD + 1}:A${HEAD + 1}`, calc: true }]),
        looks: pageCols.map(c => c.style || 'plain'), // the values saved with the formula look like the rest
        freeze: { rows: HEAD, cols: 1 }, heights: { 1: 24, 3: 20 },
        lists: controls.filter(c => c.options).map(c => ({ ref: c.cell.replace(/\$/g, ''), source: c.list })),
      });
      // The choices for each menu, on a hidden tab.
      sheets.push({
        name: 'Lists', page: true, hidden: true, cols: controls.map(() => ({ width: 20 })), count: longest,
        row: r => controls.map(c => c.options?.[r] ?? null),
      });
    }
    const file = await makeXlsx(sheets, { currency });
    if (busy) $('#toast').hidden = true;
    await saveFile(file, `media-shelf-${today()}.xlsx`, 'Media Shelf spreadsheet');
  } catch (err) {
    console.warn('Spreadsheet', err);
    toast("The spreadsheet couldn't be made. Please try again.");
  }
}

/**
 * Reads a backup file a piece at a time and hands over its items a group at a time (onItems), so even a
 * backup of gigabytes (tens of thousands of photos) can be read back: as one piece of text it needs more
 * memory than a phone has, and browsers can't hold that much text in one piece at all. Works for every
 * backup this app has made (items before or after the settings, spread over lines or not, or a plain
 * list). Returns the rest of the file with the list of items left empty ({ app, settings, … } or []).
 */
async function readBackup(file, onItems, groupSize = 25) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  const unreadable = () => new Error('That file could not be read.');
  let buf = '', i = 0;   // the text still needed, and where we are in it
  let depth = 0;         // how many { and [ are open here
  let list = 0;          // inside the list of items: the depth there (0 = not inside)
  let found = false, name = '';
  let start = -1;        // where the item being read began (-1 = not in an item)
  let rest = '', restFrom = 0; // the file without its items: what's kept, and from where in buf to keep more
  let group = [], lastPause = performance.now();
  // A moment for the page every so often (a file already in memory is otherwise read in one go).
  const pause = async () => {
    if (performance.now() - lastPause < 30) return;
    await (globalThis.scheduler?.yield ? scheduler.yield() : new Promise(r => setTimeout(r)));
    lastPause = performance.now();
  };
  const hand = async () => { await pause(); await onItems(group); group = []; lastPause = performance.now(); };
  const more = async () => {
    await pause();
    const { value, done } = await reader.read();
    if (done) return false;
    const keep = Math.min(i, start >= 0 ? start : i, restFrom >= 0 ? restFrom : i);
    buf = buf.slice(keep) + value;
    i -= keep;
    if (start >= 0) start -= keep;
    if (restFrom >= 0) restFrom -= keep;
    return true;
  };
  const escaped = j => { let n = 0; while (buf.charCodeAt(j - 1 - n) === 92) n++; return n % 2 === 1; };
  for (;;) {
    if (i >= buf.length) { if (await more()) continue; break; }
    const ch = buf.charCodeAt(i);
    if (ch === 34) { // a piece of text in quotes: jump to its end (pictures as text are long)
      let j = buf.indexOf('"', i + 1);
      while (j > 0 && escaped(j)) j = buf.indexOf('"', j + 1);
      if (j < 0) { if (await more()) continue; throw unreadable(); }
      if (depth === 1 && start < 0) name = buf.slice(i + 1, Math.min(j, i + 40)); // a name at the top level
      i = j + 1;
      continue;
    }
    if (list && depth === list && start < 0) { // between two items
      if (ch === 123) { start = i; depth++; } // {
      else if (ch === 93) { depth--; list = 0; restFrom = i; } // ] the end of the list
      else if (ch !== 44 && ch > 32) throw unreadable(); // only commas and spaces may be in between
      i++;
      continue;
    }
    if (ch === 123 || ch === 91) { // { [
      depth++;
      if (ch === 91 && start < 0 && !found && (depth === 1 || (depth === 2 && name === 'items'))) {
        list = depth; found = true;
        rest += buf.slice(restFrom, i + 1); restFrom = -1;
      }
    } else if (ch === 125 || ch === 93) { // } ]
      depth--;
      if (start >= 0 && depth === list) {
        group.push(JSON.parse(buf.slice(start, i + 1)));
        start = -1;
        if (group.length >= groupSize) await hand();
      }
    }
    i++;
  }
  if (!found) throw new Error('This is not a Media Shelf backup file.');
  if (depth || start >= 0) throw unreadable(); // the file ends too soon
  if (group.length) await hand();
  if (restFrom >= 0) rest += buf.slice(restFrom);
  return JSON.parse(rest);
}

// One backup file, or all the parts of a big one (chosen together).
async function importBackup(e) {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  if (!files.length) return;
  let added = 0, removed = 0, read = 0;
  try {
    // What's here now (only the dates are needed, so the pictures aren't kept around).
    const existing = new Map((await db.allItems()).map(i => [i.id, { updated_at: i.updated_at, deleted: i.deleted }]));
    const stamp = new Date().toISOString();
    const big = files.length > 1 || files[0].size > 20e6;
    if (big) toast('Reading the backup…', 600000);
    let s = null; // the newest settings in the files
    for (const file of files) {
      // Items are saved a group at a time as the file is read.
      const data = await readBackup(file, async incoming => {
        const updates = [];
        for (const it of incoming) {
          if (!it?.id || !it.title) continue;
          const local = existing.get(it.id);
          if (!local || new Date(it.updated_at) > new Date(local.updated_at)) {
            const item = normalizeItem({ ...it, updated_at: it.updated_at || stamp, deleted: !!it.deleted, dirty: true });
            updates.push(item);
            existing.set(item.id, { updated_at: item.updated_at, deleted: item.deleted });
            if (!it.deleted) added++;
            else if (local && !local.deleted) removed++;
          }
        }
        await db.putItems(updates);
        read += incoming.length;
        if (big) toast(`Reading the backup… ${read.toLocaleString()} items`, 600000);
      });
      const fs = !Array.isArray(data) && data.settings;
      if (fs && typeof fs === 'object' && fs.updated_at && !(s && new Date(s.updated_at) >= new Date(fs.updated_at))) s = fs;
    }
    // Settings from the file are used if they are newer than the ones here.
    if (s && !(settingsRec.updated_at && new Date(settingsRec.updated_at) >= new Date(s.updated_at))) {
      await db.setMeta('settings', { ...s, dirty: true });
    }
    await load();
    refreshSettings();
    const plural = n => `${n} item${n === 1 ? '' : 's'}`;
    toast(added || removed ? `Imported ${plural(added)}${removed ? `, removed ${plural(removed)}` : ''}`
      : 'Nothing new: everything in that backup is already here.');
    scheduleSync(100);
  } catch (err) {
    const msg = err.message.includes('JSON') ? 'That file could not be read.' : err.message;
    // Items read before the problem are already saved.
    if (!added && !removed) return toast(msg);
    await load().catch(() => {});
    toast(`${msg} The ${(added + removed).toLocaleString()} items before the problem were imported.`, 6000);
    scheduleSync(100);
  }
}

// ---------- theme ----------
function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') { root.dataset.theme = theme; localStorage.setItem('theme', theme); }
  else { delete root.dataset.theme; localStorage.removeItem('theme'); theme = 'auto'; }
  const forced = { light: '#f4f2ee', dark: '#14171f' }[theme];
  $('#themeLight').content = forced || '#f4f2ee';
  $('#themeDark').content = forced || '#14171f';
  const radio = document.querySelector(`#themeChoice input[value="${theme}"]`);
  if (radio) radio.checked = true;
}

// ---------- the panel at the top ----------
// Scrolling down hides it to make room for covers; scrolling up even a little brings it back.
function wireScrollPanel() {
  const head = $('.top'), panel = $('#controls'), mark = $('#controlsTop');
  // Sizes are measured when they change, not on every scroll step.
  let headH = 0, top = 0, panelH = 0;
  const measure = () => {
    headH = head.offsetHeight;
    top = mark.offsetTop - headH;
    panelH = panel.offsetHeight;
    document.documentElement.style.setProperty('--head-h', `${headH}px`);
  };
  measure();
  if (window.ResizeObserver) { const ro = new ResizeObserver(measure); ro.observe(head); ro.observe(panel); }
  else window.addEventListener('resize', measure);
  let lastY = window.scrollY, travel = 0;
  const update = () => {
    const y = window.scrollY, dy = y - lastY;
    lastY = y;
    if (!dy) return;
    // iPhone "bounce" at the very bottom moves the page back up a little: not a real scroll up.
    if (dy < 0 && y + window.innerHeight >= document.documentElement.scrollHeight - 4) return;
    travel = Math.sign(dy) === Math.sign(travel) ? travel + dy : dy; // distance moved in the same direction
    if (y <= top) { panel.classList.remove('reveal', 'hide'); return; } // the panel is in its own place
    const offScreen = y > top + panelH;
    const shown = panel.classList.contains('reveal') && !panel.classList.contains('hide');
    if (travel < -12 && !shown) { panel.classList.remove('hide'); panel.classList.add('reveal'); }
    else if (travel > 24 && shown && offScreen && document.activeElement !== $('#search')) panel.classList.add('hide');
  };
  window.addEventListener('scroll', update, { passive: true });
  panel.addEventListener('animationend', e => { if (e.animationName === 'panelUp') panel.classList.remove('reveal', 'hide'); });
  $('.top h1').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
}

// After changing what's shown, start the list from the beginning (not halfway down an old list).
function toResults() {
  if (window.scrollY > $('#controlsTop').offsetTop) window.scrollTo({ top: 0 });
}

// Open a category's tab (All again shows everything), bringing the tab fully into sight on a narrow screen.
function openCategory(id) {
  if (id !== state.category) state.choices = {}; // each category has choices of its own
  state.picked.clear();
  state.category = id; render(); toResults();
  const t = $('#tabs'), b = t.querySelector('button.active'); if (!b) return;
  const tr = t.getBoundingClientRect(), br = b.getBoundingClientRect(), pad = 16;
  const by = br.left < tr.left + pad ? br.left - tr.left - pad : br.right > tr.right - pad ? br.right - tr.right + pad : 0;
  if (by) t.scrollBy({ left: by, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// ---------- wiring ----------
function wire() {
  wireScrollPanel();
  wirePictures();
  wirePictureRepair();
  applyTheme(localStorage.getItem('theme'));
  $('#themeChoice').addEventListener('change', e => applyTheme(e.target.value));
  $('#views').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.view = b.dataset.view; render(); toResults();
  });
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (b) openCategory(b.dataset.cat);
  });
  // Wait for a short pause in typing before redrawing, so typing stays smooth on phones.
  let searchTimer;
  $('#search').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = e.target.value; render(); toResults(); }, e.target.value ? 120 : 0);
  });
  $('#scanSearchBtn').addEventListener('click', checkByCamera);
  $('#formatFilter').addEventListener('change', e => { state.format = e.target.value; render(); toResults(); });
  $('#genreFilter').addEventListener('change', e => { state.genre = e.target.value; render(); toResults(); });
  $('#genreFillBtn').addEventListener('click', fillGenres);
  $('#labelFilters').addEventListener('click', e => {
    const c = e.target.closest('.chip'); if (!c) return;
    const pick = c.dataset.pick;
    if (pick) { state.picked.delete(pick) || state.picked.add(pick); render(); return toResults(); }
    if (c.dataset.toggle === 'inSet') { state.inSet = !state.inSet; render(); return toResults(); }
    // Tapping the chosen button again switches it off.
    const { facet, key, value } = c.dataset;
    const flip = v => (v === value ? '' : value);
    if (facet === 'genre') state.genre = flip(state.genre);
    else if (facet === 'label') state.labels[key] = flip(state.labels[key]);
    else if (facet === 'choice') state.choices[key] = flip(state.choices[key]);
    else return;
    render(); toResults();
  });
  $('#clearFilters').addEventListener('click', () => { clearFilters(); render(); toResults(); });
  $('#detailFields').addEventListener('click', onFilmLabelClick);
  $('#sort').value = state.sort;
  $('#sort').addEventListener('change', e => { state.sort = e.target.value; localStorage.setItem('sort', state.sort); render(); toResults(); });
  $('#grid').addEventListener('click', e => {
    const card = e.target.closest('.item'); if (!card) return;
    openItem(state.items.find(i => i.id === card.dataset.id));
  });
  $('#addBtn').addEventListener('click', () => openItem(null));

  form.addEventListener('submit', saveItem);
  $('#categoryField').addEventListener('change', () => {
    // A format that doesn't fit the new category (a "DVD" album) switches to the usual one.
    const cat = form.category.value, kind = kindOf(cat), fmt = currentFormat();
    const own = live().filter(i => i.category === cat && i.format);
    const wrong = kind === 'Movies' ? [...AUDIO_FORMATS, 'Book'].includes(fmt)
      : kind ? [...VIDEO_FORMATS, 'Book'].includes(fmt)
      // A category of your own: switch when none of its items has this format but some have another,
      // or (with none yet) when it's a disc or tape format and this is a Books category (no "DVD" book).
      : own.length ? !own.some(i => i.format === fmt)
      : isBookCat(catOf(cat)) && [...VIDEO_FORMATS, ...AUDIO_FORMATS].includes(fmt);
    if (wrong) { fillFormatSelect(defaultFormat(cat)); checkDuplicatesLive(); }
    updateCreatorLabel();
  });
  $('#formatSelect').addEventListener('change', e => {
    const other = e.target.value === '__other';
    $('#customFormatField').hidden = !other;
    if (other) $('#customFormat').focus();
    checkDuplicatesLive();
  });
  let dupTimer;
  ['#titleInput', '#barcodeInput', '#customFormat'].forEach(s => $(s).addEventListener('input', () => { clearTimeout(dupTimer); dupTimer = setTimeout(checkDuplicatesLive, 250); }));
  $('#titleInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); findDetails(); } });
  $('#findDetailsBtn').addEventListener('click', findDetails);
  $('#formScanBtn').addEventListener('click', scanInForm);
  $('#barcodeScanBtn').addEventListener('click', scanInForm);
  $('#photoCamera').addEventListener('change', onPhotosPicked);
  $('#photoLibrary').addEventListener('change', onPhotosPicked);
  $('#photoStrip').addEventListener('click', onPhotoStripClick);
  $('#adjustPhotoBtn').addEventListener('click', adjustMainPhoto);
  $('#loanedTo').addEventListener('input', () => { if ($('#loanedTo').value && !$('#loanedDate').value) $('#loanedDate').value = today(); });
  $('#returnedBtn').addEventListener('click', () => { $('#loanedTo').value = ''; $('#loanedDate').value = ''; toast('Marked as returned. Tap Save to keep it.'); });
  $('#deleteBtn').addEventListener('click', deleteItem);
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

  matchBody.addEventListener('click', e => {
    const m = e.target.closest('.match');
    if (m) { matchDlg.close(); openItem(state.items.find(i => i.id === m.dataset.id)); return; }
    const add = e.target.closest('[data-add]');
    if (add) { matchDlg.close(); openItem(null, { ...state.prefill, status: add.dataset.add }); return; }
    if (e.target.closest('[data-rescan]')) { matchDlg.close(); checkByCamera(); }
  });

  $('#settingsBtn').addEventListener('click', async () => {
    state.editConfig = false; showAuthError('');
    await fillConfigInputs(); await refreshSettings();
    settings.showModal();
  });
  $('#syncBadge').addEventListener('click', () => $('#settingsBtn').click());
  // Profile: the name is saved a moment after you stop typing; the picture opens the adjuster as a circle.
  let nameTimer;
  const saveName = () => {
    clearTimeout(nameTimer);
    const name = $('#profileName').value.trim();
    if (name !== ((settingsRec.profile || {}).name || '')) saveProfile({ name }).then(fillProfileCard);
  };
  $('#profileName').addEventListener('input', () => { clearTimeout(nameTimer); nameTimer = setTimeout(saveName, 600); });
  $('#profileName').addEventListener('change', saveName);
  $('#profileFile').addEventListener('change', pickProfilePhoto);
  $('#profileRemove').addEventListener('click', async () => { await saveProfile({ photo: null }); fillProfileCard(); });
  settings.addEventListener('close', saveName);
  $('#customizeBtn').addEventListener('click', async () => {
    const result = await openCustomize(prefs, live());
    if (!result) return;
    await saveSettings({ ...settingsRec, ...result });
    refreshSettings();
    toast('Names & categories saved');
  });
  $('#cfgSave').addEventListener('click', async () => {
    const url = $('#cfgUrl').value.trim(), anonKey = $('#cfgKey').value.trim();
    if (url && !/^https:\/\/.+/.test(url)) return showAuthError('The project URL should start with https://');
    await sync.saveConfig({ url, anonKey });
    state.editConfig = false; showAuthError('');
    refreshSettings();
  });
  $('#cfgEdit').addEventListener('click', async () => { state.editConfig = true; await fillConfigInputs(); refreshSettings(); });
  $('#signInForm').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('#signInBtn'), async () => {
      await sync.signIn($('#authEmail').value.trim(), $('#authPassword').value);
      $('#authPassword').value = '';
      toast('Signed in, syncing…');
      await refreshSettings();
      await sync.syncNow();
    });
  });
  $('#signUpBtn').addEventListener('click', () => withBusy($('#signUpBtn'), async () => {
    const email = $('#authEmail').value.trim(), pw = $('#authPassword').value;
    if (!email || pw.length < 6) throw new Error('Enter your email and a password of at least 6 characters.');
    const r = await sync.signUp(email, pw);
    if (r.signedIn) { toast('Account created'); await refreshSettings(); await sync.syncNow(); }
    else showAuthError('Account created. Check your email for a confirmation link, then come back and sign in.');
  }));
  $('#syncNowBtn').addEventListener('click', () => withBusy($('#syncNowBtn'), async () => {
    const r = await sync.syncNow();
    toast(r.changed ? `Synced, ${r.changed} update${r.changed > 1 ? 's' : ''} received` : 'Everything is up to date');
  }));
  $('#signOutBtn').addEventListener('click', async () => {
    const remove = confirm('Also remove your collection from THIS device?\n\nOK = remove from this device (it stays safe in your account)\nCancel = keep a copy on this device');
    await sync.signOut(remove);
    await load(); refreshSettings();
  });
  $('#exportBtn').addEventListener('click', exportBackup);
  $('#csvBtn').addEventListener('click', exportSpreadsheet);
  $('#importFile').addEventListener('change', importBackup);

  window.addEventListener('online', () => scheduleSync(500));
  window.addEventListener('offline', () => setBadge('offline'));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { scheduleSync(300); scheduleWarm(); } });
  // Preparing pictures pauses while the app is hidden or a window is open; it carries on afterwards.
  document.addEventListener('close', e => { if (e.target.tagName === 'DIALOG') scheduleWarm(); }, true);
  setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); }, 5 * 60 * 1000);
}

async function init() {
  wire();
  await load();
  scheduleWarm(4000);
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // When a new version of the app is published, switch to it straight away
    // (unless a form is open, so nothing being typed is lost).
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading || document.querySelector('dialog[open]')) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline cache not available', err));
  }
  const cfg = await sync.getConfig();
  if (sync.isConfigured(cfg) && await sync.getSession()) {
    setBadge(navigator.onLine ? 'syncing' : 'offline');
    scheduleSync(200);
  } else setBadge('local');
}

init();
