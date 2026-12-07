// Optional cloud sync with Supabase (free plan), using its plain HTTP API.
// Strategy: the device is the source of truth while offline. When online and signed in,
// we pull rows changed on the server since the last pull, keep whichever copy was edited
// most recently, then push local changes. Deletions are kept as "tombstones" so they sync too.
import * as db from './db.js';
import { DEFAULT_CONFIG } from './config.js';
import { itemAsText, picText } from './pics.js';

const TABLE = 'media_items';
const PULL_PAGE = 20;
const PUSH_BATCH = 3; // items can carry several photos, so keep uploads small
const FIELDS = ['id', 'title', 'creator', 'year', 'category', 'format', 'photo', 'notes', 'created_at', 'updated_at', 'deleted'];
// Everything else lives in one flexible "extra" column, so new fields never need a database change.
export const EXTRA_FIELDS = ['status', 'barcode', 'edition', 'condition', 'price', 'purchase_date', 'location',
  'loaned_to', 'loaned_date', 'cover', 'media_type', 'style', 'audience', 'collection', 'genre', 'subgenre', 'choices', 'cover_main'];

let listeners = [];
export function onStatus(fn) { listeners.push(fn); }
function emit(status, detail) { listeners.forEach(fn => fn(status, detail)); }

export async function getConfig() {
  const saved = await db.getMeta('config');
  const cfg = { ...DEFAULT_CONFIG };
  if (saved?.url) cfg.url = saved.url;
  if (saved?.anonKey) cfg.anonKey = saved.anonKey;
  cfg.url = (cfg.url || '').trim().replace(/\/+$/, '');
  cfg.anonKey = (cfg.anonKey || '').trim();
  return cfg;
}
export const saveConfig = cfg => db.setMeta('config', cfg);
export const isConfigured = cfg => Boolean(cfg.url && cfg.anonKey);
export const getSession = () => db.getMeta('session');

function headers(cfg, token) {
  const h = { apikey: cfg.anonKey, 'Content-Type': 'application/json' };
  // Newer Supabase "publishable" keys (sb_publishable_…) must not be sent as a Bearer token;
  // older "anon" keys (eyJ…) may be. A signed-in user's token always goes there.
  if (token) h.Authorization = 'Bearer ' + token;
  else if (cfg.anonKey.startsWith('eyJ')) h.Authorization = 'Bearer ' + cfg.anonKey;
  return h;
}

async function readError(res, fallback) {
  const body = await res.json().catch(() => ({}));
  return new Error(body.error_description || body.msg || body.message || body.error || `${fallback} (${res.status})`);
}

async function auth(cfg, path, body) {
  const res = await fetch(`${cfg.url}/auth/v1/${path}`, { method: 'POST', headers: headers(cfg), body: JSON.stringify(body) });
  if (!res.ok) throw await readError(res, 'Sign-in failed');
  return res.json();
}

async function storeSession(j) {
  const s = {
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: Date.now() + (j.expires_in || 3600) * 1000,
    email: j.user?.email,
    user_id: j.user?.id,
  };
  await db.setMeta('session', s);
  return s;
}

// Called after a successful sign-in: everything on this device gets merged into the account.
async function afterSignIn(session) {
  const prevUser = await db.getMeta('lastUser');
  if (prevUser !== session.user_id) {
    const items = await db.allItems();
    await db.putItems(items.map(i => ({ ...i, dirty: true })));
    const settings = await db.getMeta('settings');
    if (settings) await db.setMeta('settings', { ...settings, dirty: true });
    await db.setMeta('lastPull', null);
    await db.setMeta('lastUser', session.user_id);
  }
}

export async function signUp(email, password) {
  const cfg = await getConfig();
  const j = await auth(cfg, 'signup', { email, password });
  if (j.access_token) {
    const s = await storeSession(j);
    await afterSignIn(s);
    return { signedIn: true };
  }
  return { signedIn: false }; // email confirmation required
}

export async function signIn(email, password) {
  const cfg = await getConfig();
  const j = await auth(cfg, 'token?grant_type=password', { email, password });
  const s = await storeSession(j);
  await afterSignIn(s);
  return s;
}

export async function signOut(removeLocalData) {
  await db.setMeta('session', null);
  await db.setMeta('lastSync', null);
  if (removeLocalData) {
    await db.clearItems();
    await db.setMeta('settings', null);
    await db.setMeta('lastPull', null);
    await db.setMeta('lastUser', null);
  }
  emit('local');
}

