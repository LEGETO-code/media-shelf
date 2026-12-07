// Online look-ups for titles, covers and barcodes. All sources are free and need no account:
//  - Wikipedia + Wikidata (films and TV: poster, year, director)
//  - Apple iTunes Search (albums, audiobooks)
//  - MusicBrainz + Cover Art Archive (music barcodes)
//  - Open Library (books / audiobooks by ISBN)
//  - UPCitemdb free tier (DVD / Blu-ray barcodes, ~100 look-ups a day)
// Every function fails quietly (returns [] or null) so the app keeps working offline.

const TIMEOUT = 9000;
const country = (() => {
  const m = (navigator.language || '').match(/-([A-Z]{2})$/i);
  return m ? m[1].toUpperCase() : 'US';
})();

async function getJSON(url, timeout = TIMEOUT) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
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
    Books: 'media=ebook&entity=ebook',
  }[category] || 'media=all';
  const data = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&${opts}&limit=12&country=${country}`);
  return (data?.results || []).map(r => ({
    title: r.trackName || r.collectionName,
    creator: r.artistName || '',
    year: year(r.releaseDate),
    cover: bigArt(r.artworkUrl100),
    category: category || (r.kind === 'feature-movie' ? 'Movies' : r.wrapperType === 'audiobook' ? 'Audiobooks' : 'Music'),
    subgenre: r.primaryGenreName || null,
    source: 'iTunes',
  })).filter(r => r.title);
}

// Films and TV: Apple's search stopped returning films, so these come from Wikipedia (poster, year)
// and Wikidata (director). Both are free, need no account and allow calls from the browser.
const WIKI_FILMISH = /\b(film|movie|animated|anime|television|tv series|tv special|sitcom|miniseries|series|documentary|directed by)\b/i;
// People, companies and soundtracks also mention "film" ("British film producer"): leave them out.
const WIKI_NOT_A_TITLE = /\b(producer|actor|actress|filmmaker|director|screenwriter|composer|company|studio|distributor|album|soundtrack|score|song|character|novel|singer|musician|sound effect|franchise|festival|award|pinball|video game)\b|^(music|loud|sound)\b/i;
const WIKI_BY = /\b(film|series|sitcom|special|documentary|movie) (by|directed by|created by)\b/i;

// Wikipedia often has no picture for TV series; Apple's TV store still has season artwork.
async function itunesSeasonArt(title) {
  const data = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(title)}&media=tvShow&entity=tvSeason&limit=25&country=${country}`);
  const seasons = (data?.results || []).filter(r => (r.artistName || '').toLowerCase() === title.toLowerCase() && r.artworkUrl100);
  const first = seasons.find(r => /(Season|Series) 1\b/.test(r.collectionName)) || seasons[0];
  return first ? bigArt(first.artworkUrl100) : null;
}

async function wikiQuery(api, params) {
  return getJSON(`${api}?${new URLSearchParams({ format: 'json', formatversion: 2, origin: '*', ...params })}`);
}

// Film genres in a few broad groups (like the music genres), so the list stays short and useful.
export const FILM_GENRES = ['Action & Adventure', 'Comedy', 'Drama', 'Crime & Thriller', 'Horror', 'Sci-Fi & Fantasy',
  'Romance', 'Family', 'Musical', 'War & Western', 'History & Biography'];
