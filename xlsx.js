// Makes a real Excel file (.xlsx) on the device, without any extra library, so it works offline too.
// Two kinds of tab: a table (a filter button on every column heading, the heading row and first column
// staying in place while you scroll, sensible widths), and a page with cells placed freely: drop-down
// menus, and formulas such as FILTER and SORT that fill the rows below them and update as you choose.
// Excel, Numbers and Google Sheets open it.
//
// An .xlsx file is a zip of a few XML files. The tabs are written a thousand rows at a time and
// packed as they go, with a moment for the page in between, so even tens of thousands of items
// never freeze the app.

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const enc = new TextEncoder();
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// Characters XML can't hold are left out; a cell holds at most 32,767 characters.
const BAD_XML = /[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]/g;
const xml = s => String(s).replace(BAD_XML, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cellText = s => String(s).replace(BAD_XML, '').slice(0, 32767);

/** Column letters: 0 → A … 25 → Z, 26 → AA, … */
export const colName = n => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

let lastPause = 0;
const pause = async () => {
  if (performance.now() - lastPause < 20) return;
  await (globalThis.scheduler?.yield ? scheduler.yield() : new Promise(r => setTimeout(r)));
  lastPause = performance.now();
};

// ---------- zip ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes, crc = 0) {
  let c = ~crc;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

/** One file inside the zip, from pieces of text (an array, or given out a part at a time). Packed when the browser can. */
async function zipEntry(name, pieces) {
  let crc = 0, size = 0, data, method;
  const packing = typeof CompressionStream === 'function';
  let writer, packed;
  const parts = [];
  if (packing) {
    const cs = new CompressionStream('deflate-raw');
    writer = cs.writable.getWriter();
    packed = new Response(cs.readable).blob();
  }
  for await (const piece of pieces) {
    const bytes = enc.encode(piece);
    crc = crc32(bytes, crc);
    size += bytes.length;
    if (packing) await writer.write(bytes); else parts.push(bytes);
    await pause();
  }
  if (packing) { await writer.close(); data = await packed; method = 8; } else { data = new Blob(parts); method = 0; }
  return { name: enc.encode(name), crc, size, csize: data.size, method, data };
}

function zip(entries) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const out = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0, true); h.setUint16(8, e.method, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, e.crc, true);
    h.setUint32(18, e.csize, true); h.setUint32(22, e.size, true); h.setUint16(26, e.name.length, true); h.setUint16(28, 0, true);
    out.push(h.buffer, e.name, e.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0, true);
    c.setUint16(10, e.method, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, e.crc, true);
    c.setUint32(20, e.csize, true); c.setUint32(24, e.size, true); c.setUint16(28, e.name.length, true);
    c.setUint32(42, offset, true); // (extra, comment, disk, attributes: 0)
    central.push(c.buffer, e.name);
    offset += 30 + e.name.length + e.csize;
  }
  const centralSize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  return new Blob([...out, ...central, end.buffer], { type: XLSX_TYPE });
}

// ---------- looks ----------
// How a cell looks (its number is its place in cellXfs below).
const LOOK = {
  plain: 0, heading: 1, date: 2, money: 3, // money: two decimals, with the currency sign if there is one
  sortHeading: 4, sort: 5,                 // a "Sort:" column: heading in another colour, grey numbers
  title: 6, label: 7, choice: 8, input: 9, hint: 10, bold: 11, // a page: its title, the menus and their names
};
const styles = currency => `${XML_HEAD}<styleSheet xmlns="${NS}">${currency ? `<numFmts count="1"><numFmt numFmtId="164" formatCode="${xml(`"${currency}"#,##0.00`)}"/></numFmts>` : ''}
<fonts count="6"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><sz val="11"/><color rgb="FF808080"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="16"/><color rgb="FF1F3864"/><name val="Calibri"/><family val="2"/></font><font><sz val="9"/><color rgb="FF595959"/><name val="Calibri"/><family val="2"/></font><font><i/><sz val="10"/><color rgb="FF7F7F7F"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F2"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFBDD7EE"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF8EA9C8"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FF5B9BD5"/></left><right style="thin"><color rgb="FF5B9BD5"/></right><top style="thin"><color rgb="FF5B9BD5"/></top><bottom style="thin"><color rgb="FF5B9BD5"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="12"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="${currency ? 164 : 2}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// Sheet (tab) names: at most 31 characters, none of : \ / ? * [ ], and no two alike.
function sheetNames(names) {
  const used = new Set();
  return names.map((n, k) => {
    let base = String(n || '').replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').slice(0, 31) || `Sheet ${k + 1}`;
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 31 - ` (${i})`.length)} (${i})`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Days since 1899-12-30, the way spreadsheets count dates; null if it isn't a date. */
export function sheetDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Number.isNaN(t) ? null : Math.round((t - Date.UTC(1899, 11, 30)) / 864e5);
}

