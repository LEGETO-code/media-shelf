import * as db from './db.js';
import * as sync from './sync.js';

const CATEGORIES = ['Movies', 'Music', 'Audiobooks'];
const FORMATS = ['DVD', 'Blu-ray', '4K UHD Blu-ray', 'VHS', 'LaserDisc', 'CD', 'Vinyl', 'Cassette', 'MiniDisc', 'MP3 CD'];
const CREATOR_LABEL = { Movies: 'Director', Music: 'Artist', Audiobooks: 'Author / Narrator' };
const FORMAT_ICON = { DVD: '📀', 'Blu-ray': '📀', '4K UHD Blu-ray': '📀', LaserDisc: '📀', CD: '💿', 'MP3 CD': '💿', MiniDisc: '💽', VHS: '📼', Cassette: '📼', Vinyl: '🎶' };
const CATEGORY_ICON = { Movies: '🎬', Music: '🎵', Audiobooks: '🎧' };

const $ = sel => document.querySelector(sel);
const state = { items: [], category: 'All', format: '', query: '', sort: localStorage.getItem('sort') || 'title', editing: null, photo: null };

// ---------- helpers ----------
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const sortKey = s => norm(s).replace(/^(the|a|an) /, '');
const live = () => state.items.filter(i => !i.deleted);

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

async function resizeImage(file, max = 1200, quality = 0.78) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That image could not be opened. Try a JPEG or PNG photo.'));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- rendering ----------
async function load() {
  state.items = await db.allItems();
  render();
}

function filtered() {
  const q = norm(state.query.trim());
  const list = live().filter(i =>
    (state.category === 'All' || i.category === state.category) &&
    (!state.format || i.format === state.format) &&
    (!q || norm(`${i.title} ${i.creator} ${i.format} ${i.year ?? ''} ${i.notes}`).includes(q)));
  const by = {
    title: (a, b) => sortKey(a.title).localeCompare(sortKey(b.title)),
    recent: (a, b) => (b.created_at || '').localeCompare(a.created_at || ''),
    creator: (a, b) => sortKey(a.creator).localeCompare(sortKey(b.creator)) || sortKey(a.title).localeCompare(sortKey(b.title)),
    year: (a, b) => (b.year || 0) - (a.year || 0) || sortKey(a.title).localeCompare(sortKey(b.title)),
    format: (a, b) => (a.format || '').localeCompare(b.format || '') || sortKey(a.title).localeCompare(sortKey(b.title)),
  }[state.sort];
  return list.sort(by);
}

function render() {
  const items = live();
  // tab counts
  document.querySelectorAll('#tabs button').forEach(b => {
    const cat = b.dataset.cat;
    const n = cat === 'All' ? items.length : items.filter(i => i.category === cat).length;
    b.querySelector('.count').textContent = n || '';
    b.classList.toggle('active', cat === state.category);
  });
  // format filter options (only formats that exist)
  const formats = [...new Set(items.map(i => i.format).filter(Boolean))].sort();
  const ff = $('#formatFilter');
  if (state.format && !formats.includes(state.format)) state.format = '';
  ff.innerHTML = '<option value="">All formats</option>' + formats.map(f => `<option${f === state.format ? ' selected' : ''}>${esc(f)}</option>`).join('');

  const list = filtered();
  $('#grid').innerHTML = list.map(i => `
    <button class="item" type="button" data-id="${esc(i.id)}">
      ${i.photo ? `<img class="thumb" src="${i.photo}" alt="" loading="lazy">`
                : `<div class="thumb placeholder" aria-hidden="true">${FORMAT_ICON[i.format] || CATEGORY_ICON[i.category] || '💿'}</div>`}
      <div class="info">
        <div class="title">${esc(i.title)}</div>
        <div class="creator">${esc([i.creator, i.year].filter(Boolean).join(' · ')) || '&nbsp;'}</div>
        <div class="tags"><span class="tag">${esc(i.format || '—')}</span><span class="tag cat-${esc(i.category)}">${esc(i.category)}</span></div>
      </div>
    </button>`).join('');

  const empty = $('#empty');
  if (!items.length) {
    empty.innerHTML = `<div class="big">📀</div><h2>Your shelf is empty</h2><p>Tap the <b>+</b> button to add your first DVD, Blu-ray, CD, vinyl, VHS or audiobook.</p>`;
    empty.hidden = false;
  } else if (!list.length) {
    empty.innerHTML = `<h2>Nothing matches</h2><p>Try a different search or filter.</p>`;
    empty.hidden = false;
  } else empty.hidden = true;
}

