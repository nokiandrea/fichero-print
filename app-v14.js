'use strict';

const $ = id => document.getElementById(id);
const els = Object.fromEntries([
  'printerStatus','connectBtn','connectBtn2','disconnectBtn','testBtn','fileInput','cameraInput','pasteBtn','fileInfo',
  'docTitle','quickText','fontSize','useTextBtn','sampleBtn','installBtn','pageSummary','pageBadge','previewCanvas',
  'previewEmpty','prevPageBtn','nextPageBtn','currentPageLabel','selectAllBtn','selectNoneBtn','selectCurrentBtn','thumbs',
  'pageRange','selectedSummary','copies','copiesMinus','copiesPlus','paperSize','orientation','fitMode','marginMm','marginOut',
  'scalePct','scaleOut','threshold','thresholdOut','dither','invert','pageNumbers','rollFeed','trimBlank','connectionDetail',
  'log','copyLogBtn','printbarTitle','printbarSub','printBtn','progressOverlay','progressText','progressBar','cancelPrintBtn','toast','renderHost'
].map(id => [id, $(id)]));

const PRINT_WIDTH = 1648;
const BYTES_PER_ROW = PRINT_WIDTH / 8;
const BAND_ROWS = 240;
const state = {
  doc: null,
  currentPage: 0,
  selected: new Set(),
  device: null,
  writeCharacteristic: null,
  notifyCharacteristic: null,
  notificationWaiters: [],
  flowCredits: 0,
  flowWaiters: [],
  flowSeen: false,
  flowFallback: false,
  flowMtu: 185,
  printing: false,
  cancelRequested: false,
  deferredInstallPrompt: null,
  previewToken: 0
};

const CDN = {
  mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js',
  jszip: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
  html2canvas: 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
  xlsx: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'
};
const loadedScripts = new Map();