async function validSession(cfg) {
  let s = await getSession();
  if (!s) return null;
  if (s.expires_at - 60_000 > Date.now()) return s;
  const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST', headers: headers(cfg), body: JSON.stringify({ refresh_token: s.refresh_token }),
  });
  if (res.status >= 400 && res.status < 500) {
    await db.setMeta('session', null);
    throw new Error('Your login expired. Please sign in again.');
  }
  if (!res.ok) throw await readError(res, 'Could not refresh login');
  return storeSession(await res.json());
}

// Fields that are not sent inside "extra".
const NOT_EXTRA = new Set([...FIELDS, 'photos', 'dirty', 'extra', 'extra_photos']);

function toRow(item) {
  const row = Object.fromEntries(FIELDS.map(f => [f, item[f] ?? null]));
  const photos = item.photos || (item.photo ? [item.photo] : []);
  row.photo = photos[0] || null;
  row.extra = Object.fromEntries(EXTRA_FIELDS.map(f => [f, item[f] ?? null]));
  // Also pass on details this version doesn't know about (added by a newer version on another device).
  for (const [k, v] of Object.entries(item)) if (!NOT_EXTRA.has(k) && !(k in row.extra)) row.extra[k] = v ?? null;
  row.extra.extra_photos = photos.slice(1);
  return row;
}
export function fromRow(row) {
  const extra = row.extra || {};
  const item = Object.fromEntries(FIELDS.map(f => [f, row[f] ?? null]));
  // Keep every detail, including ones a newer version added, so nothing is lost on the way.
  for (const [k, v] of Object.entries(extra)) if (!NOT_EXTRA.has(k)) item[k] = v ?? null;
  EXTRA_FIELDS.forEach(f => { if (!(f in item)) item[f] = null; });
  item.photos = [row.photo, ...(extra.extra_photos || [])].filter(Boolean);
  item.status = item.status || 'owned';
  item.deleted = !!row.deleted;
  item.dirty = false;
  return item;
}
const time = d => new Date(d).getTime();
const newer = (a, b) => time(a) > time(b);
const empty = v => v == null || v === '' || (Array.isArray(v) && !v.length);

/**
 * The same edit on both sides (same time stamp), but one copy is missing details the other has:
 * this happens when an older version of the app saved it without knowing about a newer field
 * (e.g. music genres). Fill the gaps here, and send ours up if the cloud copy is the one missing them.
 * Returns the repaired item, or null when nothing needs doing.
 */
export function repairSame(local, remote) {
  const out = { ...local };
  let changed = false, cloudMissing = false;
  for (const f of new Set([...EXTRA_FIELDS, ...Object.keys(remote), ...Object.keys(local)])) {
    if (f === 'dirty' || f === 'deleted' || f === 'updated_at' || f === 'photo') continue;
    const l = local[f], r = remote[f];
    if (empty(l) && !empty(r)) { out[f] = r; changed = true; }
    else if (!empty(l) && empty(r)) cloudMissing = true;
  }
  if (changed && out.photos?.length) out.photo = out.photos[0];
  if (cloudMissing && !local.dirty) { out.dirty = true; changed = true; }
  return changed ? out : null;
}

// ---------- your settings (profile, names & categories) ----------
// They travel as one extra row in the same table, so no database change is needed. Its id is your
// account id (the same on every device, and nobody else's), and it is marked "deleted" so older
// copies of the app simply ignore it instead of showing it as an item.
const SETTINGS_TITLE = 'Media Shelf settings';

function settingsToRow(s, userId) {
  const { dirty, updated_at, profile, ...rest } = s;
  return {
    id: userId, title: SETTINGS_TITLE, creator: null, year: null, category: '__settings__', format: null,
    photo: profile?.photo || null, notes: null, created_at: updated_at, updated_at, deleted: true,
    extra: { settings: { ...rest, profile: { ...profile, photo: null } } },
  };
}

// Take the cloud copy if it is newer than this device's. Returns true when something changed.
async function takeSettings(row) {
  const local = await db.getMeta('settings');
  if (local?.updated_at && !newer(row.updated_at, local.updated_at)) return false;
  const s = row.extra?.settings || {};
  await db.setMeta('settings', { ...s, profile: { ...(s.profile || {}), photo: row.photo || null }, updated_at: row.updated_at, dirty: false });
  return true;
}

