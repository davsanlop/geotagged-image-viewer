'use strict';

/* ---------- Configuración ---------- */
const DEFAULT_VIEW = [[40.4168, -3.7038], 6];
const DATE_OPTS = { day: '2-digit', month: '2-digit', year: 'numeric' };
const TIME_OPTS = { ...DATE_OPTS, hour: '2-digit', minute: '2-digit', second: '2-digit' };
const FILENAME_DATE = /(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/;
const SORTS = {
  'name-asc': (a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }),
  'name-desc': (a, b) => SORTS['name-asc'](b, a),
  'date-desc': (a, b) => b.time - a.time,
  'date-asc': (a, b) => a.time - b.time,
};

/* ---------- Estado ---------- */
const photos = [];
const hiddenDays = new Set();
const collapsedDays = new Set();
let visible = [];   // fotos que se ven ahora en la lista, en su orden; el visor navega por ellas
const knownKeys = new Set();
let activeId = null, hoverId = null, seq = 0;

/* ---------- Utilidades ---------- */
const $ = id => document.getElementById(id);
const byId = id => photos.find(p => p.id === +id);
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dayKey = t => t ? new Date(t).toLocaleDateString('es-ES', DATE_OPTS) : 'Sin fecha';
const fmtTime = p => p.time ? new Date(p.time).toLocaleString('es-ES', TIME_OPTS) : 'Sin fecha';
const fmtCoords = (p, d = 6) => `${p.lat.toFixed(d)}, ${p.lon.toFixed(d)}`;
function shortDate(p) {
  const m = p.name.match(FILENAME_DATE);
  const d = m ? new Date(+m[1], m[2] - 1, +m[3]) : p.time ? new Date(p.time) : null;
  return d ? `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}` : '';
}
const setStatus = text => { $('status').textContent = text; };
const toggle = (set, v) => { set.has(v) ? set.delete(v) : set.add(v); render(); };

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- Mapa ---------- */
const map = L.map('map', { maxZoom: 22, layers: [] }).setView(...DEFAULT_VIEW);
map.attributionControl.setPrefix(false);
const streets = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 22, maxNativeZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 22, maxNativeZoom: 19, attribution: '© Esri',
});
L.control.layers({ Callejero: streets, Satélite: satellite }, null, { position: 'topright' }).addTo(map);

const markers = L.featureGroup().addTo(map);

const FitControl = L.Control.extend({
  options: { position: 'topleft' },
  onAdd() {
    const b = L.DomUtil.create('button', 'fit-btn');
    b.textContent = 'Ver todas';
    b.title = 'Encuadrar todas las fotos';
    L.DomEvent.on(b, 'click', e => { L.DomEvent.stop(e); fitAll(); });
    return b;
  },
});
new FitControl().addTo(map);

function fitAll() {
  const bounds = markers.getBounds();
  bounds.isValid() ? map.fitBounds(bounds, { padding: [40, 40], maxZoom: 19 }) : map.setView(...DEFAULT_VIEW);
}

const ARROW = '<svg viewBox="0 0 24 24" width="28" height="28"><path d="M12 2 20 21 12 17 4 21Z"/></svg>';
const DOT = '<svg viewBox="0 0 24 24" width="28" height="28"><circle cx="12" cy="12" r="6"/></svg>';

function makeMarker(p) {
  const hasAz = p.azimuth !== null;
  const icon = L.divIcon({
    className: 'pin',
    html: `<div style="transform:rotate(${hasAz ? p.azimuth : 0}deg)">${hasAz ? ARROW : DOT}</div>`,
    iconSize: [28, 28], iconAnchor: [14, 14],
  });
  return L.marker([p.lat, p.lon], { icon })
    .bindTooltip(() => `<img class="tip" src="${p.thumb}" alt=""><b>${esc(p.name)}</b>`, { direction: 'top', offset: [0, -12] })
    .bindPopup(() => popupHtml(p), { minWidth: 240, maxWidth: 260 })
    .on({ mouseover: () => setHover(p.id), mouseout: () => setHover(null), click: () => select(p.id, false) });
}