/** Column widths that fit the headings and values (within limits). row(r) gives row r's values. */
export async function fitWidths(columns, count, row) {
  const widths = columns.map(c => Math.max(c.name.length + 3, 6));
  for (let r = 0; r < count; r++) {
    const values = row(r);
    for (let k = 0; k < columns.length; k++) {
      const v = values[k];
      if (v == null || v === '') continue;
      const len = columns[k].style === 'date' ? 11 : typeof v === 'number' ? String(v).length + 2 : String(v).length + 1;
      if (len > widths[k]) widths[k] = len;
    }
    if (r % 3000 === 2999) await pause();
  }
  return widths.map((w, k) => Math.min(w, columns[k].max || 50));
}

/**
 * Make an .xlsx file. Returns a Blob. sheets is a list of tabs, each one of:
 *
 * A table: { name, columns, count, row: r => [value per column] } (or rows: [[value per column]]).
 *   columns: [{ name, style?: 'date' | 'money', text?: true (always as text, e.g. barcodes),
 *   max?: widest it gets, look?: 'sort' (heading in another colour, grey numbers), hidden?: true }];
 *   widths?: [width per column] (else worked out from the values).
 *   The headings get a filter button each; the heading row and the first column stay in place.
 *
 * A page: { name, page: true, cols: [{ width, style?, hidden? }], count, row: r => [cell per column],
 *   freeze?: { rows, cols }, lists?: [{ ref: 'A3', source: 'Lists!$A$1:$A$4' }] (drop-down menus),
 *   heights?: { [row number]: height }, hidden?: true }.
 *   A cell is a value, or { v, look?, f?: a formula, spill?: 'A6:K90' (a formula like FILTER that fills
 *   that range; v is then its first value), calc?: true (a value a formula worked out) }.
 *
 * A value is a number, a piece of text, or empty (null / ''). currency: the sign for 'money' cells.
 */