// Raised when a release needs every device to read the whole collection again once.
const SYNC_VERSION = 2;

let running = null;
export function syncNow() {
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

async function doSync() {
  const cfg = await getConfig();
  if (!isConfigured(cfg) || !(await getSession())) { emit('local'); return { changed: 0 }; }
  if (!navigator.onLine) { emit('offline'); return { changed: 0 }; }
  emit('syncing');
  try {
    const session = await validSession(cfg);
    if (!session) { emit('local'); return { changed: 0 }; }
    const h = headers(cfg, session.access_token);
    const base = `${cfg.url}/rest/v1/${TABLE}`;
    const settingsId = session.user_id;
    let changed = 0;

    // An older copy of the app may have saved the settings row as if it were an item: move it.
    if (settingsId) {
      const stray = await db.getItem(settingsId);
      if (stray) {
        if (await takeSettings({ updated_at: stray.updated_at, photo: await picText(stray.photos?.[0] || stray.photo), extra: { settings: stray.settings } })) changed++;
        await db.deleteItem(settingsId);
      }
    }

    // 1. Pull changes from the cloud (everything, once, after an update that needs it)
    const fullPull = (await db.getMeta('syncVersion')) !== SYNC_VERSION;
    let cursor = (!fullPull && (await db.getMeta('lastPull'))) || '1970-01-01T00:00:00Z';
    for (;;) {
      const url = `${base}?select=*&server_updated_at=gt.${encodeURIComponent(cursor)}&order=server_updated_at.asc&limit=${PULL_PAGE}`;
      const res = await fetch(url, { headers: h });
      if (!res.ok) throw await readError(res, 'Download failed');
      const rows = await res.json();
      const updates = [];
      for (const row of rows) {
        if (row.id === settingsId) { if (await takeSettings(row)) changed++; continue; }
        const local = await db.getItem(row.id);
        if (!local || newer(row.updated_at, local.updated_at)) updates.push(fromRow(row));
        else if (time(row.updated_at) === time(local.updated_at)) {
          const fixed = repairSame(local, fromRow(row));
          if (fixed) updates.push(fixed);
        }
      }
      if (updates.length) { await db.putItems(updates); changed += updates.length; }
      if (rows.length) {
        cursor = rows[rows.length - 1].server_updated_at;
        await db.setMeta('lastPull', cursor);
      }
      if (rows.length < PULL_PAGE) break;
    }

    // 2. Push local changes to the cloud (pictures kept as files on the device travel as text)
    const dirty = (await db.allItems()).filter(i => i.dirty);
    const pushed = [];
    for (let i = 0; i < dirty.length; i += PUSH_BATCH) {
      const batch = dirty.slice(i, i + PUSH_BATCH);
      const rows = await Promise.all(batch.map(async item => toRow(await itemAsText(item))));
      const res = await fetch(`${base}?on_conflict=id`, {
        method: 'POST',
        headers: { ...h, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(rows),
      });
      if (!res.ok) {
        const err = await readError(res, 'Upload failed');
        if (/extra/.test(err.message)) err.message = 'The database needs the one-time update (run update-v2.sql in Supabase).';
        throw err;
      }
      // Only clear the flag if the item was not edited again while uploading.
      const done = [];
      for (const item of batch) {
        const current = await db.getItem(item.id);
        if (current && current.updated_at === item.updated_at) done.push({ ...current, dirty: false });
      }
      await db.putItems(done);
      done.forEach(d => pushed.push({ id: d.id, updated_at: d.updated_at }));
    }

    // 3. Send your settings if they changed here
    const settings = settingsId && await db.getMeta('settings');
    if (settings?.dirty && settings.updated_at) {
      const res = await fetch(`${base}?on_conflict=id`, {
        method: 'POST',
        headers: { ...h, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify([settingsToRow(settings, settingsId)]),
      });
      if (!res.ok) throw await readError(res, 'Upload failed');
      const current = await db.getMeta('settings');
      if (current?.updated_at === settings.updated_at) await db.setMeta('settings', { ...current, dirty: false });
    }

    if (fullPull) await db.setMeta('syncVersion', SYNC_VERSION);
    await db.setMeta('lastSync', new Date().toISOString());
    emit('synced', { changed, pushed });
    return { changed };
  } catch (err) {
    emit(navigator.onLine ? 'error' : 'offline', { message: err.message });
    throw err;
  }
}