// Wikidata's detailed genres ("science fiction film", "sitcom"…) and the group each belongs to.
const GENRE_RULES = [
  [/science fiction|sci-fi|fantasy|space opera|cyberpunk|dystopi|sword and sorcery|time travel|fairy tale/, 'Sci-Fi & Fantasy'],
  [/horror|slasher|zombie|vampire|splatter/, 'Horror'],
  [/action|adventure|superhero|martial arts|disaster|swashbuckler|kaiju|wuxia/, 'Action & Adventure'],
  [/thriller|crime|mystery|detective|heist|gangster|noir|police|legal drama|spy|suspense/, 'Crime & Thriller'],
  [/comedy|sitcom|parody|satire|mockumentary|slapstick|buddy/, 'Comedy'],
  [/romance|romantic|love story/, 'Romance'],
  [/musical|music film|dance film|concert film/, 'Musical'],
  [/\bwar\b|western/, 'War & Western'],
  [/biograph|biopic|historical|history|period piece/, 'History & Biography'],
  [/children|family|christmas/, 'Family'],
  [/drama|coming-of-age|teen|sports/, 'Drama'],
];
// Wikidata lists a film's genres in no special order, and most films have several. So every genre
// gets a vote; broad ones that come with almost anything (drama, family, musical) count for less.
const GENRE_WEIGHT = { Comedy: 1.2, Drama: 0.6, Family: 0.7, Musical: 0.8, Romance: 0.9 };
function mainGenre(labels) {
  const score = new Map();
  for (const raw of labels) {
    const label = raw.toLowerCase();
    let groups = /romantic comedy|rom-com/.test(label) ? ['Romance'] : GENRE_RULES.filter(([re]) => re.test(label)).map(([, g]) => g);
    if (groups.length > 1) groups = groups.filter(g => g !== 'Drama'); // "crime drama" is crime, "war drama" is war
    for (const g of groups) score.set(g, (score.get(g) || 0) + (GENRE_WEIGHT[g] || 1) / groups.length);
  }
  let best = null, top = 0;
  for (const [g, s] of score) if (s > top + 1e-9) { best = g; top = s; } // ties: the one listed first
  return best;
}

const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const ask = (ids, props) => wikiQuery(WIKIDATA, { action: 'wbgetentities', ids: ids.join('|'), props, languages: 'en' });

// Ask Wikidata for many things at once, in groups of 50 (its limit), one group at a time (it limits fast callers).
async function inGroups(ids, props) {
  const out = {};
  for (let i = 0; i < ids.length; i += 50) Object.assign(out, (await ask(ids.slice(i, i + 50), props))?.entities || {});
  return out;
}

