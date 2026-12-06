// Settings → Names & categories: rename the tabs and categories, add your own categories,
// and change the Film & TV choices (Type, Style, Audience). Nothing is saved until you tap Save.
import { BUILTIN_CATEGORIES, VIEW_NAMES, LABEL_GROUPS, LABEL_FIELDS, KINDS, RESERVED, kindCreator, kindIcon } from './prefs.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const plural = n => `${n} item${n === 1 ? '' : 's'}`;

let draft = null;   // the changes being made
let counts = null;  // how many items use each category / choice
let done = null;    // resolves the open dialog

const dlg = () => $('#customDialog');
const body = () => $('#customBody');

function kindName(like) {
  if (!like) return 'Something else (genres)';
  const name = draft.cats.find(c => c.id === like)?.name || BUILTIN_CATEGORIES.find(c => c.id === like).name;
  return like === 'Movies' ? `${name} (type, style, audience, box sets)` : `${name} (genres)`;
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
        ${draft.cats.map((c, n) => catHTML(c, n, open.has(`cat:${c.id}`))).join('')}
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

function catHTML(c, n, open) {
  const used = counts.cats.get(c.id) || 0;
  const builtin = BUILTIN_CATEGORIES.find(b => b.id === c.id);
  return `
    <details class="more edit" data-key="cat:${esc(c.id)}"${open ? ' open' : ''}>
      <summary><span class="sum"><span class="sum-icon">${esc(c.icon)}</span><span class="sum-name">${esc(c.name)}</span></span><span class="muted">${used || ''}</span></summary>
      <div class="icon-name">
        <label class="field"><span>Icon</span><input data-cat="${n}" data-k="icon" value="${esc(c.icon)}" maxlength="8" autocomplete="off"></label>
        <label class="field"><span>Name</span><input data-cat="${n}" data-k="name" value="${esc(c.name)}" placeholder="${esc(builtin?.name || c.id)}" maxlength="30" autocomplete="off"></label>
      </div>
      <label class="field"><span>Name for who made it</span><input data-cat="${n}" data-k="creator" value="${esc(c.creator)}" placeholder="${esc(kindCreator(c.like))}" maxlength="30" autocomplete="off"></label>
      ${builtin ? '' : `
      <label class="field"><span>Works like</span>
        <select data-cat="${n}" data-k="like">${KINDS.map(k => `<option value="${k}"${k === c.like ? ' selected' : ''}>${esc(kindName(k))}</option>`).join('')}</select>
      </label>
      <p class="muted small">This decides the details you fill in, and where “Find details” looks.</p>`}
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
  draft.cats.push({ id, builtin: false, like: '', name, icon: kindIcon(''), creator: kindCreator('') });
  showError('');
  render();
  const el = body().querySelector(`details[data-key="cat:${CSS.escape(id)}"]`);
  if (el) { el.open = true; el.scrollIntoView({ block: 'center' }); }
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
}

// Check everything and turn the draft into what gets saved.
function collect() {
  const views = {};
  for (const k of Object.keys(VIEW_NAMES)) if (draft.views[k].trim()) views[k] = draft.views[k].trim();
  const categories = draft.cats.map(c => {
    const builtin = BUILTIN_CATEGORIES.find(b => b.id === c.id);
    const out = { id: c.id, name: c.name.trim() || builtin?.name || c.id, icon: c.icon.trim() || kindIcon(c.like), creator: c.creator.trim() || kindCreator(c.like) };
    if (!builtin) out.like = c.like;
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
  return { views, categories, labels };
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  body().addEventListener('input', onInput);
  body().addEventListener('change', e => { if (e.target.dataset.k === 'like') onInput(e); });
  body().addEventListener('click', onClick);
  body().addEventListener('keydown', onKeydown);
  $('#customForm').addEventListener('submit', e => {
    e.preventDefault();
    let result;
    try { result = collect(); } catch (err) { return showError(err.message); }
    finish(result);
  });
  dlg().addEventListener('close', () => finish(null));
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
  counts = { cats: new Map(), labels: Object.fromEntries(LABEL_FIELDS.map(f => [f, new Map()])) };
  for (const i of items) {
    counts.cats.set(i.category, (counts.cats.get(i.category) || 0) + 1);
    for (const f of LABEL_FIELDS) if (i[f]) counts.labels[f].set(i[f], (counts.labels[f].get(i[f]) || 0) + 1);
  }
  draft = {
    views: { ...prefs.views },
    cats: prefs.cats.map(c => ({ ...c })),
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
