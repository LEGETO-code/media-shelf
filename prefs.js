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

// Every category can have choices of its own (Version, Binding, Platform…), picked with a tap when adding
// something and shown as filter buttons in its tab. Items keep each choice under the group's id in
// item.choices, so renaming a group or a choice never has to change your items.
// These are suggestions, used until you change a category's choices yourself.
const AUDIENCE_GROUP = { id: 'audience', name: 'Audience', options: ['Kids & family', 'Teens', 'Adults'] };
const SUGGESTED_GROUPS = {
  audiobooks: [{ id: 'version', name: 'Version', options: ['Unabridged', 'Abridged', 'Dramatised', 'Full cast'] }, AUDIENCE_GROUP],
  books: [{ id: 'binding', name: 'Binding', options: ['Hardback', 'Paperback', 'Box set', 'Kindle'] },
    { id: 'kind', name: 'Kind', options: ['Fiction', 'Non-fiction'] }, AUDIENCE_GROUP],
};
const isBooks = name => /^(my )?books?$/i.test(String(name || '').trim());
export const isBooksName = isBooks;
const suggestedGroups = c => (c.id === 'Audiobooks' ? SUGGESTED_GROUPS.audiobooks : isBooks(c.name) ? SUGGESTED_GROUPS.books : [])
  .map(g => ({ id: g.id, name: g.name, options: g.options.map(value => ({ value, label: value })) }));
// The "Box set / series" box: films, audiobooks and books have it to start with; any category can.
const suggestedSeries = c => c.like === 'Movies' || c.id === 'Audiobooks' || isBooks(c.name);
/** What a new category starts with ({ id, like, name }): the suggested choices and Box set / series box. */
export const suggestionsFor = c => ({ groups: suggestedGroups(c), series: suggestedSeries(c) });
// Choices added to the suggestions after they first came out. Choices you had already saved get each one
// once (Settings → Names & categories then records it in "added"), so one you remove stays removed.
const LATER = [{ key: 'books-kindle', books: true, group: 'binding', value: 'Kindle' }];
export const LATER_KEYS = LATER.map(a => a.key);
function addLater(cat, s) {
  for (const a of LATER) {
    if (s.added?.includes(a.key) || (a.books && !isBooks(cat.name))) continue;
    const g = cat.groups.find(x => x.id === a.group);
    const same = o => [o.value, o.label].some(v => v.toLowerCase() === a.value.toLowerCase());
    if (g && !g.options.some(same)) g.options.push({ value: a.value, label: a.value });
  }
}

const clean = v => (typeof v === 'string' ? v.trim() : '');

// A category's choices as saved (or the suggestions), tidied: each group with an id, a name and its choices.
function groupsOf(saved, c) {
  if (!Array.isArray(saved)) return suggestedGroups(c);
  const seen = new Set();
  return saved.filter(g => clean(g?.id) && !seen.has(g.id) && seen.add(g.id)).map(g => ({
    id: g.id,
    name: clean(g.name) || 'Choices',
    options: (Array.isArray(g.options) ? g.options : []).filter(o => clean(o?.value))
      .map(o => ({ value: o.value, label: clean(o.label) || o.value })),
  }));
}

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
    const cat = {
      id: c.id, builtin: !!base, like,
      name: clean(c.name) || base?.name || c.id,
      icon: clean(c.icon) || kindIcon(like),
      creator: clean(c.creator) || kindCreator(like),
    };
    cat.groups = groupsOf(c.groups, cat);
    if (Array.isArray(c.groups)) addLater(cat, s);
    cat.series = typeof c.series === 'boolean' ? c.series : suggestedSeries(cat);
    cats.push(cat);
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
