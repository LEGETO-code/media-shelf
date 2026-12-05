// Camera scanner: reads barcodes live, or takes a photo of the cover to read its text.
// Everything here runs on the device, so it also works without internet
// (the text reader is downloaded the first time it is used, then kept for offline use).

const $ = s => document.querySelector(s);
const scripts = {};
function loadScript(src) {
  if (!scripts[src]) {
    scripts[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => { delete scripts[src]; reject(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
  }
  return scripts[src];
}

// ---------- barcode decoding ----------
let decoderPromise;
function getDecoder() {
  if (!decoderPromise) decoderPromise = (async () => {
    if ('BarcodeDetector' in window) {
      try {
        const supported = await BarcodeDetector.getSupportedFormats();
        const formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter(f => supported.includes(f));
        if (formats.length) {
          const d = new BarcodeDetector({ formats });
          return async canvas => (await d.detect(canvas))[0]?.rawValue || null;
        }
      } catch { /* fall back to ZXing */ }
    }
    await loadScript('zxing.min.js');
    const Z = window.ZXing;
    const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const reader = new Z.MultiFormatReader();
    reader.setHints(hints);
    return async canvas => {
      try {
        const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
        return reader.decode(bmp).getText();
      } catch { return null; }
    };
  })();
  return decoderPromise;
}

// UPC-A is sent by some readers with a leading 0 (as EAN-13); keep one consistent form.
export const normalizeBarcode = code => {
  const c = String(code || '').replace(/\D/g, '');
  return c.length === 13 && c.startsWith('0') ? c.slice(1) : c;
};

export async function decodeBarcode(canvas) {
  const decode = await getDecoder();
  const code = await decode(canvas);
  return code ? normalizeBarcode(code) : null;
}

// ---------- text reading (OCR) ----------
const OCR_FILES = ['tesseract.min.js', 'worker.min.js', 'tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'eng.traineddata.gz'];
let ocrWorker;

// Prepare the photo: greyscale at a good size, with the contrast stretched.
function prepareGray(canvas, maxSide = 1800) {
  const s = maxSide / Math.max(canvas.width, canvas.height);
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s); c.height = Math.round(canvas.height * s);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data, n = d.length / 4;
  const g = new Uint8ClampedArray(n), hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) { const v = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000; g[i] = v; hist[g[i]]++; }
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.01) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.01) { hi = v; break; } }
  const r = Math.max(1, hi - lo);
  const make = invert => {
    for (let i = 0; i < n; i++) { let v = (g[i] - lo) * 255 / r; if (invert) v = 255 - v; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
    const out = document.createElement('canvas'); out.width = c.width; out.height = c.height;
    out.getContext('2d').putImageData(img, 0, 0);
    return out;
  };
  return [make(false), make(true)]; // dark-on-light and light-on-dark versions
}

export async function readText(canvas, onProgress) {
  await loadScript('tesseract.min.js');
  if (!ocrWorker) {
    const base = new URL('./', location.href).href;
    ocrWorker = window.Tesseract.createWorker('eng', 1, {
      workerPath: base + 'worker.min.js',
      corePath: base,
      langPath: base,
      workerBlobURL: false,
      logger: m => onProgress?.(m),
    }).then(async w => {
      // "Sparse text" mode: finds scattered words, like titles on a cover.
      await w.setParameters({ tessedit_pageseg_mode: '11' });
      return w;
    }).catch(err => { ocrWorker = null; throw err; });
  }
  const worker = await ocrWorker;
  let text = '';
  for (const variant of prepareGray(canvas)) text += (await worker.recognize(variant)).data.text + '\n';
  // Keep the text reader on the device so it works offline next time.
  if ('caches' in window && !localStorage.getItem('ocrCached')) {
    caches.open('media-shelf-ocr').then(c => c.addAll(OCR_FILES)).then(() => localStorage.setItem('ocrCached', '1')).catch(() => {});
  }
  return text;
}

// ---------- camera dialog ----------
function frameToCanvas(video, maxSide = 1280) {
  const s = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(video.videoWidth * s); c.height = Math.round(video.videoHeight * s);
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  return c;
}

export async function fileToCanvas(file, maxSide = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('That image could not be opened.')); i.src = url; });
    const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

/**
 * Opens the camera. Resolves with:
 *   { type: 'barcode', code }   when a barcode was read
 *   { type: 'image', canvas }   when the user took a photo (and no barcode was in it)
 *   null                        when cancelled
 * options.photo: show the "take photo of cover" button (default true)
 */
export function openScanner({ photo = true, title = 'Scan' } = {}) {
  const dlg = $('#scanDialog'), video = $('#scanVideo'), hint = $('#scanHint');
  const shutter = $('#scanShutter'), cancel = $('#scanCancel'), file = $('#scanFile');
  $('#scanTitle').textContent = title;
  shutter.hidden = !photo;
  hint.textContent = photo ? 'Point at the barcode, or fill the screen with the front cover and tap "Take photo of cover".' : 'Point the camera at the barcode.';

  return new Promise(resolve => {
    let stream = null, timer = null, finished = false, busy = false;
    const finish = result => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      stream?.getTracks().forEach(t => t.stop());
      video.srcObject = null;
      shutter.onclick = cancel.onclick = file.onchange = dlg.oncancel = null;
      if (dlg.open) dlg.close();
      resolve(result);
    };

    cancel.onclick = () => finish(null);
    dlg.oncancel = e => { e.preventDefault(); finish(null); };
    shutter.onclick = async () => {
      if (!video.videoWidth) return;
      const canvas = frameToCanvas(video, 1600);
      const code = await decodeBarcode(canvas).catch(() => null);
      finish(code ? { type: 'barcode', code } : { type: 'image', canvas });
    };
    file.onchange = async () => {
      const f = file.files?.[0]; file.value = '';
      if (!f) return;
      try {
        const canvas = await fileToCanvas(f);
        const code = await decodeBarcode(canvas).catch(() => null);
        if (code) return finish({ type: 'barcode', code });
        if (photo) return finish({ type: 'image', canvas });
        hint.textContent = 'No barcode found in that photo. Try again, closer and sharper.';
      } catch (err) { hint.textContent = err.message; }
    };

    dlg.showModal();
    getDecoder().catch(() => {});
    if (!navigator.mediaDevices?.getUserMedia) {
      hint.textContent = 'Live camera is not available here. Use the button below to take a photo instead.';
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then(async s => {
        if (finished) { s.getTracks().forEach(t => t.stop()); return; }
        stream = s;
        video.srcObject = s;
        await video.play().catch(() => {});
        timer = setInterval(async () => {
          if (busy || finished || !video.videoWidth) return;
          busy = true;
          try {
            const code = await decodeBarcode(frameToCanvas(video, 1000));
            if (code) { navigator.vibrate?.(80); finish({ type: 'barcode', code }); }
          } catch { /* keep trying */ } finally { busy = false; }
        }, 350);
      })
      .catch(() => {
        hint.textContent = 'Camera permission was refused or no camera was found. Use the button below to take a photo instead.';
      });
  });
}
