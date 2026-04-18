/* ============================================================
   app.js — PhotoGlobe PWA
   ES module; imported by index.html as type="module".
   Storage is handled entirely by db.js (IndexedDB).
   ============================================================ */

import * as db from './db.js';

(async () => {
  'use strict';

  // ── Service worker ────────────────────────────────────────────────────────
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(console.error);
  }

  // ── State ─────────────────────────────────────────────────────────────────
  let pins          = [];
  let markers       = {};
  let selectedPin   = null;
  let currentPhotos = [];       // photo metadata for the open pin (no blobs)
  let blobURLs      = {};       // { photo_id → objectURL } — revoked on panel close
  let lbIndex       = 0;
  let pendingLatLng = null;
  let nameTimer     = null;
  let searchMarker  = null;

  // ── Map ───────────────────────────────────────────────────────────────────
  const map = L.map('map', {
    center: [20, 0],
    zoom: 3,
    zoomControl: false,
    maxZoom: 21,
  });

  L.control.zoom({ position: 'bottomleft' }).addTo(map);

  const layers = {
    street: L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
      {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
        subdomains: 'abcd',
        maxNativeZoom: 19,
        maxZoom: 21,
      }
    ),
    satellite: L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: '&copy; Esri, Maxar, GeoEye, Earthstar Geographics',
        maxNativeZoom: 17,
        maxZoom: 21,
      }
    ),
    hybridBase: L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: '&copy; Esri', maxNativeZoom: 17, maxZoom: 21 }
    ),
    hybridLabels: L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}{r}.png',
      { attribution: '&copy; CartoDB', subdomains: 'abcd', maxNativeZoom: 19, maxZoom: 21, opacity: 0.85 }
    ),
  };

  let activeLayerKey = 'street';
  layers.street.addTo(map);

  document.querySelectorAll('.layer-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.layer;
      if (key === activeLayerKey) return;
      if (activeLayerKey === 'hybrid') {
        map.removeLayer(layers.hybridBase);
        map.removeLayer(layers.hybridLabels);
      } else {
        map.removeLayer(layers[activeLayerKey]);
      }
      if (key === 'hybrid') {
        layers.hybridBase.addTo(map);
        layers.hybridLabels.addTo(map);
      } else {
        layers[key].addTo(map);
      }
      activeLayerKey = key;
      document.querySelectorAll('.layer-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  // ── Marker icon ───────────────────────────────────────────────────────────
  function makeIcon(selected = false) {
    const color = selected ? '#ab47bc' : '#e91e63';
    const glow  = selected ? '0 0 0 3px rgba(171,71,188,0.4)' : '0 3px 10px rgba(0,0,0,0.45)';
    return L.divIcon({
      className: '',
      html: `<div style="width:26px;height:26px;background:${color};border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:2.5px solid #fff;box-shadow:${glow};"></div>`,
      iconSize: [26, 26], iconAnchor: [13, 26], popupAnchor: [0, -28],
    });
  }

  // ── Load existing pins ────────────────────────────────────────────────────
  async function loadPins() {
    pins = await db.getPins();
    pins.forEach(addMarker);
    if (pins.length === 1) {
      map.setView([pins[0].lat, pins[0].lng], 10, { animate: false });
    } else if (pins.length > 1) {
      const group = L.featureGroup(pins.map((p) => L.marker([p.lat, p.lng])));
      map.fitBounds(group.getBounds().pad(0.3), { animate: false });
    }
  }

  function addMarker(pin) {
    const m = L.marker([pin.lat, pin.lng], { icon: makeIcon(false), title: pin.name });
    m.on('click', (e) => { L.DomEvent.stopPropagation(e); openPanel(pin); });
    m.addTo(map);
    markers[pin.id] = m;
  }

  // ── Context menu (right-click on desktop / long-press on mobile) ──────────
  const ctxMenu = document.getElementById('context-menu');

  map.on('contextmenu', (e) => {
    pendingLatLng = e.latlng;
    ctxMenu.style.left = e.originalEvent.clientX + 'px';
    ctxMenu.style.top  = e.originalEvent.clientY + 'px';
    ctxMenu.classList.add('open');
  });

  function hideCtx() { ctxMenu.classList.remove('open'); }
  document.addEventListener('click', (e) => { if (!ctxMenu.contains(e.target)) hideCtx(); });

  document.getElementById('ctx-drop-pin').addEventListener('click', () => {
    hideCtx();
    showPinDialog(pendingLatLng);
  });

  // ── Pin-name dialog ───────────────────────────────────────────────────────
  const pinDialog       = document.getElementById('pin-dialog');
  const pinDialogInput  = document.getElementById('pin-dialog-input');
  const pinDialogCoords = document.getElementById('pin-dialog-coords');

  function showPinDialog(latlng) {
    pendingLatLng = latlng;
    pinDialogInput.value = '';
    pinDialogCoords.textContent = `${latlng.lat.toFixed(5)}°N,  ${latlng.lng.toFixed(5)}°E`;
    pinDialog.classList.add('open');
    setTimeout(() => pinDialogInput.focus(), 80);
  }

  function hidePinDialog() {
    pinDialog.classList.remove('open');
    pinDialogInput.value = '';
  }

  document.getElementById('pin-dialog-cancel').addEventListener('click', hidePinDialog);
  document.getElementById('pin-dialog-overlay').addEventListener('click', hidePinDialog);
  document.getElementById('pin-dialog-confirm').addEventListener('click', doDropPin);
  pinDialogInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter')  doDropPin();
    if (e.key === 'Escape') hidePinDialog();
  });

  async function doDropPin() {
    if (!pendingLatLng) return;
    const name = pinDialogInput.value.trim()
      || `${pendingLatLng.lat.toFixed(3)}, ${pendingLatLng.lng.toFixed(3)}`;
    const pin = await db.savePin({ name, lat: pendingLatLng.lat, lng: pendingLatLng.lng });
    pins.push(pin);
    addMarker(pin);
    hidePinDialog();
    clearSearchMarker();
    openPanel(pin);
    pendingLatLng = null;
  }

  // ── Search result marker ──────────────────────────────────────────────────
  function showSearchMarker(lat, lng) {
    clearSearchMarker();
    searchMarker = L.marker([lat, lng], {
      icon: L.divIcon({
        className: 'sm-icon',
        html: `<div class="sm-ring"></div>
               <div class="sm-dot"></div>
               <button class="sm-dismiss" title="Dismiss">&#x2715;</button>`,
        iconSize: [20, 20], iconAnchor: [10, 10],
      }),
      interactive: false,
      zIndexOffset: 400,
    }).addTo(map);
  }

  function clearSearchMarker() {
    if (searchMarker) { map.removeLayer(searchMarker); searchMarker = null; }
  }

  document.getElementById('map').addEventListener('click', (e) => {
    if (e.target.closest('.sm-dismiss')) clearSearchMarker();
  });

  // ── Pin panel ─────────────────────────────────────────────────────────────
  const pinPanel     = document.getElementById('pin-panel');
  const pinNameInput = document.getElementById('pin-name-input');
  const panelCoords  = document.getElementById('panel-coords');
  const photoGrid    = document.getElementById('photo-grid');
  const photoCount   = document.getElementById('photo-count');

  async function openPanel(pin) {
    selectedPin = pin;
    revokeBlobURLs();
    Object.entries(markers).forEach(([id, m]) => m.setIcon(makeIcon(Number(id) === pin.id)));
    pinNameInput.value      = pin.name;
    panelCoords.textContent = `${pin.lat.toFixed(5)}°  ${pin.lng.toFixed(5)}°`;
    pinPanel.classList.add('open');
    await refreshPhotos();
  }

  function closePanel() {
    pinPanel.classList.remove('open');
    revokeBlobURLs();
    Object.values(markers).forEach((m) => m.setIcon(makeIcon(false)));
    selectedPin = null; currentPhotos = [];
    photoGrid.innerHTML = ''; photoCount.textContent = '';
  }

  document.getElementById('close-panel-btn').addEventListener('click', closePanel);

  map.on('click', () => { if (selectedPin) closePanel(); hideSearch(); hideCtx(); });

  pinNameInput.addEventListener('input', () => {
    clearTimeout(nameTimer);
    nameTimer = setTimeout(async () => {
      if (!selectedPin) return;
      const newName = pinNameInput.value.trim();
      if (!newName || newName === selectedPin.name) return;
      const updated = await db.updatePin({ id: selectedPin.id, name: newName });
      selectedPin = updated;
      const idx = pins.findIndex((p) => p.id === updated.id);
      if (idx !== -1) pins[idx] = updated;
    }, 650);
  });

  document.getElementById('delete-pin-btn').addEventListener('click', async () => {
    if (!selectedPin) return;
    if (!confirm(`Delete "${selectedPin.name}" and all its photos?`)) return;
    await db.deletePin({ id: selectedPin.id });
    if (markers[selectedPin.id]) { map.removeLayer(markers[selectedPin.id]); delete markers[selectedPin.id]; }
    pins = pins.filter((p) => p.id !== selectedPin.id);
    closePanel();
  });

  // ── Photos ────────────────────────────────────────────────────────────────
  function revokeBlobURLs() {
    Object.values(blobURLs).forEach((url) => URL.revokeObjectURL(url));
    blobURLs = {};
  }

  async function getBlobURL(photo) {
    if (blobURLs[photo.id]) return blobURLs[photo.id];
    const blob = await db.getPhotoBlob(photo.id);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    blobURLs[photo.id] = url;
    return url;
  }

  async function refreshPhotos() {
    if (!selectedPin) return;
    currentPhotos = await db.getPhotos({ pinId: selectedPin.id });
    await renderGrid();
  }

  async function renderGrid() {
    photoGrid.innerHTML = '';
    if (currentPhotos.length === 0) {
      photoCount.textContent = 'No photos yet';
      const empty = document.createElement('div');
      empty.className = 'no-photos';
      empty.innerHTML = '<strong>&#128247;</strong>Tap the button above to add photos';
      photoGrid.appendChild(empty);
      return;
    }
    photoCount.textContent = `${currentPhotos.length} photo${currentPhotos.length !== 1 ? 's' : ''}`;
    // Load all blob URLs concurrently then append in order
    const urls = await Promise.all(currentPhotos.map((p) => getBlobURL(p)));
    currentPhotos.forEach((photo, idx) => {
      const img = document.createElement('img');
      img.className = 'photo-thumb';
      img.alt = photo.original_name;
      img.title = photo.original_name;
      if (urls[idx]) img.src = urls[idx];
      img.addEventListener('click', () => openLightbox(idx));
      photoGrid.appendChild(img);
    });
  }

  // Photo picker — triggers iOS native sheet (Photos / Camera / Files)
  const photoPicker = document.getElementById('photo-picker');

  document.getElementById('add-photos-btn').addEventListener('click', () => {
    if (!selectedPin) return;
    photoPicker.click();
  });

  photoPicker.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = ''; // reset so same photos can be re-selected later
    if (!files.length || !selectedPin) return;
    const added = await db.addPhotos({ pinId: selectedPin.id, files });
    if (added.length) { currentPhotos = [...currentPhotos, ...added]; await renderGrid(); }
  });

  // ── Lightbox ──────────────────────────────────────────────────────────────
  const lightbox   = document.getElementById('lightbox');
  const lbImg      = document.getElementById('lightbox-img');
  const lbCounter  = document.getElementById('lb-counter');
  const lbFilename = document.getElementById('lb-filename');

  async function openLightbox(index) {
    lbIndex = index;
    await showLbPhoto();
    lightbox.classList.add('open');
  }

  function closeLightbox() { lightbox.classList.remove('open'); lbImg.src = ''; }

  async function showLbPhoto() {
    const photo = currentPhotos[lbIndex];
    if (!photo) return;
    lbCounter.textContent  = `${lbIndex + 1} / ${currentPhotos.length}`;
    lbFilename.textContent = photo.original_name;
    const url = await getBlobURL(photo);
    if (url) lbImg.src = url;
  }

  document.getElementById('lb-prev').addEventListener('click', async () => {
    lbIndex = (lbIndex - 1 + currentPhotos.length) % currentPhotos.length;
    await showLbPhoto();
  });
  document.getElementById('lb-next').addEventListener('click', async () => {
    lbIndex = (lbIndex + 1) % currentPhotos.length;
    await showLbPhoto();
  });
  document.getElementById('lb-close').addEventListener('click', closeLightbox);
  document.getElementById('lightbox-backdrop').addEventListener('click', closeLightbox);

  document.getElementById('lb-delete').addEventListener('click', async () => {
    const photo = currentPhotos[lbIndex];
    if (!photo) return;
    if (!confirm(`Delete "${photo.original_name}"?`)) return;
    if (blobURLs[photo.id]) { URL.revokeObjectURL(blobURLs[photo.id]); delete blobURLs[photo.id]; }
    await db.deletePhoto({ id: photo.id });
    currentPhotos.splice(lbIndex, 1);
    if (currentPhotos.length === 0) {
      closeLightbox();
    } else {
      lbIndex = Math.min(lbIndex, currentPhotos.length - 1);
      await showLbPhoto();
    }
    await renderGrid();
  });

  document.addEventListener('keydown', (e) => {
    if (lightbox.classList.contains('open')) {
      if (e.key === 'ArrowLeft')  document.getElementById('lb-prev').click();
      if (e.key === 'ArrowRight') document.getElementById('lb-next').click();
      if (e.key === 'Escape')     closeLightbox();
      return;
    }
    if (e.key === 'Escape') { hidePinDialog(); hideCtx(); clearSearchMarker(); }
  });

  // ── Search (Nominatim) ────────────────────────────────────────────────────
  const searchInput   = document.getElementById('search-input');
  const searchResults = document.getElementById('search-results');
  let   searchTimer   = null;

  document.getElementById('search-btn').addEventListener('click', doSearch);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter')  doSearch();
    if (e.key === 'Escape') hideSearch();
  });
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    if (searchInput.value.trim().length < 2) { hideSearch(); return; }
    searchTimer = setTimeout(doSearch, 420);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#search-container')) hideSearch();
  });

  function hideSearch() { searchResults.classList.remove('open'); searchResults.innerHTML = ''; }

  async function doSearch() {
    const q = searchInput.value.trim();
    if (!q) return;
    searchResults.innerHTML = '<div class="sr-item sr-empty">Searching…</div>';
    searchResults.classList.add('open');
    try {
      const b    = map.getBounds();
      const vbox = `${b.getWest()},${b.getNorth()},${b.getEast()},${b.getSouth()}`;
      const res  = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=6&addressdetails=1&viewbox=${vbox}`,
        { headers: { 'Accept-Language': 'en-US,en' } }
      );
      const data = await res.json();
      searchResults.innerHTML = '';
      if (!data.length) {
        searchResults.innerHTML = '<div class="sr-item sr-empty">No results found</div>';
        return;
      }
      data.forEach((r) => {
        const parts = r.display_name.split(', ');
        const name  = parts[0];
        const sub   = parts.slice(1).join(', ');
        const item  = document.createElement('div');
        item.className = 'sr-item';
        item.innerHTML = `<div class="sr-name">${esc(name)}</div><div class="sr-sub">${esc(sub)}</div>`;
        item.addEventListener('click', () => {
          const bb  = r.boundingbox;
          const lat = parseFloat(r.lat);
          const lon = parseFloat(r.lon);
          if (bb) {
            map.fitBounds(
              [[parseFloat(bb[0]), parseFloat(bb[2])], [parseFloat(bb[1]), parseFloat(bb[3])]],
              { animate: true, maxZoom: 19 }
            );
          } else {
            map.setView([lat, lon], 17, { animate: true });
          }
          showSearchMarker(lat, lon);
          searchInput.value = name;
          hideSearch();
        });
        searchResults.appendChild(item);
      });
    } catch {
      searchResults.innerHTML = '<div class="sr-item sr-empty">Search unavailable — check your connection</div>';
    }
  }

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ── Map hint ──────────────────────────────────────────────────────────────
  const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  const hint = Object.assign(document.createElement('div'), {
    id:          'map-hint',
    textContent: isMobile ? 'Long-press the map to drop a pin' : 'Right-click the map to drop a pin',
  });
  document.getElementById('app').appendChild(hint);
  setTimeout(() => { hint.style.opacity = '0'; }, 5500);

  // ── Boot ──────────────────────────────────────────────────────────────────
  await loadPins();

})();
