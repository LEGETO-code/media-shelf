// Pictures (photos of your copies, and covers) are kept on the device as image files ("Blobs") in the
// database. They used to be kept as long pieces of text ("data:…"), and then every picture sat in
// memory all the time: a few thousand pictures could use more memory than a phone has. A file is only
// read when its picture is on screen. Sync and backups still carry pictures as text, as before.

export const isBlob = v => typeof Blob !== 'undefined' && v instanceof Blob;
export const isDataURL = v => typeof v === 'string' && v.startsWith('data:');

export function dataURLToBlob(s) {
  const comma = s.indexOf(',');
  const head = s.slice(5, comma);
  const type = head.split(';')[0] || 'application/octet-stream';
  if (!/;base64$/i.test(head)) return new Blob([decodeURIComponent(s.slice(comma + 1))], { type });
  const bin = atob(s.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

export const blobToDataURL = b => new Promise((ok, bad) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => bad(r.error || new Error('A picture could not be read'));
  r.readAsDataURL(b);
});

// A picture as text (for sync and backups). Web links and text stay as they are.
export const picText = v => (isBlob(v) ? blobToDataURL(v) : Promise.resolve(v ?? null));

/** A copy of an item with its pictures as text (sync and backups). */
export async function itemAsText(item) {
  const { photo, ...rest } = item;
  const list = item.photos?.length ? item.photos : photo ? [photo] : [];
  return { ...rest, photos: await Promise.all(list.map(picText)), cover: await picText(item.cover) };
}

/**
 * A short description of a picture, used to notice when it changes. A picture as text and the same
 * picture as a file get the same description (its size in bytes and its kind), so moving pictures
 * into files doesn't make anything look changed.
 */
export function picSig(v) {
  if (!v) return '';
  if (isBlob(v)) return `b${v.size}:${v.type}`;
  if (isDataURL(v)) {
    const comma = v.indexOf(','), head = v.slice(5, comma);
    if (/;base64$/i.test(head)) {
      const len = v.length - comma - 1;
      const pad = v.endsWith('==') ? 2 : v.endsWith('=') ? 1 : 0;
      return `b${Math.floor(len * 3 / 4) - pad}:${head.split(';')[0]}`;
    }
  }
  return `${v.length}:${v.slice(-24)}`;
}

// Showing a picture that is a file needs a short link to it ("blob:…"). Each item's card keeps one
// link per picture, made again only when its file changes (on an iPhone a link to a file that was
// replaced shows nothing, so a new copy of the same picture gets a new link); other uses get one per file.
const keyed = new Map(); // key -> { blob, url }
const loose = new WeakMap(); // Blob -> url
export function picURL(v, key) {
  if (!v) return '';
  if (!isBlob(v)) return v;
  if (key) {
    const hit = keyed.get(key);
    if (hit && hit.blob === v) return hit.url;
    // The old link may still be on a card that is about to be replaced: let it go a little later.
    if (hit) setTimeout(() => URL.revokeObjectURL(hit.url), 10000);
    const url = URL.createObjectURL(v);
    keyed.set(key, { blob: v, url });
    return url;
  }
  let url = loose.get(v);
  if (!url) loose.set(v, url = URL.createObjectURL(v));
  return url;
}