// ---------- item form ----------
const dlg = $('#itemDialog');
const form = $('#itemForm');

function fillFormatSelect(value) {
  const sel = $('#formatSelect');
  const custom = value && !FORMATS.includes(value);
  sel.innerHTML = FORMATS.map(f => `<option${f === value ? ' selected' : ''}>${esc(f)}</option>`).join('') +
    `<option value="__other"${custom ? ' selected' : ''}>Other…</option>`;
  $('#customFormatField').hidden = !custom;
  $('#customFormat').value = custom ? value : '';
}

function setPhoto(dataUrl) {
  state.photo = dataUrl || null;
  $('#photoPreview').hidden = !state.photo;
  if (state.photo) $('#photoPreview').src = state.photo; else $('#photoPreview').removeAttribute('src');
  $('#photoPlaceholder').hidden = !!state.photo;
  $('#photoRemove').hidden = !state.photo;
}

function updateCreatorLabel() {
  $('#creatorLabel').textContent = CREATOR_LABEL[form.category.value] || 'Creator';
}

function openItem(item) {
  state.editing = item || null;
  form.reset();
  $('#formError').hidden = true;
  $('#itemDialogTitle').textContent = item ? 'Edit item' : 'Add item';
  $('#deleteBtn').hidden = !item;
  const category = item?.category || (state.category !== 'All' ? state.category : 'Movies');
  form.querySelector(`input[name=category][value="${category}"]`).checked = true;
  const defaultFormat = { Movies: 'DVD', Music: 'CD', Audiobooks: 'CD' }[category];
  fillFormatSelect(item?.format || defaultFormat);
  form.title.value = item?.title || '';
  form.creator.value = item?.creator || '';
  form.year.value = item?.year || '';
  form.notes.value = item?.notes || '';
  setPhoto(item?.photo);
  updateCreatorLabel();
  dlg.showModal();
  dlg.querySelector('.sheet-body').scrollTop = 0;
}

async function saveItem(e) {
  e.preventDefault();
  const title = form.title.value.trim();
  const format = $('#formatSelect').value === '__other' ? $('#customFormat').value.trim() : $('#formatSelect').value;
  const err = $('#formError');
  if (!title) { err.textContent = 'Please enter a title.'; err.hidden = false; form.title.focus(); return; }
  if (!format) { err.textContent = 'Please enter the format name.'; err.hidden = false; $('#customFormat').focus(); return; }
  const year = parseInt(form.year.value, 10);
  const now = new Date().toISOString();
  const item = {
    ...(state.editing || { id: uuid(), created_at: now }),
    title,
    creator: form.creator.value.trim(),
    year: Number.isFinite(year) ? year : null,
    category: form.category.value,
    format,
    photo: state.photo,
    notes: form.notes.value.trim(),
    deleted: false,
    updated_at: now,
    dirty: true,
  };
  await db.putItem(item);
  dlg.close();
  toast(state.editing ? 'Saved' : `Added “${title}”`);
  await load();
  scheduleSync();
}

async function deleteItem() {
  const item = state.editing;
  if (!item || !confirm(`Delete “${item.title}”? This can't be undone.`)) return;
  await db.putItem({ ...item, deleted: true, photo: null, updated_at: new Date().toISOString(), dirty: true });
  dlg.close();
  toast('Deleted');
  await load();
  scheduleSync();
}

