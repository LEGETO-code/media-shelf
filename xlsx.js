// Makes a real Excel file (.xlsx) on the device, without any extra library, so it works offline too.
// Each sheet gets a filter button on every column heading, headings (and the first column) that stay
// in place while you scroll, and sensible column widths. Excel, Numbers and Google Sheets open it.
//
// An .xlsx file is a zip of a few XML files. The sheets are written a thousand rows at a time and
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

// Column letters: A … Z, AA, AB, …
const colName = n => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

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

// ---------- the spreadsheet ----------
// Cell looks: 0 plain, 1 heading, 2 date, 3 amount (two decimals, with the currency sign if there is one),
// 4 heading of a "Sort:" column (another colour), 5 number in a "Sort:" column (grey).
const STYLE = { date: 2, money: 3 };
const styles = currency => `${XML_HEAD}<styleSheet xmlns="${NS}">${currency ? `<numFmts count="1"><numFmt numFmtId="164" formatCode="${xml(`"${currency}"#,##0.00`)}"/></numFmts>` : ''}
<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><sz val="11"/><color rgb="FF808080"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F2"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF8EA9C8"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="${currency ? 164 : 2}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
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

/**
 * Make an .xlsx file. Returns a Blob.
 * columns: [{ name, style?: 'date' | 'money', currency?: '£' (for money), text?: true (always as text, e.g. barcodes),
 *   max?: widest it gets, look?: 'sort' (a heading in another colour, grey numbers) }]
 * sheets: [{ name, rows: [[value per column]] }], or [{ name, count, row: r => [value per column] }] to give
 * the rows one at a time. A value is a number, a piece of text, or empty (null / '').
 */
export async function makeXlsx(columns, sheets) {
  lastPause = performance.now();
  const names = sheetNames(sheets.map(s => s.name));
  const last = colName(columns.length - 1);
  const letters = columns.map((c, n) => colName(n));
  const countOf = s => (s.row ? s.count : s.rows.length);
  const rowOf = s => (s.row ? s.row : r => s.rows[r]);
  const currency = columns.find(c => c.style === 'money' && c.currency)?.currency || '';

  // Texts are stored once and referred to by number (the usual way, and smaller).
  const strings = new Map();
  let stringUses = 0;
  const sid = s => { stringUses++; let k = strings.get(s); if (k === undefined) strings.set(s, (k = strings.size)); return k; };

  // Column widths, from the longest value (within limits).
  const widths = columns.map(c => Math.max(c.name.length + 3, 6));
  for (const sheet of sheets.slice(0, 1)) {
    const rowAt = rowOf(sheet);
    for (let r = 0, n = countOf(sheet); r < n; r++) {
      const row = rowAt(r);
      for (let k = 0; k < columns.length; k++) {
        const v = row[k];
        if (v == null || v === '') continue;
        const len = columns[k].style === 'date' ? 11 : typeof v === 'number' ? String(v).length + 2 : String(v).length + 1;
        if (len > widths[k]) widths[k] = len;
      }
      if (r % 3000 === 2999) await pause();
    }
  }
  const cols = widths.map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${Math.min(w, columns[k].max || 50)}" customWidth="1"/>`).join('');

  async function* sheetXml(sheet, first) {
    const count = countOf(sheet), rowAt = rowOf(sheet);
    const lastRow = count + 1;
    yield `${XML_HEAD}<worksheet xmlns="${NS}" xmlns:r="${REL}"><dimension ref="A1:${last}${lastRow}"/>` +
      `<sheetViews><sheetView workbookViewId="0"${first ? ' tabSelected="1"' : ''}>` +
      '<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/>' +
      '<selection pane="topRight"/><selection pane="bottomLeft"/><selection pane="bottomRight" activeCell="B2" sqref="B2"/>' +
      `</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>` +
      `<row r="1">${columns.map((c, k) => `<c r="${letters[k]}1" s="${c.look === 'sort' ? 4 : 1}" t="s"><v>${sid(c.name)}</v></c>`).join('')}</row>`;
    let out = '';
    for (let r = 0; r < count; r++) {
      const row = rowAt(r), n = r + 2;
      out += `<row r="${n}">`;
      for (let k = 0; k < columns.length; k++) {
        let v = row[k];
        if (v == null || v === '') continue;
        const c = columns[k], s = c.look === 'sort' ? 5 : STYLE[c.style] || 0;
        if (typeof v === 'number' && Number.isFinite(v) && !c.text) {
          out += `<c r="${letters[k]}${n}"${s ? ` s="${s}"` : ''}><v>${v}</v></c>`;
        } else {
          v = cellText(v);
          if (v) out += `<c r="${letters[k]}${n}" t="s"><v>${sid(v)}</v></c>`;
        }
      }
      out += '</row>';
      if (r % 1000 === 999) { yield out; out = ''; }
    }
    // Text columns that hold numbers (barcodes): no "number stored as text" warnings.
    const asText = columns.map((c, k) => (c.text ? `${letters[k]}2:${letters[k]}${Math.max(2, lastRow)}` : '')).filter(Boolean).join(' ');
    yield `${out}</sheetData><autoFilter ref="A1:${last}${lastRow}"/>` +
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>' +
      `${asText ? `<ignoredErrors><ignoredError sqref="${asText}" numberStoredAsText="1"/></ignoredErrors>` : ''}</worksheet>`;
  }

  const sheetEntries = [];
  for (let k = 0; k < sheets.length; k++) sheetEntries.push(await zipEntry(`xl/worksheets/sheet${k + 1}.xml`, sheetXml(sheets[k], k === 0)));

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
  const workbook = `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
    names.map((n, k) => `<sheet name="${xml(n)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('') + '</sheets><definedNames>' +
    names.map((n, k) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${k}" hidden="1">${xml(quoted(n))}!$A$1:$${last}$${countOf(sheets[k]) + 1}</definedName>`).join('') +
    '</definedNames></workbook>';
  const workbookRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    names.map((n, k) => `<Relationship Id="rId${k + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${names.length + 1}" Type="${REL}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId${names.length + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
  const contentTypes = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    names.map((n, k) => `<Override PartName="/xl/worksheets/sheet${k + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';
  const rootRels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  return zip([
    await zipEntry('[Content_Types].xml', [contentTypes]),
    await zipEntry('_rels/.rels', [rootRels]),
    await zipEntry('xl/workbook.xml', [workbook]),
    await zipEntry('xl/_rels/workbook.xml.rels', [workbookRels]),
    await zipEntry('xl/styles.xml', [styles(currency)]),
    await zipEntry('xl/sharedStrings.xml', sharedXml()),
    ...sheetEntries,
  ]);
}