function loadScript(src) {
  if (!loadedScripts.has(src)) {
    loadedScripts.set(src, new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Impossibile caricare un componente necessario. Controlla la connessione internet.`));
      document.head.append(script);
    }));
  }
  return loadedScripts.get(src);
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => els.toast.classList.remove('show'), 3200);
}

function log(message = '') {
  const time = new Date().toLocaleTimeString('it-IT');
  els.log.textContent += `[${time}] ${message}\n`;
  els.log.scrollTop = els.log.scrollHeight;
}

function setView(name) {
  document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === `view-${name}`));
  document.querySelectorAll('.bottomnav button').forEach(btn => btn.classList.toggle('active', btn.dataset.view === name));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.querySelectorAll('.bottomnav button').forEach(btn => {
  btn.addEventListener('click', () => setView(btn.dataset.view));
});

function settings() {
  return {
    copies: Math.max(1, Math.min(99, Number(els.copies.value) || 1)),
    paperSize: els.paperSize.value,
    orientation: els.orientation.value,
    fitMode: els.fitMode.value,
    marginMm: Number(els.marginMm.value),
    scale: Number(els.scalePct.value) / 100,
    threshold: Number(els.threshold.value),
    dither: els.dither.checked,
    invert: els.invert.checked,
    pageNumbers: els.pageNumbers.checked,
    rollFeed: els.rollFeed.checked,
    trimBlank: els.trimBlank.checked
  };
}

function saveSettings() {
  const s = settings();
  localStorage.setItem('fichero-print-settings', JSON.stringify(s));
  localStorage.setItem('fichero-print-draft', JSON.stringify({ title: els.docTitle.value, text: els.quickText.value, fontSize: els.fontSize.value }));
  els.marginOut.textContent = `${s.marginMm} mm`;
  els.scaleOut.textContent = `${Math.round(s.scale * 100)}%`;
  els.thresholdOut.textContent = String(s.threshold);
  if (s.paperSize !== 'roll') els.rollFeed.checked = false;
  updatePrintBar();
}

function restoreSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('fichero-print-settings') || '{}');
    if (s.copies) els.copies.value = s.copies;
    for (const [key, el] of [['paperSize', els.paperSize], ['orientation', els.orientation], ['fitMode', els.fitMode]]) {
      if (s[key]) el.value = s[key];
    }
    if (s.marginMm != null) els.marginMm.value = s.marginMm;
    if (s.scale) els.scalePct.value = Math.round(s.scale * 100);
    if (s.threshold) els.threshold.value = s.threshold;
    for (const [key, el] of [['dither', els.dither], ['invert', els.invert], ['pageNumbers', els.pageNumbers], ['rollFeed', els.rollFeed], ['trimBlank', els.trimBlank]]) {
      if (typeof s[key] === 'boolean') el.checked = s[key];
    }
    const draft = JSON.parse(localStorage.getItem('fichero-print-draft') || '{}');
    els.docTitle.value = draft.title || '';
    els.quickText.value = draft.text || '';
    if (draft.fontSize) els.fontSize.value = draft.fontSize;
  } catch { /* impostazioni non leggibili: uso i valori predefiniti */ }
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return [canvas, ctx];
}

function canvasFromImage(image) {
  const [canvas, ctx] = makeCanvas(image.naturalWidth || image.width, image.naturalHeight || image.height);
  ctx.drawImage(image, 0, 0);
  return canvas;
}

async function loadImageFile(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file); } catch { /* fallback sotto */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function wrapLines(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of String(text).replace(/\r/g, '').split('\n')) {
    if (!paragraph.trim()) { lines.push(''); continue; }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else line = candidate;
    }
    if (line) lines.push(line);
  }
  return lines;
}

function textToPages(title, text, fontSize = 56) {
  const width = PRINT_WIDTH;
  const height = 2330;
  const margin = 128;
  const pages = [];
  const measure = makeCanvas(10, 10)[1];
  measure.font = `${fontSize}px system-ui, sans-serif`;
  const lines = wrapLines(measure, text, width - margin * 2);
  const lineHeight = Math.round(fontSize * 1.32);
  let index = 0;
  let first = true;
  while (index < lines.length || first) {
    const [canvas, ctx] = makeCanvas(width, height);
    ctx.fillStyle = 'black';
    ctx.textBaseline = 'top';
    let y = margin;
    if (first && title.trim()) {
      ctx.font = `700 ${Math.round(fontSize * 1.35)}px system-ui, sans-serif`;
      for (const line of wrapLines(ctx, title.trim(), width - margin * 2)) {
        ctx.fillText(line, margin, y);
        y += Math.round(fontSize * 1.7);
      }
      y += 36;
      ctx.fillRect(margin, y, width - margin * 2, 5);
      y += 54;
    }
    ctx.font = `${fontSize}px system-ui, sans-serif`;
    while (index < lines.length && y + lineHeight <= height - margin) {
      ctx.fillText(lines[index++], margin, y);
      y += lineHeight;
    }
    pages.push(canvas);
    first = false;
    if (!lines.length) break;
  }
  return pages;
}

function sliceCanvasToPages(source, pageRatio = 297 / 210) {
  const pages = [];
  const pageHeight = Math.round(source.width * pageRatio);
  for (let y = 0; y < source.height; y += pageHeight) {
    const h = Math.min(pageHeight, source.height - y);
    const [canvas, ctx] = makeCanvas(source.width, pageHeight);
    ctx.drawImage(source, 0, y, source.width, h, 0, 0, source.width, h);
    pages.push(canvas);
  }
  return pages.length ? pages : [source];
}

async function htmlToPages(html, title = '') {
  await loadScript(CDN.html2canvas);
  els.renderHost.innerHTML = `<article style="padding:64px;font:42px/1.45 system-ui,sans-serif;color:#000;background:#fff">
    ${title ? `<h1 style="font-size:64px;line-height:1.15;margin:0 0 36px">${escapeHtml(title)}</h1>` : ''}${html}</article>`;
  els.renderHost.querySelectorAll('img').forEach(img => { img.style.maxWidth = '100%'; img.style.height = 'auto'; });
  els.renderHost.querySelectorAll('table').forEach(table => {
    table.style.borderCollapse = 'collapse';
    table.style.width = '100%';
    table.style.fontSize = '32px';
  });
  els.renderHost.querySelectorAll('td,th').forEach(cell => {
    cell.style.border = '2px solid #555';
    cell.style.padding = '10px';
    cell.style.verticalAlign = 'top';
  });
  await Promise.all([...els.renderHost.querySelectorAll('img')].map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = img.onerror = r; })));
  const captured = await window.html2canvas(els.renderHost.firstElementChild, { backgroundColor: '#ffffff', scale: 1.4, useCORS: true, logging: false });
  els.renderHost.innerHTML = '';
  return sliceCanvasToPages(captured);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function pagesFromCanvases(canvases) {
  return canvases.map((canvas, i) => ({
    label: `Pagina ${i + 1}`,
    render: async () => canvas
  }));
}

async function setDocument(doc) {
  state.doc = doc;
  state.currentPage = 0;
  state.selected = new Set(doc.pages.map((_, i) => i));
  els.pageRange.value = '';
  els.fileInfo.textContent = `${doc.name} — ${doc.pages.length} ${doc.pages.length === 1 ? 'pagina' : 'pagine'}.`;
  log(`Documento pronto: ${doc.name}, ${doc.pages.length} pagine.`);
  await refreshDocumentUi();
  setView('preview');
  toast('Documento pronto: controlla l’anteprima');
}

async function loadPdf(file) {
  const pdfjs = await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.2.67/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.2.67/pdf.worker.min.mjs';
  const data = new Uint8Array(await file.arrayBuffer());
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data }).promise;
  } catch (error) {
    if (error?.name === 'PasswordException') {
      const password = prompt('Questo PDF è protetto. Inserisci la password:');
      if (!password) throw new Error('PDF protetto: password non inserita.');
      pdf = await pdfjs.getDocument({ data, password }).promise;
    } else throw error;
  }
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    let cache = null;
    pages.push({
      label: `Pagina ${number}`,
      render: async targetWidth => {
        const page = await pdf.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const width = Math.min(targetWidth || 1100, 1648);
        if (cache && cache.width >= width) return cache;
        const viewport = page.getViewport({ scale: width / base.width });
        const [canvas, ctx] = makeCanvas(viewport.width, viewport.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        cache = canvas;
        return canvas;
      }
    });
  }
  return { name: file.name, type: 'PDF', pages };
}

async function loadDocx(file) {
  await loadScript(CDN.mammoth);
  const result = await window.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  if (result.messages?.length) log(`Avvisi Word: ${result.messages.map(m => m.message).join('; ')}`);
  const canvases = await htmlToPages(result.value);
  return { name: file.name, type: 'Word', pages: pagesFromCanvases(canvases) };
}

async function unzip(file) {
  await loadScript(CDN.jszip);
  return window.JSZip.loadAsync(await file.arrayBuffer());
}

function xmlText(xml, localNames) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const paragraphs = [];
  const walk = node => {
    if (node.nodeType === 1 && localNames.includes(node.localName)) {
      const text = node.textContent.trim();
      if (text) paragraphs.push(text);
      return;
    }
    [...node.childNodes].forEach(walk);
  };
  walk(doc.documentElement);
  return paragraphs.join('\n');
}

async function loadOdt(file) {
  const zip = await unzip(file);
  const xml = await zip.file('content.xml')?.async('string');
  if (!xml) throw new Error('File ODT non riconosciuto.');
  const text = xmlText(xml, ['p', 'h']);
  return { name: file.name, type: 'ODT', pages: pagesFromCanvases(textToPages('', text, 54)) };
}

async function loadPptx(file) {
  const zip = await unzip(file);
  const names = Object.keys(zip.files)
    .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (!names.length) throw new Error('Presentazione senza diapositive leggibili.');
  const pages = [];
  for (let i = 0; i < names.length; i++) {
    const xml = await zip.file(names[i]).async('string');
    const text = xmlText(xml, ['p']);
    pages.push(...textToPages(`Diapositiva ${i + 1}`, text || '(nessun testo)', 58));
  }
  return { name: file.name, type: 'PowerPoint', pages: pagesFromCanvases(pages) };
}

async function loadSpreadsheet(file) {
  await loadScript(CDN.xlsx);
  const workbook = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const pages = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const html = window.XLSX.utils.sheet_to_html(sheet, { editable: false });
    const table = html.match(/<table[\s\S]*<\/table>/i)?.[0] || '<p>Foglio vuoto</p>';
    pages.push(...await htmlToPages(table, sheetName));
  }
  return { name: file.name, type: 'Excel', pages: pagesFromCanvases(pages) };
}

function rtfToText(rtf) {
  return rtf
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\'[0-9a-f]{2}/gi, ' ')
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function loadFile(file) {
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  els.fileInfo.textContent = `Preparo ${file.name}…`;
  toast('Preparazione documento…');
  try {
    let doc;
    if (ext === 'pdf' || file.type === 'application/pdf') doc = await loadPdf(file);
    else if (ext === 'docx') doc = await loadDocx(file);
    else if (ext === 'odt') doc = await loadOdt(file);
    else if (ext === 'pptx' || ext === 'odp') doc = await loadPptx(file);
    else if (['xls', 'xlsx', 'ods', 'csv'].includes(ext)) doc = await loadSpreadsheet(file);
    else if (file.type.startsWith('image/')) {
      const image = await loadImageFile(file);
      doc = { name: file.name, type: 'Immagine', pages: pagesFromCanvases([canvasFromImage(image)]) };
    } else if (['txt', 'md', 'log'].includes(ext) || file.type.startsWith('text/')) {
      doc = { name: file.name, type: 'Testo', pages: pagesFromCanvases(textToPages('', await file.text(), 54)) };
    } else if (ext === 'rtf') {
      doc = { name: file.name, type: 'RTF', pages: pagesFromCanvases(textToPages('', rtfToText(await file.text()), 54)) };
    } else if (['html', 'htm'].includes(ext)) {
      const parsed = new DOMParser().parseFromString(await file.text(), 'text/html');
      doc = { name: file.name, type: 'HTML', pages: pagesFromCanvases(await htmlToPages(parsed.body.innerHTML, parsed.title)) };
    } else if (ext === 'doc' || ext === 'ppt') {
      throw new Error(`Il vecchio formato .${ext} non si può leggere bene nel browser. Aprilo in Word/PowerPoint e salvalo come .${ext}x oppure PDF, poi riprova.`);
    } else {
      throw new Error(`Formato .${ext} non supportato. Prova PDF, DOCX, XLSX, PPTX, ODT, TXT o un’immagine.`);
    }
    await setDocument(doc);
  } catch (error) {
    console.error(error);
    els.fileInfo.textContent = error.message || 'Non riesco a leggere questo file.';
    toast(error.message || 'File non leggibile');
    log(`Errore documento: ${error.message || error}`);
  }
}

els.fileInput.addEventListener('change', () => loadFile(els.fileInput.files[0]));
els.cameraInput.addEventListener('change', () => loadFile(els.cameraInput.files[0]));

els.useTextBtn.addEventListener('click', async () => {
  const text = els.quickText.value.trim();
  if (!text && !els.docTitle.value.trim()) { toast('Scrivi prima un testo'); return; }
  saveSettings();
  await setDocument({
    name: els.docTitle.value.trim() || 'Testo rapido',
    type: 'Testo',
    pages: pagesFromCanvases(textToPages(els.docTitle.value, text, Number(els.fontSize.value)))
  });
});

els.sampleBtn.addEventListener('click', () => {
  els.docTitle.value = 'Lista della spesa';
  els.quickText.value = 'Latte\nPane\nUova\nFrutta\nCaffè\n\nRicordarsi di controllare la carta nella stampante.';
  saveSettings();
});

els.pasteBtn.addEventListener('click', async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find(type => type.startsWith('image/'));
      if (imageType) {
        const blob = await item.getType(imageType);
        await loadFile(new File([blob], 'immagine-incollata.png', { type: imageType }));
        return;
      }
    }
    const text = await navigator.clipboard.readText();
    if (!text.trim()) throw new Error('Appunti vuoti.');
    els.quickText.value = text;
    saveSettings();
    els.useTextBtn.click();
  } catch (error) {
    toast('Incolla manualmente nel campo Testo rapido');
    els.quickText.focus();
  }
});

function pageDimensions(s = settings()) {
  if (s.paperSize === 'a5') return { width: 1168, height: 1652, mmWidth: 148 };
  return { width: PRINT_WIDTH, height: 2330, mmWidth: 210 };
}

function rotatedCanvas(source, orientation) {
  const landscape = source.width > source.height;
  const shouldRotate = orientation === 'landscape' ? !landscape : orientation === 'portrait' ? landscape : false;
  if (!shouldRotate) return source;
  const [canvas, ctx] = makeCanvas(source.height, source.width);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

function applyMonochrome(canvas, s) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  const gray = new Float32Array(canvas.width * canvas.height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  if (s.dither) {
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const p = y * canvas.width + x;
        const old = gray[p];
        const value = old < s.threshold ? 0 : 255;
        const error = old - value;
        gray[p] = value;
        if (x + 1 < canvas.width) gray[p + 1] += error * 7 / 16;
        if (y + 1 < canvas.height) {
          if (x > 0) gray[p + canvas.width - 1] += error * 3 / 16;
          gray[p + canvas.width] += error * 5 / 16;
          if (x + 1 < canvas.width) gray[p + canvas.width + 1] += error / 16;
        }
      }
    }
  }
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    let value = s.dither ? gray[p] : (gray[p] < s.threshold ? 0 : 255);
    if (s.invert) value = 255 - value;
    data[i] = data[i + 1] = data[i + 2] = value;
    data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

async function composePage(index, { forPrint = false } = {}) {
  const s = settings();
  const dims = pageDimensions(s);
  const sourceRaw = await state.doc.pages[index].render(forPrint ? dims.width : 900);
  const source = rotatedCanvas(sourceRaw, s.orientation);
  const [canvas, ctx] = makeCanvas(dims.width, dims.height);
  const margin = Math.round(s.marginMm * dims.width / dims.mmWidth);
  const availableW = Math.max(100, dims.width - margin * 2);
  const availableH = Math.max(100, dims.height - margin * 2 - (s.pageNumbers ? 76 : 0));
  let scale;
  if (s.fitMode === 'fill') scale = availableW / source.width;
  else if (s.fitMode === 'actual') scale = dims.width / PRINT_WIDTH;
  else scale = Math.min(availableW / source.width, availableH / source.height);
  scale *= s.scale;
  const width = source.width * scale;
  const height = source.height * scale;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, (dims.width - width) / 2, margin + Math.max(0, (availableH - height) / 2), width, height);
  if (s.pageNumbers) {
    ctx.fillStyle = 'black';
    ctx.font = '600 42px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`Pagina ${index + 1} di ${state.doc.pages.length}`, dims.width / 2, dims.height - 34);
  }
  return applyMonochrome(canvas, s);
}

function selectedIndexes() {
  if (!state.doc) return [];
  const range = els.pageRange.value.trim();
  if (!range) return [...state.selected].sort((a, b) => a - b);
  const result = new Set();
  for (const part of range.split(',')) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) continue;
    const start = Number(match[1]);
    const end = Number(match[2] || match[1]);
    for (let n = Math.min(start, end); n <= Math.max(start, end); n++) {
      if (n >= 1 && n <= state.doc.pages.length) result.add(n - 1);
    }
  }
  return [...result].sort((a, b) => a - b);
}

function updatePrintBar() {
  const pages = selectedIndexes().length;
  const copies = settings().copies;
  els.printbarTitle.textContent = state.doc ? state.doc.name : 'Nessun documento';
  els.printbarSub.textContent = state.doc
    ? `${pages} ${pages === 1 ? 'pagina' : 'pagine'} × ${copies} ${copies === 1 ? 'copia' : 'copie'}`
    : 'Scegli un file o scrivi un testo';
  els.selectedSummary.textContent = state.doc
    ? `Verranno stampate ${pages} pagine, ${copies} ${copies === 1 ? 'copia' : 'copie'}: ${pages * copies} fogli/strisce in totale.`
    : 'Nessuna pagina selezionata.';
  els.printBtn.disabled = !state.doc || !pages || !state.writeCharacteristic || state.printing;
  els.printBtn.textContent = state.writeCharacteristic ? 'Stampa' : 'Collega e stampa';
  if (state.doc && pages && !state.writeCharacteristic) els.printBtn.disabled = false;
}

async function refreshPreview() {
  const token = ++state.previewToken;
  if (!state.doc) {
    els.previewCanvas.style.display = 'none';
    els.previewEmpty.style.display = 'block';
    els.currentPageLabel.textContent = 'Pagina –';
    return;
  }
  const composed = await composePage(state.currentPage);
  if (token !== state.previewToken) return;
  const canvas = els.previewCanvas;
  canvas.width = composed.width;
  canvas.height = composed.height;
  canvas.getContext('2d').drawImage(composed, 0, 0);
  canvas.style.display = 'block';
  els.previewEmpty.style.display = 'none';
  els.currentPageLabel.textContent = `Pagina ${state.currentPage + 1} di ${state.doc.pages.length}`;
  els.prevPageBtn.disabled = state.currentPage === 0;
  els.nextPageBtn.disabled = state.currentPage >= state.doc.pages.length - 1;
  document.querySelectorAll('.thumb').forEach((thumb, i) => thumb.classList.toggle('current', i === state.currentPage));
}

async function refreshThumbs() {
  els.thumbs.innerHTML = '';
  if (!state.doc) return;
  for (let i = 0; i < state.doc.pages.length; i++) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `thumb${state.selected.has(i) ? ' selected' : ''}${i === state.currentPage ? ' current' : ''}`;
    button.innerHTML = `<img alt="Anteprima pagina ${i + 1}"><span>Pagina ${i + 1}</span><span class="check" aria-label="Includi pagina ${i + 1}">✓</span>`;
    button.addEventListener('click', async event => {
      if (event.target.classList.contains('check')) {
        state.selected.has(i) ? state.selected.delete(i) : state.selected.add(i);
        els.pageRange.value = '';
        button.classList.toggle('selected', state.selected.has(i));
        updatePrintBar();
        return;
      }
      state.currentPage = i;
      await refreshPreview();
    });
    els.thumbs.append(button);
    state.doc.pages[i].render(260).then(source => {
      const [thumb, ctx] = makeCanvas(260, 368);
      const scale = Math.min(260 / source.width, 368 / source.height);
      ctx.drawImage(source, (260 - source.width * scale) / 2, (368 - source.height * scale) / 2, source.width * scale, source.height * scale);
      button.querySelector('img').src = thumb.toDataURL('image/png');
    }).catch(() => {});
  }
}

async function refreshDocumentUi() {
  const count = state.doc?.pages.length || 0;
  els.pageBadge.textContent = `${count} ${count === 1 ? 'pagina' : 'pagine'}`;
  els.pageSummary.textContent = state.doc ? `${state.doc.name} (${state.doc.type})` : 'Carica un documento per iniziare.';
  await refreshThumbs();
  await refreshPreview();
  updatePrintBar();
}

els.prevPageBtn.addEventListener('click', async () => {
  state.currentPage = Math.max(0, state.currentPage - 1);
  await refreshPreview();
});
els.nextPageBtn.addEventListener('click', async () => {
  state.currentPage = Math.min(state.doc.pages.length - 1, state.currentPage + 1);
  await refreshPreview();
});
els.selectAllBtn.addEventListener('click', () => {
  state.selected = new Set(state.doc?.pages.map((_, i) => i) || []);
  els.pageRange.value = '';
  refreshThumbs(); updatePrintBar();
});
els.selectNoneBtn.addEventListener('click', () => {
  state.selected.clear(); els.pageRange.value = ''; refreshThumbs(); updatePrintBar();
});
els.selectCurrentBtn.addEventListener('click', () => {
  state.selected = new Set([state.currentPage]); els.pageRange.value = ''; refreshThumbs(); updatePrintBar();
});
els.pageRange.addEventListener('input', updatePrintBar);

for (const el of [els.copies, els.paperSize, els.orientation, els.fitMode, els.marginMm, els.scalePct, els.threshold, els.dither, els.invert, els.pageNumbers, els.rollFeed, els.trimBlank, els.docTitle, els.quickText, els.fontSize]) {
  el.addEventListener('input', () => { saveSettings(); if (state.doc) refreshPreview(); });
  el.addEventListener('change', () => { saveSettings(); if (state.doc) refreshPreview(); });
}
els.copiesMinus.addEventListener('click', () => { els.copies.value = Math.max(1, Number(els.copies.value) - 1); saveSettings(); });
els.copiesPlus.addEventListener('click', () => { els.copies.value = Math.min(99, Number(els.copies.value) + 1); saveSettings(); });

function updateConnectionUi() {
  const connected = Boolean(state.writeCharacteristic);
  els.printerStatus.textContent = connected ? `Versione 14 · Collegata: ${state.device?.name || 'FICHERO_6181_BLE'}` : 'Versione 14 · Stampante non collegata';
  els.printerStatus.classList.toggle('connected', connected);
  els.connectBtn.textContent = connected ? 'Collegata ✓' : 'Collega';
  els.connectBtn2.textContent = connected ? 'Stampante collegata ✓' : 'Collega stampante';
  els.disconnectBtn.disabled = !connected;
  els.testBtn.disabled = !connected || state.printing;
  els.connectionDetail.textContent = connected
    ? 'Pronta. Tieni questa pagina aperta durante la stampa.'
    : ('bluetooth' in navigator
      ? 'Collega FICHERO_6181_BLE prima di stampare. Chiudi l’app ufficiale.'
      : 'Bluetooth web non disponibile in questo browser. Su iPhone usa Bluefy; su PC Chrome o Edge.');
  updatePrintBar();
}

async function connectPrinter(showAllDevices = false) {
  if (state.writeCharacteristic) { toast('Stampante già collegata'); return true; }
  if (!('bluetooth' in navigator)) {
    toast('Apri questa pagina in Bluefy su iPhone, oppure in Chrome/Edge su PC');
    setView('print');
    return false;
  }
  const serviceUuid = '0000ff00-0000-1000-8000-00805f9b34fb';
  const writeUuid = '0000ff02-0000-1000-8000-00805f9b34fb';
  const notifyUuid = '0000ff01-0000-1000-8000-00805f9b34fb';
  const flowUuid = '0000ff03-0000-1000-8000-00805f9b34fb';
  try {
    log(showAllDevices
      ? 'Apertura elenco completo dispositivi Bluetooth…'
      : 'Apertura elenco stampanti Fichero…');
    toast(showAllDevices ? 'Scegli FICHERO_6181_BLE nell’elenco' : 'Scegli FICHERO_6181_BLE');
    const options = showAllDevices
      ? { acceptAllDevices: true, optionalServices: [serviceUuid] }
      : {
          filters: [{ name: 'FICHERO_6181_BLE' }, { namePrefix: 'FICHERO_' }],
          optionalServices: [serviceUuid]
        };
    state.device = await navigator.bluetooth.requestDevice(options);
    log(`Dispositivo scelto: ${state.device.name || '(senza nome)'}. Collegamento GATT…`);
    state.flowCredits = 0;
    state.flowSeen = false;
    state.flowFallback = false;
    state.device.addEventListener('gattserverdisconnected', () => {
      state.writeCharacteristic = null;
      state.notifyCharacteristic = null;
      state.flowCredits = 0;
      state.flowSeen = false;
      state.flowWaiters.splice(0).forEach(waiter => waiter.reject(new Error('Stampante disconnessa durante l’invio.')));
      log('Stampante disconnessa.');
      updateConnectionUi();
    });
    const server = await state.device.gatt.connect();
    log('GATT collegato. Ricerca servizio ff00…');
    const service = await server.getPrimaryService(serviceUuid);
    state.writeCharacteristic = await service.getCharacteristic(writeUuid);
    const ff02Props = state.writeCharacteristic.properties || {};
    state.writeWithoutResponse = ff02Props.writeWithoutResponse !== false;
    log(`Proprietà ff02: write=${Boolean(ff02Props.write)}, writeWithoutResponse=${Boolean(ff02Props.writeWithoutResponse)}.`);
    try {
      const flowCharacteristic = await service.getCharacteristic(flowUuid);
      flowCharacteristic.addEventListener('characteristicvaluechanged', event => {
        const bytes = new Uint8Array(event.target.value.buffer);
        if (bytes[0] === 0x01 && bytes.length >= 2) {
          state.flowSeen = true;
          state.flowCredits += bytes[1];
          if (!state.flowCreditsLogged) { state.flowCreditsLogged = true; log(`Crediti ff03: +${bytes[1]} (disponibili ${state.flowCredits}).`); }
          while (state.flowCredits > 0 && state.flowWaiters.length) {
            state.flowCredits--;
            state.flowWaiters.shift().resolve();
          }
        } else if (bytes[0] === 0x02 && bytes.length >= 3) {
          state.flowSeen = true;
          state.flowMtu = bytes[1] | (bytes[2] << 8);
          log(`MTU ff03: ${state.flowMtu} byte.`);
        } else {
          log(`Flusso ff03: ${[...bytes].map(b => b.toString(16).padStart(2, '0')).join(' ')}`);
        }
      });
      await flowCharacteristic.startNotifications();
      log('Notifiche flusso ff03 attive.');
    } catch (flowError) {
      log(`ff03 non disponibile: ${flowError.message || flowError}`);
    }
    state.notifyCharacteristic = await service.getCharacteristic(notifyUuid);
    state.notifyCharacteristic.addEventListener('characteristicvaluechanged', event => {
      const bytes = new Uint8Array(event.target.value.buffer);
      log(`Notifica: ${[...bytes].map(b => b.toString(16).padStart(2, '0')).join(' ')}`);
      state.notificationWaiters = state.notificationWaiters.filter(waiter => !waiter(bytes));
    });
    await state.notifyCharacteristic.startNotifications();
    // Give ff03 a moment to announce its initial credits/MTU.
    await new Promise(resolve => setTimeout(resolve, 350));
    log(`Collegata a ${state.device.name || 'FICHERO_6181_BLE'} (ff00/ff02/ff01).`);
    toast('Stampante collegata');
    updateConnectionUi();
    return true;
  } catch (error) {
    const detail = `${error.name ? `${error.name}: ` : ''}${error.message || error}`;
    log(`Errore collegamento: ${detail}`);
    els.connectionDetail.textContent = `Collegamento non riuscito: ${detail}. Se non è comparso l’elenco, prova “Mostra tutti i dispositivi Bluetooth”.`;
    toast('Collegamento non riuscito: guarda il registro tecnico');
    setView('print');
    return false;
  }
}

els.connectBtn.addEventListener('click', () => connectPrinter(false));
els.connectBtn2.addEventListener('click', () => connectPrinter(false));
document.querySelector('#connectAllBtn')?.addEventListener('click', () => connectPrinter(true));
els.disconnectBtn.addEventListener('click', () => {
  state.device?.gatt?.disconnect();
  state.writeCharacteristic = null;
  state.notifyCharacteristic = null;
  updateConnectionUi();
});

function waitForAck(timeoutMs = 60000) {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      state.notificationWaiters = state.notificationWaiters.filter(w => w !== check);
      resolve(false);
    }, timeoutMs);
    const check = bytes => {
      if (!bytes.includes(0xaa)) return false;
      clearTimeout(timer);
      resolve(true);
      return true;
    };
    state.notificationWaiters.push(check);
  });
}

function waitForFlowCredit(chunkIndex, totalChunks) {
  if (!state.flowSeen) return Promise.resolve();
  if (state.flowCredits > 0) {
    state.flowCredits--;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    state.flowWaiters.push(waiter);
    setTimeout(() => {
      const index = state.flowWaiters.indexOf(waiter);
      if (index >= 0) {
        state.flowWaiters.splice(index, 1);
        // This unit grants initial credits but may never return more.
        // Fall back to paced sending for the rest of the job.
        state.flowSeen = false;
        state.flowFallback = true;
        log(`Nessun nuovo credito ff03 al pacchetto ${chunkIndex}/${totalChunks}: continuo con invio cadenzato.`);
        resolve();
      }
    }, 3000);
  });
}

async function writeBytes(bytes) {
  const chunkSize = Math.max(20, Math.min(180, state.flowMtu - 3));
  const totalChunks = Math.ceil(bytes.length / chunkSize);
  const startedAt = performance.now();
  log(`Invio ${bytes.length} byte in ${totalChunks} pacchetti da ${chunkSize} byte${state.flowSeen ? `, crediti iniziali ${state.flowCredits}` : ' (senza crediti ff03)'}.`);
  let chunkIndex = 0;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    chunkIndex++;
    await waitForFlowCredit(chunkIndex, totalChunks);
    if (!state.writeCharacteristic) throw new Error('Stampante disconnessa durante l’invio.');
    if (state.writeWithoutResponse !== false && state.writeCharacteristic.writeValueWithoutResponse) {
      await state.writeCharacteristic.writeValueWithoutResponse(chunk);
    } else if (state.writeCharacteristic.writeValueWithResponse) {
      await state.writeCharacteristic.writeValueWithResponse(chunk);
    } else {
      await state.writeCharacteristic.writeValue(chunk);
    }
    if (chunkIndex % 50 === 0) log(`Inviati ${chunkIndex}/${totalChunks} pacchetti…`);
    await new Promise(resolve => setTimeout(resolve, state.flowFallback ? 8 : 2));
  }
  log(`Inviati ${bytes.length} byte in ${totalChunks} pacchetti (${Math.round(performance.now() - startedAt)} ms). Attesa conferma AA…`);
}

async function sendRasterJob(raster, rows) {
  const header = new Uint8Array([0x1d, 0x76, 0x30, 0x00, BYTES_PER_ROW & 0xff, BYTES_PER_ROW >> 8, rows & 0xff, rows >> 8]);
  const job = new Uint8Array(4 + 12 + 5 + header.length + raster.length + 4);
  let offset = 0;
  const append = bytes => { job.set(bytes, offset); offset += bytes.length; };
  append(new Uint8Array([0x10, 0xff, 0xfe, 0x01]));
  append(new Uint8Array(12));
  append(new Uint8Array([0x10, 0xff, 0x10, 0x03, 0x01]));
  append(header);
  append(raster);
  append(new Uint8Array([0x10, 0xff, 0xfe, 0x45]));
  const ack = waitForAck();
  await writeBytes(job);
  return ack;
}

function packCanvas(canvas, trimBlank) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const offsetX = Math.floor((PRINT_WIDTH - canvas.width) / 2);
  let height = canvas.height;
  if (trimBlank) {
    let last = -1;
    for (let y = canvas.height - 1; y >= 0 && last < 0; y--) {
      for (let x = 0; x < canvas.width; x++) {
        if (pixels[(y * canvas.width + x) * 4] < 128) { last = y; break; }
      }
    }
    height = Math.min(canvas.height, Math.max(160, last + 81));
  }
  const raster = new Uint8Array(BYTES_PER_ROW * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if (pixels[(y * canvas.width + x) * 4] < 128) {
        const px = x + offsetX;
        raster[y * BYTES_PER_ROW + (px >> 3)] |= 0x80 >> (px & 7);
      }
    }
  }
  return { raster, height };
}

function setProgress(text, percent) {
  els.progressText.textContent = text;
  els.progressBar.value = Math.max(0, Math.min(100, percent));
}

async function printSelected() {
  if (!state.doc) { setView('document'); return; }
  const indexes = selectedIndexes();
  if (!indexes.length) { toast('Seleziona almeno una pagina'); setView('preview'); return; }
  if (!state.writeCharacteristic && !(await connectPrinter())) return;

  const s = settings();
  const totalJobs = indexes.length * s.copies;
  let completedPages = 0;
  state.printing = true;
  state.cancelRequested = false;
  els.progressOverlay.hidden = false;
  updateConnectionUi();

  try {
    for (let copy = 1; copy <= s.copies; copy++) {
      for (const index of indexes) {
        if (state.cancelRequested) throw new Error('Stampa interrotta.');
        setProgress(`Preparazione pagina ${index + 1} di ${state.doc.pages.length}${s.copies > 1 ? `, copia ${copy}/${s.copies}` : ''}…`, completedPages / totalJobs * 100);
        const composed = await composePage(index, { forPrint: true });
        const { raster, height } = packCanvas(composed, s.trimBlank);
        const bands = Math.ceil(height / BAND_ROWS);
        for (let band = 0; band < bands; band++) {
          if (state.cancelRequested) throw new Error('Stampa interrotta.');
          const rows = Math.min(BAND_ROWS, height - band * BAND_ROWS);
          const slice = raster.subarray(band * BAND_ROWS * BYTES_PER_ROW, (band * BAND_ROWS + rows) * BYTES_PER_ROW);
          setProgress(
            `Pagina ${index + 1}/${state.doc.pages.length} — fascia ${band + 1}/${bands}${s.copies > 1 ? ` — copia ${copy}/${s.copies}` : ''}`,
            (completedPages + band / bands) / totalJobs * 100
          );
          if (!(await sendRasterJob(slice, rows))) throw new Error(`La stampante non ha confermato la pagina ${index + 1}, fascia ${band + 1}.`);
        }
        if (s.rollFeed) {
          setProgress('Avanzamento rotolo…', (completedPages + 0.95) / totalJobs * 100);
          if (!(await sendRasterJob(new Uint8Array(160 * BYTES_PER_ROW), 160))) throw new Error('La stampante non ha confermato l’avanzamento del rotolo.');
        }
        completedPages++;
        log(`Stampata pagina ${index + 1}, copia ${copy}.`);
      }
    }
    setProgress('Stampa completata.', 100);
    toast('Stampa completata');
    await new Promise(r => setTimeout(r, 700));
  } catch (error) {
    log(`Errore stampa: ${error.message || error}`);
    toast(error.message || 'Errore di stampa');
  } finally {
    state.printing = false;
    els.progressOverlay.hidden = true;
    updateConnectionUi();
  }
}

els.printBtn.addEventListener('click', printSelected);
els.cancelPrintBtn.addEventListener('click', () => {
  state.cancelRequested = true;
  els.cancelPrintBtn.disabled = true;
  setProgress('Interrompo dopo la fascia in corso…', els.progressBar.value);
  setTimeout(() => { els.cancelPrintBtn.disabled = false; }, 1000);
});

els.testBtn.addEventListener('click', async () => {
  const [canvas, ctx] = makeCanvas(PRINT_WIDTH, 160);
  ctx.strokeStyle = 'black'; ctx.lineWidth = 6; ctx.strokeRect(24, 18, PRINT_WIDTH - 48, 124);
  ctx.fillStyle = 'black'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = '700 72px system-ui, sans-serif';
  ctx.fillText('PROVA FICHERO 6181', PRINT_WIDTH / 2, 62);
  ctx.font = '500 38px system-ui, sans-serif';
  ctx.fillText(new Date().toLocaleString('it-IT'), PRINT_WIDTH / 2, 118);
  const { raster, height } = packCanvas(applyMonochrome(canvas, settings()), false);
  toast('Invio striscia di prova…');
  try {
    const confirmed = await sendRasterJob(raster, height);
    log(confirmed ? 'Striscia di prova confermata (AA).' : 'Striscia di prova senza conferma AA.');
    toast(confirmed ? 'Prova completata' : 'Nessuna conferma dalla stampante');
  } catch (error) {
    log(`Errore striscia di prova: ${error.message || error}`);
    toast(error.message || 'Errore di stampa');
  }
});

els.copyLogBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(els.log.textContent);
  toast('Registro copiato');
});

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  state.deferredInstallPrompt = event;
  els.installBtn.hidden = false;
});
els.installBtn.addEventListener('click', async () => {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  els.installBtn.hidden = true;
});

restoreSettings();
saveSettings();
updateConnectionUi();
log('Fichero Print v14 caricata.');

const shared = new URLSearchParams(location.search);
if (shared.get('text') || shared.get('title') || shared.get('url')) {
  els.docTitle.value = shared.get('title') || '';
  els.quickText.value = [shared.get('text'), shared.get('url')].filter(Boolean).join('\n');
  saveSettings();
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw-v14.js').catch(error => log(`Service worker non registrato: ${error.message}`));
  });
}