async function onPhotoPicked(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try { setPhoto(await resizeImage(file)); }
  catch (err) { toast(err.message); }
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
  if (status === 'synced') await load();
  if (settings.open) refreshSettings();
});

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
  const items = live();
  const byCat = CATEGORIES.map(c => [c, items.filter(i => i.category === c).length]);
  const byFormat = Object.entries(items.reduce((m, i) => (m[i.format] = (m[i.format] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]);
  $('#stats').innerHTML = [['Total', items.length], ...byCat, ...byFormat]
    .map(([k, v]) => `<div class="stat"><b>${v}</b><span>${esc(k)}</span></div>`).join('');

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
    $('#lastSync').textContent = (lastError ? `Last attempt failed: ${lastError}. ` : '') +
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
}

function showAuthError(msg) {
  const el = $('#authError');
  el.textContent = msg || ''; el.hidden = !msg;
}

async function withBusy(btn, fn) {
  btn.disabled = true; showAuthError('');
  try { await fn(); } catch (err) { showAuthError(err.message); } finally { btn.disabled = false; }
}

async function exportBackup() {
  const items = (await db.allItems()).filter(i => !i.deleted).map(({ dirty, ...rest }) => rest);
  const blob = new Blob([JSON.stringify({ app: 'media-shelf', version: 1, exported_at: new Date().toISOString(), items }, null, 1)], { type: 'application/json' });
  const name = `media-shelf-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: 'Media Shelf backup' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importBackup(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const incoming = Array.isArray(data) ? data : data.items;
    if (!Array.isArray(incoming)) throw new Error('This is not a Media Shelf backup file.');
    let added = 0;
    const updates = [];
    for (const it of incoming) {
      if (!it?.id || !it.title) continue;
      const local = await db.getItem(it.id);
      if (!local || new Date(it.updated_at) > new Date(local.updated_at)) {
        updates.push({ ...it, deleted: !!it.deleted, dirty: true });
        added++;
      }
    }
    await db.putItems(updates);
    await load();
    refreshSettings();
    toast(`Imported ${added} item${added === 1 ? '' : 's'}`);
    scheduleSync(100);
  } catch (err) {
    toast(err.message.includes('JSON') ? 'That file could not be read.' : err.message);
  }
}

// ---------- theme ----------
function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') { root.dataset.theme = theme; localStorage.setItem('theme', theme); }
  else { delete root.dataset.theme; localStorage.removeItem('theme'); theme = 'auto'; }
  // Colour of the phone's status bar / browser bar
  const forced = { light: '#f4f2ee', dark: '#14171f' }[theme];
  $('#themeLight').content = forced || '#f4f2ee';
  $('#themeDark').content = forced || '#14171f';
  const radio = document.querySelector(`#themeChoice input[value="${theme}"]`);
  if (radio) radio.checked = true;
}

// ---------- wiring ----------
function wire() {
  applyTheme(localStorage.getItem('theme'));
  $('#themeChoice').addEventListener('change', e => applyTheme(e.target.value));
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.category = b.dataset.cat; render();
  });
  $('#search').addEventListener('input', e => { state.query = e.target.value; render(); });
  $('#formatFilter').addEventListener('change', e => { state.format = e.target.value; render(); });
  $('#sort').value = state.sort;
  $('#sort').addEventListener('change', e => { state.sort = e.target.value; localStorage.setItem('sort', state.sort); render(); });
  $('#grid').addEventListener('click', e => {
    const card = e.target.closest('.item'); if (!card) return;
    openItem(state.items.find(i => i.id === card.dataset.id));
  });
  $('#addBtn').addEventListener('click', () => openItem(null));

  form.addEventListener('submit', saveItem);
  $('#categoryField').addEventListener('change', updateCreatorLabel);
  $('#formatSelect').addEventListener('change', e => {
    const other = e.target.value === '__other';
    $('#customFormatField').hidden = !other;
    if (other) $('#customFormat').focus();
  });
  $('#photoCamera').addEventListener('change', onPhotoPicked);
  $('#photoLibrary').addEventListener('change', onPhotoPicked);
  $('#photoRemove').addEventListener('click', () => setPhoto(null));
  $('#deleteBtn').addEventListener('click', deleteItem);
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

  $('#settingsBtn').addEventListener('click', async () => {
    state.editConfig = false; showAuthError('');
    await fillConfigInputs(); await refreshSettings();
    settings.showModal();
  });
  $('#syncBadge').addEventListener('click', () => $('#settingsBtn').click());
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
  $('#importFile').addEventListener('change', importBackup);

  window.addEventListener('online', () => scheduleSync(500));
  window.addEventListener('offline', () => setBadge('offline'));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(300); });
  setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); }, 5 * 60 * 1000);
}

async function init() {
  wire();
  await load();
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline cache not available', err));
  }
  const cfg = await sync.getConfig();
  if (sync.isConfigured(cfg) && await sync.getSession()) {
    setBadge(navigator.onLine ? 'syncing' : 'offline');
    scheduleSync(200);
  } else setBadge('local');
}

init();
