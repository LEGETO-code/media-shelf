// Online look-ups for titles, covers and barcodes. All sources are free and need no account:
//  - Apple iTunes Search (movies, albums, audiobooks)
//  - MusicBrainz + Cover Art Archive (music barcodes)
//  - Open Library (books / audiobooks by ISBN)
//  - UPCitemdb free tier (DVD / Blu-ray barcodes, ~100 look-ups a day)
// Every function fails quietly (returns [] or null) so the app keeps working offline.

const TIMEOUT = 9000;
const country = (() => {
  const m = (navigator.language || '').match(/-([A-Z]{2})$/i);
  return m ? m[1].toUpperCase() : 'US';
})();

async function getJSON(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; } finally { clearTimeout(t); }
}

// iTunes is called with JSONP, which works in every browser regardless of CORS rules.
let jsonpId = 0;
function jsonp(url) {
  return new Promise(resolve => {
    const name = `__ms_jsonp_${Date.now()}_${jsonpId++}`;
    const script = document.createElement('script');
    const done = data => { clearTimeout(timer); delete window[name]; script.remove(); resolve(data); };
    const timer = setTimeout(() => done(null), TIMEOUT);
    window[name] = data => done(data);
    script.onerror = () => done(null);
    script.src = `${url}${url.includes('?') ? '&' : '?'}callback=${name}`;
    document.head.appendChild(script);
  });
}

const year = d => (d && /^\d{4}/.test(d) ? parseInt(d.slice(0, 4), 10) : null);
const bigArt = u => (u ? u.replace(/\/\d+x\d+(bb)?\.(jpg|png)$/, '/600x600bb.jpg') : null);

export function guessFormat(text = '') {
  const t = text.toLowerCase();
  if (/4k|uhd/.test(t)) return '4K UHD Blu-ray';
  if (/blu-?ray/.test(t)) return 'Blu-ray';
  if (/\bdvd\b/.test(t)) return 'DVD';
  if (/\bvhs\b/.test(t)) return 'VHS';
  if (/laser ?disc/.test(t)) return 'LaserDisc';
  if (/vinyl|\blp\b|12"|7"/.test(t)) return 'Vinyl';
  if (/cassette|\bmc\b/.test(t)) return 'Cassette';
  if (/minidisc/.test(t)) return 'MiniDisc';
  if (/\bcd\b|compact disc/.test(t)) return 'CD';
  return null;
}
const MOVIE_FORMATS = ['DVD', 'Blu-ray', '4K UHD Blu-ray', 'VHS', 'LaserDisc'];

// ---------- search by title ----------
async function itunesSearch(query, category) {
  const opts = {
    Movies: 'media=movie&entity=movie',
    Music: 'media=music&entity=album',
    Audiobooks: 'media=audiobook&entity=audiobook',
  }[category] || 'media=all';
  const data = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&${opts}&limit=12&country=${country}`);
  return (data?.results || []).map(r => ({
    title: r.trackName || r.collectionName,
    creator: r.artistName || '',
    year: year(r.releaseDate),
    cover: bigArt(r.artworkUrl100),
    category: category || (r.kind === 'feature-movie' ? 'Movies' : r.wrapperType === 'audiobook' ? 'Audiobooks' : 'Music'),
    source: 'iTunes',
  })).filter(r => r.title);
}

async function musicbrainzSearch(query) {
  const data = await getJSON(`https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=8`);
  return (data?.['release-groups'] || []).map(r => ({
    title: r.title,
    creator: (r['artist-credit'] || []).map(a => a.name + (a.joinphrase || '')).join('').trim(),
    year: year(r['first-release-date']),
    cover: `https://coverartarchive.org/release-group/${r.id}/front-500`,
    category: 'Music',
    source: 'MusicBrainz',
  }));
}

async function openLibrarySearch(query) {
  const data = await getJSON(`https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=8&fields=title,author_name,first_publish_year,cover_i`);
  return (data?.docs || []).map(d => ({
    title: d.title,
    creator: (d.author_name || []).slice(0, 2).join(', '),
    year: d.first_publish_year || null,
    cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : null,
    category: 'Audiobooks',
    source: 'Open Library',
  }));
}

