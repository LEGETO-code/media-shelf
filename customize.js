// Settings → Names & categories: rename the tabs and categories (with an icon from the grid or any
// emoji), add your own categories, give each category choices of its own (Version, Binding,
// Platform…) and a Box set / series box, and change the Film & TV choices (Type, Style, Audience).
// Nothing is saved until you tap Save.
import { BUILTIN_CATEGORIES, VIEW_NAMES, LABEL_GROUPS, LABEL_FIELDS, KINDS, RESERVED, kindCreator, kindIcon, suggestionsFor, LATER_KEYS } from './prefs.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const plural = n => `${n} item${n === 1 ? '' : 's'}`;

// Icons to pick from with a tap (any other emoji can be typed or pasted in the Icon box).
const ICONS = ['🎬', '🎞️', '📺', '📼', '💿', '📀', '🎵', '🎶', '🎸', '🎹', '🎧', '🎙️', '📻', '📚', '📖', '📕', '📰', '🦸',
  '🎮', '🕹️', '👾', '💾', '💻', '📱', '🎲', '♟️', '🧩', '🃏', '🧸', '🧱', '🤖', '🚂', '🚗', '✈️', '🪙', '📮', '🖼️', '🎨',
  '📷', '⌚', '👟', '👕', '💍', '🍷', '☕', '🪴', '⚽', '🏆', '🎁', '⭐', '🔑', '🧰', '📦'];
// A new category gets an icon that fits its name, when one does (first match wins).
const ICON_WORDS = [
  [/board ?games?|dice|tabletop/i, '🎲'], [/chess/i, '♟️'], [/puzzle|jigsaw/i, '🧩'],
  [/trading cards?|pok[eé]mon|\bcards?\b|\btcg\b/i, '🃏'],
  [/retro|arcade/i, '🕹️'], [/games?\b|gaming|xbox|playstation|\bps[1-5]\b|nintendo|switch|\bwii\b|sega/i, '🎮'],
  [/comic|graphic novel|manga/i, '🦸'], [/vinyl|records?\b|\blps?\b/i, '💿'], [/cassette|tapes?\b|vhs/i, '📼'],
  [/\bcds?\b|albums?|music|songs?/i, '🎵'], [/audio|podcast/i, '🎧'], [/books?|novels?|librar/i, '📚'],
  [/magazines?|newspapers?/i, '📰'], [/lego|bricks?/i, '🧱'], [/toys?|plush|teddy/i, '🧸'], [/figures?|robots?/i, '🤖'],
  [/shoes?|sneakers?|trainers?/i, '👟'], [/trains?|railway/i, '🚂'], [/\bcars?\b|vehicles?|diecast/i, '🚗'],
  [/coins?|money|notes/i, '🪙'], [/stamps?/i, '📮'], [/posters?|prints?|paintings?|\bart\b/i, '🖼️'],
  [/photos?|cameras?/i, '📷'], [/watch(es)?\b/i, '⌚'], [/cloth|shirts?|t-shirts?/i, '👕'], [/jewel|rings?\b/i, '💍'],
  [/wine|whisk|spirits?/i, '🍷'], [/plants?/i, '🪴'], [/sports?|football|soccer/i, '⚽'],
  [/\btv\b|series|shows?/i, '📺'], [/films?|movies?|dvds?|blu-?rays?/i, '🎬'], [/software|programs?/i, '💾'], [/tools?/i, '🧰'],
];
const iconFor = name => ICON_WORDS.find(([re]) => re.test(name))?.[1] || kindIcon('');

let draft = null;   // the changes being made
let counts = null;  // how many items use each category / choice
let done = null;    // resolves the open dialog

const dlg = () => $('#customDialog');
const body = () => $('#customBody');

function kindName(like) {
  if (!like) return 'Something else (genres)';
  const name = draft.cats.find(c => c.id === like)?.name || BUILTIN_CATEGORIES.find(c => c.id === like).name;
  return like === 'Movies' ? `${name} (type, style, audience)` : `${name} (genres)`;
}