export async function makeXlsx(sheets, { currency = '' } = {}) {
  lastPause = performance.now();
  const names = sheetNames(sheets.map(s => s.name));
  let formulas = false, spills = false;

  // Texts are stored once and referred to by number (the usual way, and smaller).
  const strings = new Map();
  let stringUses = 0;
  const sid = s => { stringUses++; let k = strings.get(s); if (k === undefined) strings.set(s, (k = strings.size)); return k; };

  // A table is written as a page: its headings in row 1, its values below.
  async function asPage(t) {
    const count = t.row ? t.count : t.rows.length;
    const at = t.row || (r => t.rows[r]);
    const widths = t.widths || await fitWidths(t.columns, count, at);
    const heads = t.columns.map(c => ({ v: c.name, look: c.look === 'sort' ? 'sortHeading' : 'heading' }));
    const last = colName(t.columns.length - 1);
    return {
      ...t, page: true, count: count + 1,
      cols: t.columns.map((c, k) => ({ width: widths[k], hidden: c.hidden })),
      looks: t.columns.map(c => (c.look === 'sort' ? 'sort' : c.style || 'plain')),
      text: t.columns.map(c => !!c.text),
      row: r => (r === 0 ? heads : at(r - 1)),
      freeze: { rows: 1, cols: 1 },
      filter: `A1:${last}${count + 1}`,
      asText: t.columns.map((c, k) => (c.text ? `${colName(k)}2:${colName(k)}${Math.max(2, count + 1)}` : '')).filter(Boolean).join(' '),
    };
  }

  function cellXml(ref, cell, look, text) {
    let v = cell, f = null, spill = null, calc = false, own = false;
    if (cell && typeof cell === 'object') { ({ v, f, spill, calc } = cell); look = cell.look || look; own = true; }
    const s = LOOK[look] || 0, sa = s ? ` s="${s}"` : '';
    const empty = v == null || v === '';
    if (f) {
      formulas = true;
      if (spill) spills = true;
      const fx = spill ? `<f t="array" ref="${spill}">${xml(f)}</f>` : `<f>${xml(f)}</f>`;
      const cm = spill ? ' cm="1"' : '';
      if (typeof v === 'number') return `<c r="${ref}"${sa}${cm}>${fx}<v>${v}</v></c>`;
      return `<c r="${ref}"${sa} t="str"${cm}>${fx}<v>${empty ? '' : xml(cellText(v))}</v></c>`;
    }
    if (empty) return own && s ? `<c r="${ref}"${sa}/>` : '';
    if (typeof v === 'number' && Number.isFinite(v) && !text) return `<c r="${ref}"${sa}><v>${v}</v></c>`;
    v = cellText(v);
    if (!v) return own && s ? `<c r="${ref}"${sa}/>` : '';
    return calc ? `<c r="${ref}"${sa} t="str"><v>${xml(v)}</v></c>` : `<c r="${ref}"${sa} t="s"><v>${sid(v)}</v></c>`;
  }

  async function* sheetXml(p, first) {
    const n = p.cols.length, letters = p.cols.map((c, k) => colName(k));
    const fr = p.freeze;
    const pane = fr ? `<pane xSplit="${fr.cols}" ySplit="${fr.rows}" topLeftCell="${colName(fr.cols)}${fr.rows + 1}" activePane="bottomRight" state="frozen"/>` +
      `<selection pane="topRight"/><selection pane="bottomLeft"/><selection pane="bottomRight" activeCell="${colName(fr.cols)}${fr.rows + 1}" sqref="${colName(fr.cols)}${fr.rows + 1}"/>` : '';
    const cols = p.cols.map((c, k) => `<col min="${k + 1}" max="${k + 1}" width="${c.width}" customWidth="1"${c.style ? ` style="${LOOK[c.style] || 0}"` : ''}${c.hidden ? ' hidden="1"' : ''}/>`).join('');
    yield `${XML_HEAD}<worksheet xmlns="${NS}" xmlns:r="${REL}"><dimension ref="A1:${letters[n - 1]}${Math.max(1, p.count)}"/>` +
      `<sheetViews><sheetView workbookViewId="0"${first ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>`;
    let out = '';
    for (let r = 0; r < p.count; r++) {
      const row = p.row(r), num = r + 1, ht = p.heights?.[num];
      out += `<row r="${num}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>`;
      for (let k = 0; k < n; k++) {
        const cell = row[k];
        if (cell == null || cell === '') continue;
        out += cellXml(`${letters[k]}${num}`, cell, p.looks?.[k] || 'plain', p.text?.[k]);
      }
      out += '</row>';
      if (r % 1000 === 999) { yield out; out = ''; }
    }
    const lists = p.lists?.length ? `<dataValidations count="${p.lists.length}">${p.lists.map(l =>
      `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${l.ref}"><formula1>${xml(l.source)}</formula1></dataValidation>`).join('')}</dataValidations>` : '';
    yield `${out}</sheetData>${p.filter ? `<autoFilter ref="${p.filter}"/>` : ''}${lists}` +
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>' +
      // Text columns that hold numbers (barcodes): no "number stored as text" warnings.
      `${p.asText ? `<ignoredErrors><ignoredError sqref="${p.asText}" numberStoredAsText="1"/></ignoredErrors>` : ''}</worksheet>`;
  }

  const pages = [];
  for (const s of sheets) pages.push(s.page ? s : await asPage(s));
  const sheetEntries = [];
  for (let k = 0; k < pages.length; k++) sheetEntries.push(await zipEntry(`xl/worksheets/sheet${k + 1}.xml`, sheetXml(pages[k], k === 0)));

  async function* sharedXml() {
    yield `${XML_HEAD}<sst xmlns="${NS}" count="${stringUses}" uniqueCount="${strings.size}">`;
    let out = '', k = 0;
    for (const s of strings.keys()) {
      out += /^\s|\s$/.test(s) ? `<si><t xml:space="preserve">${xml(s)}</t></si>` : `<si><t>${xml(s)}</t></si>`;
      if (++k % 2000 === 0) { yield out; out = ''; }
    }
    yield `${out}</sst>`;
  }

  const quoted = n => `'${n.replace(/'/g, "''")}'`;
  const filters = pages.map((p, k) => (p.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${k}" hidden="1">${xml(quoted(names[k]))}!${p.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>` : '')).join('');
  const workbook = `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
    names.map((n, k) => `<sheet name="${xml(n)}" sheetId="${k + 1}"${pages[k].hidden ? ' state="hidden"' : ''} r:id="rId${k + 1}"/>`).join('') + '</sheets>' +
    (filters ? `<definedNames>${filters}</definedNames>` : '') +
    // Formulas are worked out again when the file is opened.
    (formulas ? '<calcPr calcId="191029" fullCalcOnLoad="1"/>' : '') + '</workbook>';
  const n = names.length;
  const workbookRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    names.map((x, k) => `<Relationship Id="rId${k + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${n + 1}" Type="${REL}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId${n + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>` +
    (spills ? `<Relationship Id="rId${n + 3}" Type="${REL}/sheetMetadata" Target="metadata.xml"/>` : '') + '</Relationships>';
  const contentTypes = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    names.map((x, k) => `<Override PartName="/xl/worksheets/sheet${k + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
    (spills ? '<Override PartName="/xl/metadata.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"/>' : '') + '</Types>';
  const rootRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  // Marks the formulas that fill a range (FILTER, SORT…) as such, so Excel doesn't treat them as old-style ones.
  const metadata = `${XML_HEAD}<metadata xmlns="${NS}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">` +
    '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>' +
    '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>' +
    '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>';

  return zip([
    await zipEntry('[Content_Types].xml', [contentTypes]),
    await zipEntry('_rels/.rels', [rootRels]),
    await zipEntry('xl/workbook.xml', [workbook]),
    await zipEntry('xl/_rels/workbook.xml.rels', [workbookRels]),
    await zipEntry('xl/styles.xml', [styles(currency)]),
    await zipEntry('xl/sharedStrings.xml', sharedXml()),
    ...(spills ? [await zipEntry('xl/metadata.xml', [metadata])] : []),
    ...sheetEntries,
  ]);
}