const popupHtml = p => `
  <img class="thumb" src="${p.thumb}" alt="" data-act="open" data-id="${p.id}">
  <p class="name">${esc(p.name)}</p>
  <p>${fmtTime(p)}</p>
  ${p.azimuth !== null ? `<p>Azimut ${Math.round(p.azimuth)}°</p>` : ''}
  <button data-act="copy" data-id="${p.id}" title="Copiar coordenadas">${fmtCoords(p)}</button>`;

/* ---------- Lectura de fotos ---------- */
async function readMeta(file) {
  let gps, exif;
  try {
    [gps, exif] = await Promise.all([
      exifr.gps(file),
      exifr.parse(file, ['DateTimeOriginal', 'GPSImgDirection']),
    ]);
  } catch (err) {
    console.warn(`EXIF ilegible en ${file.name}`, err);
  }
  const m = file.name.match(FILENAME_DATE);
  const fromName = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
  const fromExif = exif?.DateTimeOriginal ? new Date(exif.DateTimeOriginal).getTime() : NaN;
  return {
    lat: gps?.latitude, lon: gps?.longitude,
    azimuth: Number.isFinite(exif?.GPSImgDirection) ? exif.GPSImgDirection : null,
    time: Number.isFinite(fromExif) ? fromExif : fromName,
  };
}

// Miniatura reducida: la lista y los tooltips no deben decodificar la foto completa
async function makeThumb(file) {
  try {
    const bmp = await createImageBitmap(file, { resizeWidth: 240, resizeQuality: 'low' });
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.7));
    return URL.createObjectURL(blob);
  } catch {
    return URL.createObjectURL(file);
  }
}