export async function searchOnline(query, category) {
  if (!query?.trim() || !navigator.onLine) return [];
  let results = await itunesSearch(query, category);
  if (results.length < 3) {
    const more = category === 'Music' ? await musicbrainzSearch(query)
      : category === 'Audiobooks' ? await openLibrarySearch(query) : [];
    results = results.concat(more);
  }
  return results.slice(0, 15);
}

// ---------- look up a barcode ----------
const isISBN = code => /^97[89]\d{10}$/.test(code);

async function openLibraryISBN(code) {
  const data = await getJSON(`https://openlibrary.org/search.json?isbn=${code}&fields=title,author_name,first_publish_year,cover_i`);
  const d = data?.docs?.[0];
  if (!d) return null;
  return {
    title: d.title, creator: (d.author_name || []).slice(0, 2).join(', '), year: d.first_publish_year || null,
    cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : `https://covers.openlibrary.org/b/isbn/${code}-L.jpg`,
    category: 'Audiobooks', format: 'CD', source: 'Open Library',
  };
}

async function musicbrainzBarcode(code) {
  const data = await getJSON(`https://musicbrainz.org/ws/2/release/?query=barcode:${code}&fmt=json&limit=1`);
  const r = data?.releases?.[0];
  if (!r || (r.score ?? 100) < 90) return null;
  const mediaFormat = r.media?.[0]?.format || '';
  return {
    title: r.title,
    creator: (r['artist-credit'] || []).map(a => a.name + (a.joinphrase || '')).join('').trim(),
    year: year(r.date),
    cover: `https://coverartarchive.org/release/${r.id}/front-500`,
    category: 'Music', format: guessFormat(mediaFormat) || 'CD', source: 'MusicBrainz',
  };
}

async function itunesBarcode(code) {
  const data = await jsonp(`https://itunes.apple.com/lookup?upc=${code}&country=${country}`);
  const r = data?.results?.[0];
  if (!r) return null;
  const movie = r.kind === 'feature-movie' || r.wrapperType === 'track' && r.kind === 'feature-movie';
  return {
    title: r.collectionName || r.trackName, creator: r.artistName || '', year: year(r.releaseDate),
    cover: bigArt(r.artworkUrl100), category: movie ? 'Movies' : 'Music', format: movie ? null : 'CD', source: 'iTunes',
  };
}

async function upcItemDb(code) {
  const data = await getJSON(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`);
  const it = data?.items?.[0];
  if (!it) return null;
  const format = guessFormat(`${it.title} ${it.category || ''}`);
  const cleanTitle = it.title
    .replace(/\s*[\[(][^\])]*(dvd|blu-?ray|4k|uhd|vhs|cd|vinyl|lp|widescreen|edition|region|import)[^\])]*[\])]/gi, '')
    .replace(/\s*-\s*(dvd|blu-?ray|4k uhd|vhs|cd|vinyl)\b.*$/i, '')
    .trim();
  const category = MOVIE_FORMATS.includes(format) || /movie|film|dvd|video/i.test(it.category || '') ? 'Movies'
    : /book/i.test(it.category || '') ? 'Audiobooks' : format ? 'Music' : null;
  return {
    title: cleanTitle || it.title, creator: it.brand || '', year: null,
    cover: it.images?.[0] || null, category, format, source: 'UPCitemdb',
  };
}

export async function lookupBarcode(code) {
  if (!code || !navigator.onLine) return null;
  const tries = isISBN(code) ? [openLibraryISBN] : [musicbrainzBarcode, itunesBarcode, upcItemDb];
  for (const fn of tries) {
    try { const r = await fn(code); if (r?.title) return { ...r, barcode: code }; } catch { /* try next */ }
  }
  return null;
}

// Try to turn an online cover into a small stored picture (so it works offline and syncs).
// Some sites don't allow this; then we keep the web address and the app caches the image.
export async function coverToDataURL(url, max = 600) {
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) return null;
    const blob = await res.blob();
    const bmpUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = bmpUrl; });
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.8);
    } finally { URL.revokeObjectURL(bmpUrl); }
  } catch { return null; }
}
