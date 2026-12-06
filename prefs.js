// Names and choices you can change in Settings → Names & categories.
// Items keep the original stored values (category "Movies", type "Movie", …), so renaming
// something never has to change your items, and older copies of the app keep working.

export const BUILTIN_CATEGORIES = [
  { id: 'Movies', name: 'Film & TV', like: 'Movies' },
  { id: 'Music', name: 'Music', like: 'Music' },
  { id: 'Audiobooks', name: 'Audiobooks', like: 'Audiobooks' },
];
// What a category "works like": which details it has (Type/Style/Audience or Genre),
// its usual formats, and where "Find details" looks. '' = something else.
export const KINDS = ['Movies', 'Music', 'Audiobooks', ''];
const KIND_CREATOR = { Movies: 'Director', Music: 'Artist', Audiobooks: 'Author / Narrator', '': 'Creator' };
const KIND_ICON = { Movies: '🎬', Music: '🎵', Audiobooks: '🎧', '': '📦' };
export const kindCreator = like => KIND_CREATOR[like] ?? KIND_CREATOR[''];
export const kindIcon = like => KIND_ICON[like] ?? KIND_ICON[''];

export const VIEW_NAMES = { owned: 'Collection', wishlist: 'Wishlist', loaned: 'Lent out' };

// Film & TV labels. Each item stores the value; the label is what you see.
export const LABEL_GROUPS = {
  media_type: { name: 'Type', options: ['Movie', 'TV series', 'TV special', 'Documentary'] },
  style: { name: 'Style', options: ['Live action', 'Animated', 'Anime'] },
  audience: { name: 'Audience', options: ['Kids & family', 'Adults'] },
};
export const LABEL_FIELDS = Object.keys(LABEL_GROUPS);

// Category ids the app uses for itself.
export const RESERVED = ['All', '__settings__'];

const clean = v => (typeof v === 'string' ? v.trim() : '');

/**
 * Combine the saved changes with the original names.
 * s: the saved settings (or nothing); used: categories your items use, so none ever goes missing.
 */
export function resolvePrefs(s, used = []) {
  s = s || {};
  const views = Object.fromEntries(Object.entries(VIEW_NAMES).map(([k, d]) => [k, clean(s.views?.[k]) || d]));

  const builtins = new Map(BUILTIN_CATEGORIES.map(c => [c.id, c]));
  const cats = [], seen = new Set();
  const add = (c, base) => {
    const like = base ? base.like : KINDS.includes(c.like) ? c.like : '';
    cats.push({
      id: c.id, builtin: !!base, like,
      name: clean(c.name) || base?.name || c.id,
      icon: clean(c.icon) || kindIcon(like),
      creator: clean(c.creator) || kindCreator(like),
    });
    seen.add(c.id);
  };
  for (const c of Array.isArray(s.categories) ? s.categories : []) {
    if (c?.id && !seen.has(c.id) && !RESERVED.includes(c.id)) add(c, builtins.get(c.id));
  }
  for (const b of BUILTIN_CATEGORIES) if (!seen.has(b.id)) add(b, b);
  // An item whose category isn't in the list (e.g. it arrived before the settings did) still gets a tab.
  for (const id of used) if (id && !seen.has(id) && !RESERVED.includes(id)) add({ id }, null);

  const labels = {};
  for (const [f, g] of Object.entries(LABEL_GROUPS)) {
    const saved = s.labels?.[f];
    const opts = Array.isArray(saved?.options) ? saved.options.filter(o => clean(o?.value)) : g.options.map(value => ({ value }));
    labels[f] = { name: clean(saved?.name) || g.name, options: opts.map(o => ({ value: o.value, label: clean(o.label) || o.value })) };
  }
  return { views, cats, catMap: new Map(cats.map(c => [c.id, c])), labels };
}