async function runPool(items, size, task) {
  let next = 0;
  const worker = async () => { while (next < items.length) await task(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

async function addFiles(list) {
  const files = [...list].filter(f => /\.jpe?g$/i.test(f.name));
  if (!files.length) return setStatus('No hay archivos JPG en la selección.');
  let added = 0, duplicated = 0, noGps = 0, done = 0;

  await runPool(files, 4, async file => {
    const key = `${file.name}|${file.size}|${file.lastModified}`;
    try {
      if (knownKeys.has(key)) { duplicated++; return; }
      knownKeys.add(key);
      const meta = await readMeta(file);
      if (!Number.isFinite(meta.lat) || !Number.isFinite(meta.lon)) { knownKeys.delete(key); noGps++; return; }
      const p = { id: ++seq, key, name: file.name, url: URL.createObjectURL(file), thumb: await makeThumb(file), ...meta, day: dayKey(meta.time) };
      p.marker = makeMarker(p);
      photos.push(p);
      if (++added % 50 === 0) render();
    } finally {
      setStatus(`Leyendo ${++done} de ${files.length}…`);
    }
  });

  const notes = [duplicated && `${duplicated} repetidas`, noGps && `${noGps} sin GPS`].filter(Boolean);
  setStatus(`${added} fotos añadidas${notes.length ? ` (omitidas: ${notes.join(', ')})` : ''}.`);
  render();
  if (added) fitAll();
}

async function filesFromDrop(dt) {
  // Las entradas hay que capturarlas antes de cualquier await
  const entries = [...dt.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async entry => {
    if (entry.isFile) {
      const f = await new Promise(r => entry.file(r, () => r(null)));
      if (f) out.push(f);
    } else {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise(r => reader.readEntries(r, () => r([])));
        for (const e of batch) await walk(e);
      } while (batch.length);
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

/* ---------- Lista ---------- */
function render() {
  const q = $('search').value.trim().toLowerCase();
  const shown = photos
    .filter(p => p.name.toLowerCase().includes(q) || p.day.includes(q))
    .sort(SORTS[$('sort').value]);
  visible = shown.filter(p => !hiddenDays.has(p.day));

  for (const p of photos) {
    const on = !hiddenDays.has(p.day);
    if (on !== markers.hasLayer(p.marker)) on ? markers.addLayer(p.marker) : markers.removeLayer(p.marker);
  }
  if (activeId) setClass(activeId, 'active', true);

  const groups = new Map();
  for (const p of shown) groups.set(p.day, [...(groups.get(p.day) ?? []), p]);

  let html = '';
  for (const [day, items] of groups) {
    const hidden = hiddenDays.has(day), folded = collapsedDays.has(day);
    html += `<section class="day${hidden ? ' off' : ''}">
      <div class="day-head">
        <button class="fold" data-act="fold" data-day="${day}" aria-expanded="${!folded}">${day}<span>${items.length}</span></button>
        <button data-act="hide" data-day="${day}" title="${hidden ? 'Mostrar' : 'Ocultar'} este día en el mapa y la lista">${hidden ? 'Mostrar' : 'Ocultar'}</button>
      </div>
      ${hidden || folded ? '' : items.map(itemHtml).join('')}
    </section>`;
  }
  if (!photos.length) html = '<p class="empty">Arrastra fotos o una carpeta a esta ventana, o usa los botones de arriba. Solo se cargan JPG con coordenadas GPS.</p>';
  else if (!shown.length) html = '<p class="empty">Ninguna foto coincide con la búsqueda.</p>';
  $('list').innerHTML = html;

  $('count').textContent = `${photos.length} fotos`;
  for (const id of ['export-geojson', 'export-dxf', 'clear']) $(id).disabled = !photos.length;
}

const itemHtml = p => `
  <article class="item${p.id === activeId ? ' active' : ''}" id="item-${p.id}" data-id="${p.id}">
    <img src="${p.thumb}" alt="" width="56" height="56" loading="lazy" decoding="async" data-act="open" data-id="${p.id}" title="Ver foto">
    <div>
      <b title="${esc(p.name)}">${esc(p.name)}</b>
      <span>${fmtTime(p)}</span>
      <span class="mono">${fmtCoords(p, 5)}</span>
    </div>
    <button class="quiet" data-act="delete" data-id="${p.id}" title="Quitar de la lista">Quitar</button>
  </article>`;

function setClass(id, cls, on) {
  const p = byId(id);
  if (!p) return;
  $(`item-${id}`)?.classList.toggle(cls, on);
  p.marker.getElement()?.classList.toggle(cls, on);
}

function setHover(id) {
  if (id === hoverId) return;
  if (hoverId) setClass(hoverId, 'hover', false);
  hoverId = id;
  if (id) setClass(id, 'hover', true);
}

function select(id, fly = true) {
  const p = byId(id);
  if (!p) return;
  if (activeId) setClass(activeId, 'active', false);
  activeId = p.id;

  // Mostrar la tarjeta en la lista si estaba plegada o filtrada
  const wasFolded = collapsedDays.delete(p.day);
  const wasFiltered = $('search').value && !p.name.toLowerCase().includes($('search').value.trim().toLowerCase()) && !p.day.includes($('search').value.trim());
  if (wasFiltered) $('search').value = '';
  if (wasFolded || wasFiltered) render();
  setClass(p.id, 'active', true);
  $(`item-${p.id}`)?.scrollIntoView({ block: 'nearest' });

  if (!fly) return;
  const target = L.latLng(p.lat, p.lon);
  if (map.getZoom() === 18 && map.getCenter().distanceTo(target) < 0.5) return p.marker.openPopup();
  map.once('moveend', () => p.marker.openPopup());
  map.flyTo(target, 18, { duration: 0.8 });
}

function remove(id) {
  const i = photos.findIndex(p => p.id === +id);
  if (i < 0) return;
  URL.revokeObjectURL(photos[i].url);
  URL.revokeObjectURL(photos[i].thumb);
  knownKeys.delete(photos[i].key);
  markers.removeLayer(photos[i].marker);
  if (activeId === photos[i].id) activeId = null;
  photos.splice(i, 1);
  render();
}

function copyCoords(id, button) {
  const p = byId(id);
  navigator.clipboard?.writeText(fmtCoords(p)).then(() => {
    const label = button.textContent;
    button.textContent = 'Copiado';
    setTimeout(() => { button.textContent = label; }, 1500);
  });
}

/* ---------- Visor de foto ---------- */
const viewer = $('viewer'), vImg = $('v-img'), stage = $('stage');
let vi = 0, zoom = 1, panX = 0, panY = 0, dragFrom = null;

function openViewer(id) {
  vi = visible.findIndex(p => p.id === +id);
  if (vi < 0) return;
  showViewer();
  viewer.showModal();
}

function showViewer() {
  const p = visible[vi];
  vImg.src = p.url;
  $('v-title').textContent = p.name;
  $('v-time').textContent = fmtTime(p);
  $('v-coords').textContent = fmtCoords(p, 5);
  $('v-pos').textContent = `${vi + 1} de ${visible.length}`;
  $('v-prev').disabled = vi === 0;
  $('v-next').disabled = vi === visible.length - 1;
  setZoom(1, true);
}

function stepViewer(d) {
  if (visible[vi + d]) { vi += d; showViewer(); }
}

function setZoom(z, reset = false) {
  zoom = Math.min(8, Math.max(0.5, z));
  if (reset || zoom <= 1) panX = panY = 0;
  vImg.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  $('v-zoom').textContent = `${Math.round(zoom * 100)}%`;
}

$('v-in').onclick = () => setZoom(zoom * 1.5);
$('v-out').onclick = () => setZoom(zoom / 1.5);
$('v-fit').onclick = () => setZoom(1, true);
$('v-prev').onclick = () => stepViewer(-1);
$('v-next').onclick = () => stepViewer(1);
$('v-close').onclick = () => viewer.close();
vImg.ondblclick = () => setZoom(zoom === 1 ? 2.5 : 1, true);
stage.addEventListener('wheel', e => { e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });
stage.onpointerdown = e => { if (zoom > 1) { dragFrom = [e.clientX - panX, e.clientY - panY]; stage.setPointerCapture(e.pointerId); } };
stage.onpointermove = e => { if (dragFrom) { panX = e.clientX - dragFrom[0]; panY = e.clientY - dragFrom[1]; setZoom(zoom); } };
stage.onpointerup = () => { dragFrom = null; };
viewer.addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft') stepViewer(-1);
  if (e.key === 'ArrowRight') stepViewer(1);
});
viewer.addEventListener('close', () => { if (visible[vi]) select(visible[vi].id); });

/* ---------- Exportación ---------- */
const stamp = () => new Date().toISOString().slice(0, 10);

function exportGeoJSON() {
  const features = photos.map(p => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    properties: { nombre: p.name, fecha: p.day, azimuth: p.azimuth },
  }));
  download(`fotos_${stamp()}.geojson`, JSON.stringify({ type: 'FeatureCollection', features }, null, 2), 'application/json');
}

// Cada foto es un bloque (círculo, diámetro, triángulo de azimut y textos) insertado en coordenadas UTM.
function buildDxf(list, utm) {
  const LAYER = '0_FOTO_CAMARA', R = 0.5, EXT = 1.15;
  const n = v => v.toFixed(4);
  const pt = (code, x, y) => [[code, n(x)], [code + 10, n(y)], [code + 20, '0.0']];
  const rec = (...kv) => kv.map(([c, v]) => `${c}\n${v}`).join('\n');
  const style = [[8, LAYER], [62, 1]];
  const blocks = [], inserts = [];

  list.forEach((p, i) => {
    const name = `FOTO_${i}`;
    const [x, y] = proj4('WGS84', utm, [p.lon, p.lat]);
    const parts = p.name.replace(/\.[^/.]+$/, '').split('_');
    const date = shortDate(p);
    const label = parts[0].toUpperCase() + (date ? `_${date}` : '');
    const num = parts.length > 1 ? parts[parts.length - 1] : parts[0];

    const az = (p.azimuth ?? 0) * Math.PI / 180;
    const ux = Math.sin(az), uy = Math.cos(az);   // dirección de la foto
    const px = -uy, py = ux;                      // perpendicular
    const a = [R * EXT * px, R * EXT * py], b = [-a[0], -a[1]];
    const tip = [R * 2.1 * ux, R * 2.1 * uy];
    const wing = s => [s * 0.35 * R * px + 1.3 * R * ux, s * 0.35 * R * py + 1.3 * R * uy];
    const [wl, wr] = [wing(1), wing(-1)];

    let rot = Math.atan2(py, px) * 180 / Math.PI;
    if (rot > 90) rot -= 180;
    if (rot < -90) rot += 180;
    const text = (at, h, value) => rec([0, 'TEXT'], ...style, ...pt(10, ...at), [40, h], [1, value], [50, rot.toFixed(2)], [72, 1], ...pt(11, ...at), [73, 2]);

    blocks.push(
      rec([0, 'BLOCK'], [2, name], [70, 0], ...pt(10, 0, 0)),
      rec([0, 'CIRCLE'], ...style, ...pt(10, 0, 0), [40, n(R)]),
      rec([0, 'LINE'], ...style, ...pt(10, ...a), ...pt(11, ...b)),
      rec([0, 'LINE'], ...style, ...pt(10, ...b), ...pt(11, ...tip)),
      rec([0, 'LINE'], ...style, ...pt(10, ...tip), ...pt(11, ...a)),
      rec([0, 'SOLID'], ...style, ...pt(10, ...tip), ...pt(11, ...wl), ...pt(12, ...wr), ...pt(13, ...wr)),
      text([0.5 * R * ux, 0.5 * R * uy], 0.11, num),
      text([-0.5 * R * ux, -0.5 * R * uy], label.length > 4 ? 0.085 : 0.11, label),
      '0\nENDBLK',
    );
    inserts.push(rec([0, 'INSERT'], [8, LAYER], [2, name], ...pt(10, x, y)));
  });

  return [
    '0\nSECTION\n2\nHEADER\n0\nENDSEC',
    '0\nSECTION\n2\nTABLES\n0\nENDSEC',
    ['0\nSECTION\n2\nBLOCKS', ...blocks, '0\nENDSEC'].join('\n'),
    ['0\nSECTION\n2\nENTITIES', ...inserts, '0\nENDSEC'].join('\n'),
    '0\nEOF',
  ].join('\n');
}

function exportDXF() {
  // La zona UTM se fija con la primera foto; todas se proyectan en ella
  const { lat, lon } = photos[0];
  const zone = Math.floor((lon + 180) / 6) + 1;
  const hemisphere = lat >= 0 ? 'N' : 'S';
  const utm = `+proj=utm +zone=${zone} ${lat >= 0 ? '' : '+south '}+datum=WGS84 +units=m +no_defs`;
  download(`fotos_UTM${zone}${hemisphere}_${stamp()}.dxf`, buildDxf(photos, utm), 'application/dxf');
}

/* ---------- Eventos ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return e.target.closest('.item') && select(e.target.closest('.item').dataset.id);
  const { act, id, day } = el.dataset;
  ({
    open: () => openViewer(id),
    delete: () => remove(id),
    copy: () => copyCoords(id, el),
    fold: () => toggle(collapsedDays, day),
    hide: () => toggle(hiddenDays, day),
  })[act]();
});

$('list').addEventListener('mouseover', e => setHover(e.target.closest('.item')?.dataset.id ? +e.target.closest('.item').dataset.id : null));
$('list').addEventListener('mouseleave', () => setHover(null));

$('add-files').onclick = () => $('in-files').click();
$('add-folder').onclick = () => $('in-folder').click();
for (const input of [$('in-files'), $('in-folder')]) {
  input.onchange = () => { addFiles(input.files); input.value = ''; };
}

let searchTimer;
$('search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(render, 150); };
$('sort').onchange = render;
$('export-geojson').onclick = exportGeoJSON;
$('export-dxf').onclick = exportDXF;
$('clear').onclick = () => {
  if (!confirm('¿Vaciar la lista? Las fotos originales no se borran del equipo.')) return;
  photos.forEach(p => { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumb); });
  knownKeys.clear();
  photos.length = 0;
  hiddenDays.clear();
  collapsedDays.clear();
  markers.clearLayers();
  activeId = null;
  setStatus('Lista vaciada.');
  render();
  fitAll();
};

// Arrastrar y soltar sobre toda la ventana
let dragDepth = 0;
const hasFiles = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; $('drop').hidden = false; } });
addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  setStatus('Buscando fotos…');
  addFiles(await filesFromDrop(e.dataTransfer));
});

render();