// Director(s) and main genre for each film or series (by Wikidata id).
async function wikidataFilmInfo(qids) {
  if (!qids.length) return {};
  const films = await inGroups(qids, 'claims');
  // Preferred statements first, then in Wikidata's order.
  const values = (q, p) => (films[q]?.claims?.[p] || []).slice().sort((a, b) => (b.rank === 'preferred') - (a.rank === 'preferred'))
    .map(c => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
  const who = Object.fromEntries(qids.map(q => [q, values(q, 'P57').slice(0, 3)]));
  const kinds = Object.fromEntries(qids.map(q => [q, values(q, 'P136').slice(0, 10)]));
  const ids = [...new Set([...Object.values(who).flat(), ...Object.values(kinds).flat()])];
  const names = ids.length ? await inGroups(ids, 'labels') : {};
  const name = id => names[id]?.labels?.en?.value;
  return Object.fromEntries(qids.map(q => [q, {
    creator: who[q].map(name).filter(Boolean).join(', '),
    genre: mainGenre(kinds[q].map(name).filter(Boolean)),
  }]));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Just the genres of many films at once (a small answer, unlike their full Wikidata records).
async function wikidataGenres(qids) {
  const labels = new Map(); // Wikidata id → its genre names
  const ids = qids.filter(q => /^Q\d+$/.test(q));
  for (let i = 0; i < ids.length; i += 80) {
    const query = `SELECT ?item ?gLabel WHERE { VALUES ?item { ${ids.slice(i, i + 80).map(q => `wd:${q}`).join(' ')} }
      ?item p:P136 ?st . ?st ps:P136 ?g . FILTER NOT EXISTS { ?st wikibase:rank wikibase:DeprecatedRank }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`;
    let data = null;
    for (let tries = 0; tries < 3 && !data; tries++) {
      if (tries) await sleep(2500);
      data = await getJSON(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, 30000);
    }
    for (const b of data?.results?.bindings || []) {
      const id = b.item?.value?.split('/').pop(), label = b.gLabel?.value;
      if (!id || !label) continue;
      if (!labels.has(id)) labels.set(id, []);
      labels.get(id).push(label);
    }
  }
  return new Map([...labels].map(([id, ls]) => [id, mainGenre(ls)]));
}

/**
 * Find a genre for each film or series: Wikipedia finds the page, Wikidata gives its genres.
 * films: [{ id, title, year, media_type }]. Returns a Map of id → genre (only the ones found).
 * onProgress(done, total) is called as it goes; stop() returning true ends it early.
 */
export async function findFilmGenres(films, { onProgress, stop } = {}) {
  const page = new Map(); // film id → Wikidata id
  let done = 0;
  const plain = s => s.toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const lookUp = async f => {
    const tv = /series|special/i.test(f.media_type || '');
    // "Breaking Bad – Seasons 1–5", "Dumbo – Live Action": search for the name itself.
    const name = f.title.split(/\s+[–—-]\s+/)[0].trim() || f.title;
    const search = () => wikiQuery('https://en.wikipedia.org/w/api.php', {
      action: 'query', generator: 'search', gsrsearch: `${name} ${f.year || ''} ${tv ? 'TV series' : 'film'}`, gsrlimit: 6,
      prop: 'description|pageprops', ppprop: 'wikibase_item',
    });
    let data = await search();
    if (!data) { await sleep(1500); data = await search(); } // Wikipedia was busy: one more try
    const want = plain(name);
    // The best page has the same name and the same year; otherwise the one Wikipedia lists first.
    const score = (p, k) => {
      const years = (`${p.title} ${p.description || ''}`.match(/\b(19|20)\d\d\b/g) || []).map(Number);
      let s = -k * 0.1;
      if (f.year && years.length) s += years.includes(f.year) ? 3 : years.some(y => Math.abs(y - f.year) <= 1) ? 2 : -2;
      const t = plain(p.title);
      s += t === want ? 3 : t.startsWith(want) || want.startsWith(t) ? 1 : 0;
      return s;
    };
    const pages = (data?.query?.pages || []).sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
      .filter(p => {
        const d = p.description || '';
        return p.pageprops?.wikibase_item && WIKI_FILMISH.test(d) && (!WIKI_NOT_A_TITLE.test(d) || WIKI_BY.test(d)) && !/^List of/.test(p.title);
      });
    let best = null, top = -Infinity;
    pages.forEach((p, k) => { const s = score(p, k); if (s > top) { best = p; top = s; } });
    if (best) page.set(f.id, best.pageprops.wikibase_item);
  };
  // A few at a time: quick, but gentle with Wikipedia.
  const queue = [...films];
  await Promise.all([0, 1, 2].map(async () => {
    while (queue.length && !stop?.()) {
      const f = queue.shift();
      try { await lookUp(f); } catch { /* skip this one */ }
      onProgress?.(++done, films.length + 1);
    }
  }));
  // Stopped early: the ones found so far are still finished off (one quick question to Wikidata).
  const found = new Map();
  if (!page.size) return found;
  const genres = await wikidataGenres([...new Set(page.values())]);
  for (const [id, q] of page) if (genres.get(q)) found.set(id, genres.get(q));
  onProgress?.(films.length + 1, films.length + 1);
  return found;
}

async function wikipediaFilmSearch(query) {
  const search = q => wikiQuery('https://en.wikipedia.org/w/api.php', {
    action: 'query', generator: 'search', gsrsearch: q, gsrlimit: 10,
    prop: 'pageimages|description|pageprops', piprop: 'thumbnail', pithumbsize: 500, pilicense: 'any', ppprop: 'wikibase_item',
  });
  // Ask twice: once leaning towards films, once as typed (for TV series and exact titles).
  const [a, b] = await Promise.all([search(`${query} film`), search(query)]);
  const seen = new Set();
  const pages = [...(b?.query?.pages || []), ...(a?.query?.pages || [])]
    .sort((x, y) => (x.index ?? 99) - (y.index ?? 99))
    .filter(p => {
      const d = p.description || '';
      if (seen.has(p.pageid) || !WIKI_FILMISH.test(d) || /^List of/.test(p.title)) return false;
      seen.add(p.pageid);
      return !WIKI_NOT_A_TITLE.test(d) || WIKI_BY.test(d);
    });
  const top = pages.slice(0, 10);
  let info = {};
  try { info = await wikidataFilmInfo([...new Set(top.map(p => p.pageprops?.wikibase_item).filter(Boolean))]); } catch { /* still show results */ }
  const results = top.map(p => {
    const desc = p.description || '';
    const tv = /television|tv series|sitcom|miniseries|\bseries\b/i.test(desc) && !/\bfilm\b/i.test(desc);
    const special = /tv special|television special/i.test(desc);
    const more = info[p.pageprops?.wikibase_item] || {};
    return {
      title: p.title.replace(/\s*\((?:\d{4} )?(?:[\w-]+ )?(?:film|movie|TV series|television series|miniseries)\)$/i, ''),
      creator: more.creator || (desc.match(/\b(?:by|directed by) ([^,;(]+)$/i)?.[1] || '').trim(),
      genre: more.genre || null,
      year: year((desc.match(/\b(19|20)\d\d\b/) || p.title.match(/\b(19|20)\d\d\b/) || [])[0]),
      cover: p.thumbnail?.source || null,
      category: 'Movies',
      media_type: special ? 'TV special' : tv ? 'TV series' : /documentary/i.test(desc) ? 'Documentary' : 'Movie',
      style: /\banime\b/i.test(desc) ? 'Anime' : /animat|cartoon|stop-motion/i.test(desc) ? 'Animated' : null,
      detail: desc,
      source: 'Wikipedia',
    };
  });
  // Fill in missing pictures for the first couple of TV series.
  await Promise.all(results.filter(r => !r.cover && r.media_type === 'TV series').slice(0, 2).map(async r => {
    try { r.cover = await itunesSeasonArt(r.title); } catch { /* keep without picture */ }
  }));
  return results;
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

async function openLibrarySearch(query, category = 'Audiobooks') {
  const data = await getJSON(`https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=8&fields=title,author_name,first_publish_year,cover_i`);
  return (data?.docs || []).map(d => ({
    title: d.title,
    creator: (d.author_name || []).slice(0, 2).join(', '),
    year: d.first_publish_year || null,
    cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : null,
    category,
    source: 'Open Library',
  }));
}

// Books: Apple Books first (good covers), then Open Library (older and less known books), asked together.
async function bookSearch(query) {
  const [apple, ol] = await Promise.all([itunesSearch(query, 'Books'), openLibrarySearch(query, 'Books')]);
  return [...apple.slice(0, 8), ...ol].slice(0, 15);
}

/** Find details online. category: Movies, Music, Audiobooks, Books, or '' for anything. */
export async function searchOnline(query, category) {
  if (!query?.trim() || !navigator.onLine) return [];
  if (category === 'Movies') return wikipediaFilmSearch(query.trim());
  if (category === 'Books') return bookSearch(query.trim());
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

// A book's barcode (ISBN). The edition says what it is: a printed book (and its binding), or an
// audiobook on CD. When it doesn't say, category is left empty and the app decides (see resultCategory).
async function openLibraryISBN(code) {
  const [data, ed] = await Promise.all([
    getJSON(`https://openlibrary.org/search.json?isbn=${code}&fields=title,author_name,first_publish_year,cover_i`),
    getJSON(`https://openlibrary.org/isbn/${code}.json`),
  ]);
  const d = data?.docs?.[0];
  if (!d?.title && !ed?.title) return null;
  const pf = String(ed?.physical_format || '').toLowerCase();
  const audio = /audio|\bcd\b|cassette|mp3/.test(pf);
  const binding = audio ? null : /hard/.test(pf) ? 'Hardback' : /paper|mass market/.test(pf) ? 'Paperback' : /kindle|e-?book/.test(pf) ? 'Kindle' : null;
  const coverId = d?.cover_i || ed?.covers?.find(c => c > 0);
  return {
    title: d?.title || ed.title, creator: (d?.author_name || []).slice(0, 2).join(', '),
    year: d?.first_publish_year || +(String(ed?.publish_date || '').match(/\b\d{4}\b/)?.[0]) || null,
    cover: coverId ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg` : null,
    isbn: true, category: audio ? 'Audiobooks' : pf ? 'Books' : null, format: audio ? 'CD' : null,
    choices: binding ? { binding } : null, source: 'Open Library',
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

/** Whether a picture on the web loads (and isn't a site's tiny blank "no cover" image). */
export const canLoad = (url, timeout = 10000) => new Promise(ok => {
  const img = new Image();
  const t = setTimeout(() => { img.src = ''; ok(false); }, timeout);
  img.onload = () => { clearTimeout(t); ok(img.naturalWidth > 9 && img.naturalHeight > 9); };
  img.onerror = () => { clearTimeout(t); ok(false); };
  img.src = url;
});

// Try to turn an online cover into a small stored picture (so it works offline and syncs).
// Some sites don't allow this; then we keep the web address and the app caches the image.
export async function coverToDataURL(url, max = 600) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { mode: 'cors', signal: ctrl.signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    const bmpUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = bmpUrl; });
      if (img.naturalWidth < 10 || img.naturalHeight < 10) return null; // a site's blank "no cover" image
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.8);
    } finally { URL.revokeObjectURL(bmpUrl); }
  } catch { return null; } finally { clearTimeout(t); }
}