function render() {
  const open = new Set([...body().querySelectorAll('details[open]')].map(d => d.dataset.key));
  const film = draft.cats.find(c => c.id === 'Movies')?.name || 'Film & TV';
  body().innerHTML = `
    <section class="card">
      <h3>Tabs</h3>
      <p class="muted">The three tabs at the top. Leave a box empty to go back to the original name.</p>
      ${Object.entries(VIEW_NAMES).map(([k, d]) => `
        <label class="field"><span>${esc(d)}</span><input data-view="${k}" value="${esc(draft.views[k])}" placeholder="${esc(d)}" maxlength="24" autocomplete="off"></label>`).join('')}
    </section>

    <section class="card">
      <h3>Categories</h3>
      <p class="muted">Tap a category to rename it, change its icon or move it. Your own categories can be removed once nothing is in them.</p>
      <div class="edit-list">
        ${draft.cats.map((c, n) => catHTML(c, n, open.has(`cat:${c.id}`), open)).join('')}
      </div>
      <div class="input-with-btn">
        <input id="newCatName" placeholder="New category, e.g. Video games" maxlength="30" autocomplete="off" aria-label="New category name">
        <button type="button" class="btn" data-add-cat>Add</button>
      </div>
    </section>

    <section class="card">
      <h3>${esc(film)} choices</h3>
      <p class="muted">Rename, add or remove the choices you pick from when adding a film or series. A choice that's in use can't be removed.</p>
      <div class="edit-list">
        ${LABEL_FIELDS.map(f => groupHTML(f, open.has(`group:${f}`))).join('')}
      </div>
    </section>
    <p class="form-error" id="customError" hidden></p>`;
}

// One group of a category's own choices (e.g. Version: Unabridged, Abridged…).
function catGroupHTML(c, n, g, k, openKeys) {
  const key = `cg:${c.id}:${g.id}`;
  const usedGroup = counts.groups.get(`${c.id}\u0001${g.id}`) || 0;
  return `
    <details class="more edit" data-key="${esc(key)}"${openKeys.has(key) ? ' open' : ''}>
      <summary><span class="sum"><span class="sum-name">${esc(g.name)}</span><span class="muted sum-list">${esc(g.options.map(o => o.label).join(', ') || 'No choices')}</span></span></summary>
      <label class="field"><span>Name of this group</span><input data-gname="${n}:${k}" value="${esc(g.name)}" placeholder="Choices" maxlength="24" autocomplete="off"></label>
      <div class="field"><span>Choices</span>
        <ul class="opt-list">
          ${g.options.map((o, i) => {
            const used = counts.choices.get(`${c.id}\u0001${g.id}\u0001${o.value}`) || 0;
            return `<li><input data-gopt="${n}:${k}:${i}" value="${esc(o.label)}" placeholder="${esc(o.value)}" maxlength="30" autocomplete="off" aria-label="Choice ${i + 1}">
              <span class="n">${used ? plural(used) : 'unused'}</span>
              <button type="button" class="icon-x" data-gdel-opt="${n}:${k}:${i}" aria-label="Remove ${esc(o.label)}"${used ? ' disabled title="In use, so it can\'t be removed"' : ''}>×</button></li>`;
          }).join('')}
        </ul>
      </div>
      <div class="input-with-btn">
        <input data-gnew="${n}:${k}" placeholder="Add a choice" maxlength="30" autocomplete="off" aria-label="New ${esc(g.name)} choice">
        <button type="button" class="btn ghost" data-gadd="${n}:${k}">Add</button>
      </div>
      ${usedGroup ? `<p class="muted small">Used by ${plural(usedGroup)}, so it can't be removed.</p>`
        : `<button type="button" class="btn danger wide" data-gdel="${n}:${k}">Remove ${esc(g.name || 'this group')}</button>`}
    </details>`;
}

function catHTML(c, n, open, openKeys) {
  const used = counts.cats.get(c.id) || 0;
  const builtin = BUILTIN_CATEGORIES.find(b => b.id === c.id);
  return `
    <details class="more edit" data-key="cat:${esc(c.id)}"${open ? ' open' : ''}>
      <summary><span class="sum"><span class="sum-icon">${esc(c.icon)}</span><span class="sum-name">${esc(c.name)}</span></span><span class="muted">${used || ''}</span></summary>
      <div class="icon-name">
        <label class="field"><span>Icon</span><input data-cat="${n}" data-k="icon" value="${esc(c.icon)}" maxlength="16" autocomplete="off"></label>
        <label class="field"><span>Name</span><input data-cat="${n}" data-k="name" value="${esc(c.name)}" placeholder="${esc(builtin?.name || c.id)}" maxlength="30" autocomplete="off"></label>
      </div>
      <div class="icon-grid" role="group" aria-label="Pick an icon">
        ${ICONS.map(i => `<button type="button" class="icon-pick${i === c.icon ? ' on' : ''}" data-icon-for="${n}" data-icon="${i}" aria-label="Use ${i}" aria-pressed="${i === c.icon}">${i}</button>`).join('')}
      </div>
      <p class="muted small">Tap an icon, or type or paste any emoji in the Icon box.</p>
      <label class="field"><span>Name for who made it</span><input data-cat="${n}" data-k="creator" value="${esc(c.creator)}" placeholder="${esc(kindCreator(c.like))}" maxlength="30" autocomplete="off"></label>
      ${builtin ? '' : `
      <label class="field"><span>Works like</span>
        <select data-cat="${n}" data-k="like">${KINDS.map(k => `<option value="${k}"${k === c.like ? ' selected' : ''}>${esc(kindName(k))}</option>`).join('')}</select>
      </label>
      <p class="muted small">This decides the details you fill in, and where “Find details” looks.</p>`}
      <div class="field"><span>Choices for ${esc(c.name || 'this category')}</span>
        <p class="muted small">${c.like === 'Movies' ? 'Type, Style and Audience are further down. Add more choices of this category’s own here.' : 'Picked with a tap when adding something, and shown as filter buttons in this tab.'}</p>
        ${c.groups.length ? `<div class="edit-list">${c.groups.map((g, k) => catGroupHTML(c, n, g, k, openKeys)).join('')}</div>` : ''}
        <div class="input-with-btn">
          <input data-new-group="${n}" placeholder="New group, e.g. ${c.like === 'Movies' ? 'Edition' : 'Platform'}" maxlength="24" autocomplete="off" aria-label="New group of choices for ${esc(c.name)}">
          <button type="button" class="btn ghost" data-add-group="${n}">Add</button>
        </div>
      </div>
      <label class="check-row"><input type="checkbox" data-series="${n}"${c.series ? ' checked' : ''}><span>A “Box set / series” box (e.g. Harry Potter series)</span></label>
      <div class="mini-row">
        <button type="button" class="btn ghost" data-move="${n}" data-dir="-1"${n === 0 ? ' disabled' : ''}>↑ Move up</button>
        <button type="button" class="btn ghost" data-move="${n}" data-dir="1"${n === draft.cats.length - 1 ? ' disabled' : ''}>↓ Move down</button>
      </div>
      ${builtin ? '' : used
        ? `<p class="muted small">To remove this category, first move or delete its ${plural(used)}.</p>`
        : `<button type="button" class="btn danger wide" data-remove-cat="${n}">Remove category</button>`}
    </details>`;
}

function groupHTML(f, open) {
  const g = draft.labels[f];
  return `
    <details class="more edit" data-key="group:${f}"${open ? ' open' : ''}>
      <summary><span class="sum"><span class="sum-name">${esc(g.name)}</span><span class="muted sum-list">${esc(g.options.map(o => o.label).join(', ') || 'No choices')}</span></span></summary>
      <label class="field"><span>Name of this label</span><input data-group="${f}" value="${esc(g.name)}" placeholder="${esc(LABEL_GROUPS[f].name)}" maxlength="24" autocomplete="off"></label>
      <div class="field"><span>Choices</span>
        <ul class="opt-list">
          ${g.options.map((o, i) => {
            const used = counts.labels[f].get(o.value) || 0;
            return `<li><input data-opt="${f}" data-i="${i}" value="${esc(o.label)}" placeholder="${esc(o.value)}" maxlength="30" autocomplete="off" aria-label="Choice ${i + 1}">
              <span class="n">${used ? plural(used) : 'unused'}</span>
              <button type="button" class="icon-x" data-del-opt="${f}" data-i="${i}" aria-label="Remove ${esc(o.label)}"${used ? ' disabled title="In use, so it can\'t be removed"' : ''}>×</button></li>`;
          }).join('')}
        </ul>
      </div>
      <div class="input-with-btn">
        <input data-new-opt="${f}" placeholder="Add a choice" maxlength="30" autocomplete="off" aria-label="New ${esc(g.name)} choice">
        <button type="button" class="btn ghost" data-add-opt="${f}">Add</button>
      </div>
    </details>`;
}

function showError(msg) {
  const el = $('#customError');
  if (!el) return;
  el.textContent = msg || ''; el.hidden = !msg;
  if (msg) el.scrollIntoView({ block: 'nearest' });
}

function onInput(e) {
  const t = e.target;
  if (t.dataset.view) draft.views[t.dataset.view] = t.value;
  else if (t.dataset.cat && t.dataset.k) {
    const c = draft.cats[+t.dataset.cat], k = t.dataset.k;
    if (k === 'like') {
      if (c.like === t.value) return;
      // Keep the icon and "who made it" in step with the new kind, unless you changed them yourself.
      if (!c.creator.trim() || c.creator === kindCreator(c.like)) c.creator = kindCreator(t.value);
      if (!c.icon.trim() || c.icon === kindIcon(c.like)) c.icon = kindIcon(t.value);
      c.like = t.value;
      return render();
    }
    c[k] = t.value;
    const sum = t.closest('details')?.querySelector(k === 'icon' ? '.sum-icon' : '.sum-name');
    if (sum && (k === 'icon' || k === 'name')) sum.textContent = t.value.trim() || t.placeholder;
    if (k === 'icon') markIcon(+t.dataset.cat);
  } else if (t.dataset.gname) {
    const [n, k] = t.dataset.gname.split(':').map(Number);
    draft.cats[n].groups[k].name = t.value;
    t.closest('details').querySelector('.sum-name').textContent = t.value.trim() || t.placeholder;
  } else if (t.dataset.gopt) {
    const [n, k, i] = t.dataset.gopt.split(':').map(Number);
    const g = draft.cats[n].groups[k];
    g.options[i].label = t.value;
    t.closest('details').querySelector('.sum-list').textContent = g.options.map(o => o.label.trim() || o.value).join(', ');
  } else if (t.dataset.series) {
    draft.cats[+t.dataset.series].series = t.checked;
  } else if (t.dataset.group) {
    draft.labels[t.dataset.group].name = t.value;
    t.closest('details').querySelector('.sum-name').textContent = t.value.trim() || t.placeholder;
  } else if (t.dataset.opt) {
    draft.labels[t.dataset.opt].options[+t.dataset.i].label = t.value;
    const g = draft.labels[t.dataset.opt];
    t.closest('details').querySelector('.sum-list').textContent = g.options.map(o => o.label.trim() || o.value).join(', ');
  }
}

function addCategory() {
  const input = $('#newCatName');
  const name = input.value.trim();
  if (!name) { input.focus(); return showError('Type a name for the new category.'); }
  if (draft.cats.some(c => same(c.name, name)) || same(name, 'All')) return showError(`There is already a category called “${name}”.`);
  // The stored name stays the same even if you rename the category later.
  const taken = new Set([...draft.cats.map(c => c.id.toLowerCase()), ...RESERVED.map(r => r.toLowerCase())]);
  let id = name, k = 2;
  while (taken.has(id.toLowerCase())) id = `${name} ${k++}`;
  // A new "Books" starts with the suggested choices (Binding, Kind, Audience) and a Box set / series box.
  draft.cats.push({ id, builtin: false, like: '', name, icon: iconFor(name), creator: kindCreator(''), ...suggestionsFor({ id, like: '', name }) });
  showError('');
  render();
  const el = body().querySelector(`details[data-key="cat:${CSS.escape(id)}"]`);
  if (el) { el.open = true; el.scrollIntoView({ block: 'center' }); }
}

// Show which icon in the grid is the category's (after a tap, or typing in the Icon box).
function markIcon(n) {
  const icon = draft.cats[n].icon.trim();
  body().querySelectorAll(`[data-icon-for="${n}"]`).forEach(b => {
    const on = b.dataset.icon === icon;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
  });
}

function pickIcon(n, icon) {
  draft.cats[n].icon = icon;
  const box = body().querySelector(`[data-cat="${n}"][data-k="icon"]`);
  if (box) {
    box.value = icon;
    const sum = box.closest('details')?.querySelector('.sum-icon');
    if (sum) sum.textContent = icon;
  }
  markIcon(n);
}

function addGroup(n) {
  const input = body().querySelector(`[data-new-group="${n}"]`);
  const name = input.value.trim();
  const c = draft.cats[n];
  if (!name) { input.focus(); return showError('Type a name for the group of choices, e.g. Platform.'); }
  if (c.groups.some(g => same(g.name, name))) return showError(`${c.name} already has “${name}”.`);
  // Items keep their choice under this id, so renaming the group later changes nothing for them.
  let id;
  do id = `g${Math.random().toString(36).slice(2, 8)}`; while (c.groups.some(g => g.id === id));
  c.groups.push({ id, name, options: [] });
  showError('');
  render();
  const el = body().querySelector(`details[data-key="${CSS.escape(`cg:${c.id}:${id}`)}"]`);
  if (el) {
    el.open = true;
    el.scrollIntoView({ block: 'center' });
    el.querySelector('[data-gnew]')?.focus();
  }
}

function addGroupOption(at) {
  const [n, k] = at.split(':').map(Number);
  const input = body().querySelector(`[data-gnew="${at}"]`);
  const text = input.value.trim();
  const g = draft.cats[n].groups[k];
  if (!text) { input.focus(); return; }
  if (g.options.some(o => same(o.value, text) || same(o.label, text))) return showError(`“${text}” is already a choice.`);
  g.options.push({ value: text, label: text });
  showError('');
  render();
  body().querySelector(`[data-gnew="${at}"]`)?.focus();
}

function addOption(f) {
  const input = body().querySelector(`[data-new-opt="${f}"]`);
  const text = input.value.trim();
  const g = draft.labels[f];
  if (!text) { input.focus(); return; }
  if (g.options.some(o => same(o.value, text) || same(o.label, text))) return showError(`“${text}” is already a choice.`);
  g.options.push({ value: text, label: text });
  showError('');
  render();
  body().querySelector(`[data-new-opt="${f}"]`)?.focus();
}

function onClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.addCat !== undefined) return addCategory();
  if (b.dataset.addOpt) return addOption(b.dataset.addOpt);
  if (b.dataset.iconFor) return pickIcon(+b.dataset.iconFor, b.dataset.icon);
  if (b.dataset.addGroup) return addGroup(+b.dataset.addGroup);
  if (b.dataset.gadd) return addGroupOption(b.dataset.gadd);
  if (b.dataset.gdelOpt) {
    const [n, k, i] = b.dataset.gdelOpt.split(':').map(Number);
    draft.cats[n].groups[k].options.splice(i, 1);
    return render();
  }
  if (b.dataset.gdel) {
    const [n, k] = b.dataset.gdel.split(':').map(Number);
    draft.cats[n].groups.splice(k, 1);
    return render();
  }
  if (b.dataset.move) {
    const n = +b.dataset.move, m = n + +b.dataset.dir;
    if (m < 0 || m >= draft.cats.length) return;
    [draft.cats[n], draft.cats[m]] = [draft.cats[m], draft.cats[n]];
    render();
    body().querySelector(`details[data-key="cat:${CSS.escape(draft.cats[m].id)}"] [data-move="${m}"][data-dir="${b.dataset.dir}"]`)?.focus();
    return;
  }
  if (b.dataset.removeCat) { draft.cats.splice(+b.dataset.removeCat, 1); return render(); }
  if (b.dataset.delOpt) { draft.labels[b.dataset.delOpt].options.splice(+b.dataset.i, 1); return render(); }
}

function onKeydown(e) {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
  e.preventDefault(); // Enter in a box doesn't save the whole screen
  if (e.target.id === 'newCatName') addCategory();
  else if (e.target.dataset.newOpt) addOption(e.target.dataset.newOpt);
  else if (e.target.dataset.newGroup) addGroup(+e.target.dataset.newGroup);
  else if (e.target.dataset.gnew) addGroupOption(e.target.dataset.gnew);
}

// Check everything and turn the draft into what gets saved.
function collect() {
  const views = {};
  for (const k of Object.keys(VIEW_NAMES)) if (draft.views[k].trim()) views[k] = draft.views[k].trim();
  const categories = draft.cats.map(c => {
    const builtin = BUILTIN_CATEGORIES.find(b => b.id === c.id);
    const out = { id: c.id, name: c.name.trim() || builtin?.name || c.id, icon: c.icon.trim() || kindIcon(c.like), creator: c.creator.trim() || kindCreator(c.like) };
    if (!builtin) out.like = c.like;
    out.groups = c.groups.map(g => {
      const name = g.name.trim() || 'Choices';
      const options = g.options.map(o => ({ value: o.value, label: o.label.trim() || o.value }));
      for (let i = 0; i < options.length; i++) {
        if (options.some((o, j) => j !== i && same(o.label, options[i].label))) throw new Error(`“${options[i].label}” appears twice under ${name} (${out.name}).`);
      }
      return { id: g.id, name, options };
    });
    for (const g of out.groups) {
      if (out.groups.some(h => h !== g && same(h.name, g.name))) throw new Error(`${out.name} has two groups called “${g.name}”. Please give each its own name.`);
    }
    out.series = !!c.series;
    return out;
  });
  for (let i = 0; i < categories.length; i++) {
    const twin = categories.findIndex((c, j) => j !== i && same(c.name, categories[i].name));
    if (twin >= 0 || same(categories[i].name, 'All')) throw new Error(`Two categories are called “${categories[i].name}”. Please give each its own name.`);
  }
  const labels = {};
  for (const f of LABEL_FIELDS) {
    const g = draft.labels[f];
    const options = g.options.map(o => ({ value: o.value, label: o.label.trim() || o.value }));
    for (let i = 0; i < options.length; i++) {
      if (options.some((o, j) => j !== i && same(o.label, options[i].label))) throw new Error(`“${options[i].label}” appears twice under ${g.name.trim() || LABEL_GROUPS[f].name}.`);
    }
    labels[f] = { name: g.name.trim() || LABEL_GROUPS[f].name, options };
  }
  // The choices added to the suggestions since were shown here, so from now on they are yours to keep or remove.
  return { views, categories, labels, added: LATER_KEYS };
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  body().addEventListener('input', onInput);
  // A menu, and a tick box (older Safari doesn't report ticking one as "input"), report a change.
  body().addEventListener('change', e => { if (e.target.dataset.k === 'like' || e.target.dataset.series) onInput(e); });
  body().addEventListener('click', onClick);
  body().addEventListener('keydown', onKeydown);
  $('#customForm').addEventListener('submit', e => {
    e.preventDefault();
    let result;
    try { result = collect(); } catch (err) { return showError(err.message); }
    finish(result);
  });
  // A late "close" from the last time (the page was busy or in the background) must not end the editor
  // opened since then, or its Save would be lost.
  dlg().addEventListener('close', () => { if (!dlg().open) finish(null); });
}

function finish(value) {
  if (!done) return;
  const resolve = done;
  done = null;
  if (dlg().open) dlg().close();
  resolve(value);
}

/**
 * Open the editor. prefs: the current names (from resolvePrefs); items: your items (to count what's in use).
 * Resolves with { views, categories, labels } to save, or null when cancelled.
 */
export function openCustomize(prefs, items) {
  wire();
  counts = { cats: new Map(), labels: Object.fromEntries(LABEL_FIELDS.map(f => [f, new Map()])), groups: new Map(), choices: new Map() };
  const more = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  for (const i of items) {
    counts.cats.set(i.category, (counts.cats.get(i.category) || 0) + 1);
    // Each category's own choices in use (a group or choice in use can't be removed).
    for (const [g, v] of Object.entries(i.choices || {})) {
      if (!v) continue;
      more(counts.groups, `${i.category}\u0001${g}`);
      more(counts.choices, `${i.category}\u0001${g}\u0001${v}`);
    }
    for (const f of LABEL_FIELDS) if (i[f]) counts.labels[f].set(i[f], (counts.labels[f].get(i[f]) || 0) + 1);
  }
  draft = {
    views: { ...prefs.views },
    cats: prefs.cats.map(c => ({ ...c, groups: c.groups.map(g => ({ ...g, options: g.options.map(o => ({ ...o })) })) })),
    labels: Object.fromEntries(LABEL_FIELDS.map(f => [f, { name: prefs.labels[f].name, options: prefs.labels[f].options.map(o => ({ ...o })) }])),
  };
  body().innerHTML = '';
  render();
  return new Promise(resolve => {
    done = resolve;
    dlg().showModal();
    body().scrollTop = 0;
  });
}
