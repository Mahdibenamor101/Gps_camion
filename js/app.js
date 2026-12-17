/* GPS Camion: truck navigation PWA (Leaflet + Valhalla truck routing + Photon search). */
(() => {
  'use strict';

  const VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';
  const PHOTON_URL = 'https://photon.komoot.io/api/';

  const PRESETS = {
    semi:   { height: 4.0,  width: 2.55, length: 16.5, weight: 40,  axle_load: 11.5, axle_count: 5 },
    rigid:  { height: 3.8,  width: 2.55, length: 12,   weight: 19,  axle_load: 10,   axle_count: 2 },
    medium: { height: 3.5,  width: 2.5,  length: 9,    weight: 12,  axle_load: 8,    axle_count: 2 },
    van:    { height: 2.8,  width: 2.1,  length: 6.5,  weight: 3.5, axle_load: 2,    axle_count: 2 },
  };

  // ---------- Persistent settings ----------
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem('gpscamion.' + key); return v === null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(key, value) { try { localStorage.setItem('gpscamion.' + key, JSON.stringify(value)); } catch { /* ignore */ } },
  };

  const state = {
    lang: store.get('lang', (navigator.language || 'fr').startsWith('en') ? 'en' : 'fr'),
    truck: Object.assign({}, PRESETS.semi, { hazmat: false, avoidTolls: false, avoidHighways: false, avoidFerries: false }, store.get('truck', {})),
    voiceOn: store.get('voiceOn', true),
    night: store.get('night', false),
    breakMinutes: store.get('breakMinutes', 270), // EU rule: 4h30 driving, then 45 min break
    position: null,       // {lat, lon, heading, speed, accuracy}
    origin: null,         // manual start point [lat, lon] when no GPS
    destination: null,    // {lat, lon, name}
    routes: [],
    selected: 0,
    follow: true,
    nav: null,
    sim: null,
    drive: Object.assign({ seconds: 0, stopped: 0, last: 0, warned: false, alarmed: false }, store.get('drive', {})),
  };

  const $ = (id) => document.getElementById(id);

  // Native plugins when running inside the Android app (Capacitor); browser APIs otherwise.
  const Cap = window.Capacitor;
  const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  const nativePlugin = (name) => {
    if (!isNative) return null;
    return (Cap.Plugins && Cap.Plugins[name]) || (Cap.registerPlugin ? Cap.registerPlugin(name) : null);
  };
  const NativeTTS = nativePlugin('TextToSpeech');
  const NativeKeepAwake = nativePlugin('KeepAwake');
  const hasSpeech = !!NativeTTS || 'speechSynthesis' in window;
  const stopSpeech = () => {
    if (NativeTTS) NativeTTS.stop().catch(() => {});
    else if ('speechSynthesis' in window) speechSynthesis.cancel();
  };
  const t = (key) => I18N[state.lang][key] ?? I18N.fr[key] ?? key;

  // ---------- Map ----------
  const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([36.8, 10.18], 7);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  const routeLayer = L.layerGroup().addTo(map);
  let truckMarker = null;
  let destMarker = null;
  let originMarker = null;

  const truckIcon = L.divIcon({
    className: 'truck-marker',
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    html: `<div class="arrow"><svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="19" fill="#fff" stroke="none"/>
      <path d="M22 7 L33 33 L22 27 L11 33 Z" fill="#1f6fd1" stroke="#0b3d7a" stroke-width="1.5"/></svg></div>`,
  });
  const destIcon = L.divIcon({
    className: 'dest-marker', iconSize: [34, 44], iconAnchor: [17, 42],
    html: `<svg viewBox="0 0 34 44"><path d="M17 1C8.2 1 1 8 1 16.6 1 28 17 43 17 43s16-15 16-26.4C33 8 25.8 1 17 1z" fill="#c0392b" stroke="#7a1d12" stroke-width="1.5"/><circle cx="17" cy="16.5" r="6" fill="#fff" stroke="none"/></svg>`,
  });
  const originIcon = L.divIcon({
    className: 'dest-marker', iconSize: [34, 44], iconAnchor: [17, 42],
    html: `<svg viewBox="0 0 34 44"><path d="M17 1C8.2 1 1 8 1 16.6 1 28 17 43 17 43s16-15 16-26.4C33 8 25.8 1 17 1z" fill="#1f7a4d" stroke="#0e4229" stroke-width="1.5"/><circle cx="17" cy="16.5" r="6" fill="#fff" stroke="none"/></svg>`,
  });

  map.on('dragstart', () => { if (state.nav) state.follow = false; });

  // Long-press / right-click / tap on the map: choose destination or start point.
  const openPointPopup = (e) => {
    if (state.nav) return;
    const ll = e.latlng;
    const html = `<div class="pt-pop">
      <button class="btn primary" data-act="dest" style="width:100%;margin-bottom:6px">${t('goHere')}</button>
      <button class="btn secondary" data-act="origin" style="width:100%">${t('startHere')}</button></div>`;
    const pop = L.popup({ closeButton: false, minWidth: 160 }).setLatLng(ll).setContent(html).openOn(map);
    const el = pop.getElement();
    el.querySelector('[data-act=dest]').onclick = () => { map.closePopup(); setDestination({ lat: ll.lat, lon: ll.lng, name: `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}` }); };
    el.querySelector('[data-act=origin]').onclick = () => { map.closePopup(); setOrigin([ll.lat, ll.lng]); };
  };
  map.on('contextmenu', openPointPopup);
  map.on('click', (e) => { if (!$('searchResults').classList.contains('hidden')) { hideResults(); return; } openPointPopup(e); });

  // ---------- UI helpers ----------
  let toastTimer = null;
  function toast(msg, ms = 3000) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function applyLanguage() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    $('langSelect').value = state.lang;
    updateTruckBadge();
  }

  function updateTruckBadge() {
    $('truckBadge').textContent = '🚚 ' + I18N[state.lang].truckSummary(state.truck);
  }

  function applyNight() {
    document.body.classList.toggle('night', state.night);
    $('btnNight').classList.toggle('active', state.night);
    document.querySelector('meta[name=theme-color]').content = state.night ? '#0f1720' : '#17324d';
  }

  function applyVoice() {
    $('btnVoice').classList.toggle('off', !state.voiceOn);
  }

  // ---------- Truck profile drawer ----------
  const form = $('truckForm');
  function fillForm() {
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.type === 'checkbox') el.checked = !!state.truck[el.name];
      else el.value = state.truck[el.name];
    }
    $('breakInput').value = state.breakMinutes;
  }
  function readForm() {
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.type === 'checkbox') state.truck[el.name] = el.checked;
      else if (el.value !== '' && !Number.isNaN(Number(el.value))) state.truck[el.name] = Number(el.value);
    }
    store.set('truck', state.truck);
    updateTruckBadge();
  }
  form.addEventListener('change', readForm);
  document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    Object.assign(state.truck, PRESETS[b.dataset.preset]);
    store.set('truck', state.truck);
    fillForm();
    updateTruckBadge();
  }));
  $('btnMenu').onclick = () => { fillForm(); $('drawer').classList.remove('hidden'); };
  const closeDrawer = () => {
    readForm();
    $('drawer').classList.add('hidden');
    if (state.destination && !state.nav) computeRoutes(); // profile may have changed
  };
  $('btnCloseDrawer').onclick = closeDrawer;
  $('drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });
  $('langSelect').onchange = (e) => { state.lang = e.target.value; store.set('lang', state.lang); applyLanguage(); };
  $('breakInput').onchange = (e) => { const v = Number(e.target.value); if (v >= 30) { state.breakMinutes = v; store.set('breakMinutes', v); } };

  $('btnNight').onclick = () => { state.night = !state.night; store.set('night', state.night); applyNight(); };
  $('btnVoice').onclick = () => {
    state.voiceOn = !state.voiceOn; store.set('voiceOn', state.voiceOn); applyVoice();
    if (!state.voiceOn) stopSpeech();
    toast(t(state.voiceOn ? 'voiceOn' : 'voiceOff'), 1500);
  };
  $('btnLocate').onclick = () => {
    state.follow = true;
    const p = currentLatLng();
    if (p) map.setView(p, Math.max(map.getZoom(), 16));
    else startGps();
  };

  // ---------- Search (Photon) ----------
  let searchTimer = null;
  let searchAbort = null;
  const input = $('searchInput');
  input.addEventListener('input', () => {
    $('btnClearSearch').classList.toggle('hidden', !input.value);
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (q.length < 3) { hideResults(); return; }
    searchTimer = setTimeout(() => search(q), 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('searchResults').querySelector('li'); if (first) first.click(); }
  });
  $('btnClearSearch').onclick = () => { input.value = ''; $('btnClearSearch').classList.add('hidden'); hideResults(); };

  function hideResults() { $('searchResults').classList.add('hidden'); }

  async function search(q) {
    if (searchAbort) searchAbort.abort();
    searchAbort = new AbortController();
    const params = new URLSearchParams({ q, limit: '7' });
    if (state.lang === 'fr' || state.lang === 'en') params.set('lang', state.lang);
    const c = currentLatLng() || [map.getCenter().lat, map.getCenter().lng];
    params.set('lat', c[0].toFixed(4));
    params.set('lon', c[1].toFixed(4));
    try {
      const res = await fetch(`${PHOTON_URL}?${params}`, { signal: searchAbort.signal });
      const data = await res.json();
      renderResults(data.features || []);
    } catch (err) {
      if (err.name !== 'AbortError') toast(t('netError'));
    }
  }

  function renderResults(features) {
    const ul = $('searchResults');
    ul.innerHTML = '';
    for (const f of features) {
      const p = f.properties || {};
      const [lon, lat] = f.geometry.coordinates;
      const title = p.name || [p.street, p.housenumber].filter(Boolean).join(' ') || p.city || '?';
      const sub = [p.name && p.street ? [p.street, p.housenumber].filter(Boolean).join(' ') : null, p.postcode, p.city || p.county, p.state, p.country]
        .filter((x, i, arr) => x && x !== title && arr.indexOf(x) === i).join(', ');
      const li = document.createElement('li');
      li.innerHTML = `<div class="r-name"></div><div class="r-sub"></div>`;
      li.firstChild.textContent = title;
      li.lastChild.textContent = sub;
      li.onclick = () => {
        hideResults();
        input.value = title;
        input.blur();
        setDestination({ lat, lon, name: title });
      };
      ul.appendChild(li);
    }
    ul.classList.toggle('hidden', features.length === 0);
  }

  // ---------- GPS ----------
  let watchId = null;
  function startGps() {
    if (!('geolocation' in navigator)) { toast(t('noGps'), 5000); return; }
    if (watchId !== null) return;
    let first = true;
    watchId = navigator.geolocation.watchPosition((pos) => {
      if (state.sim) return; // ignore real GPS while simulating
      const c = pos.coords;
      const fix = { lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, speed: c.speed, heading: c.heading, ts: pos.timestamp };
      onPosition(fix);
      if (first) { first = false; if (!state.nav && !state.destination) map.setView([fix.lat, fix.lon], 15); }
    }, (err) => {
      watchId = null;
      toast(err.code === err.PERMISSION_DENIED ? t('gpsDenied') : t('noGps'), 5000);
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  }

  function currentLatLng() {
    if (state.position) return [state.position.lat, state.position.lon];
    return null;
  }

  let lastFix = null;
  function onPosition(fix) {
    // Derive speed / heading when the device does not report them.
    if (lastFix && fix.ts > lastFix.ts) {
      const d = Geo.distance([lastFix.lat, lastFix.lon], [fix.lat, fix.lon]);
      const dt = (fix.ts - lastFix.ts) / 1000;
      if (fix.speed == null || Number.isNaN(fix.speed)) fix.speed = d / dt;
      if ((fix.heading == null || Number.isNaN(fix.heading)) && d > 3) fix.heading = Geo.bearing([lastFix.lat, lastFix.lon], [fix.lat, fix.lon]);
    }
    if ((fix.heading == null || Number.isNaN(fix.heading)) && state.position) fix.heading = state.position.heading;
    lastFix = fix;
    state.position = fix;

    const ll = [fix.lat, fix.lon];
    if (!truckMarker) truckMarker = L.marker(ll, { icon: truckIcon, interactive: false, zIndexOffset: 1000 }).addTo(map);
    else truckMarker.setLatLng(ll);
    const arrow = truckMarker.getElement() && truckMarker.getElement().querySelector('.arrow');
    if (arrow) arrow.style.transform = `rotate(${fix.heading || 0}deg)`;

    $('speedVal').textContent = Math.round((fix.speed || 0) * 3.6);
    updateDriveTimer(fix);
    if (state.nav) navigationTick(fix);
  }

  // ---------- Driving time (EU 561/2006 style reminder) ----------
  function updateDriveTimer(fix) {
    const d = state.drive;
    const now = fix.ts || Date.now();
    if (d.last && now > d.last) {
      const dt = Math.min(10, (now - d.last) / 1000) * (state.sim ? state.sim.factor : 1);
      if ((fix.speed || 0) > 2) { d.seconds += dt; d.stopped = 0; }
      else {
        d.stopped += dt;
        if (d.stopped >= 45 * 60 && d.seconds > 0) { d.seconds = 0; d.warned = d.alarmed = false; }
      }
    }
    d.last = now;
    renderDriveTimer();
    const limit = state.breakMinutes * 60;
    if (!d.warned && d.seconds >= limit - 15 * 60) { d.warned = true; speak(t('breakSoon'), true); toast(t('breakSoon'), 6000); }
    if (!d.alarmed && d.seconds >= limit) { d.alarmed = true; speak(t('breakNow'), true); toast(t('breakNow'), 10000); }
    store.set('drive', d);
  }
  function renderDriveTimer() {
    const d = state.drive;
    const mins = Math.floor(d.seconds / 60);
    $('driveTimeVal').textContent = `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
    const limit = state.breakMinutes * 60;
    $('driveTimer').classList.toggle('warn', d.seconds >= limit - 15 * 60 && d.seconds < limit);
    $('driveTimer').classList.toggle('alarm', d.seconds >= limit);
  }
  $('driveTimer').onclick = () => {
    if (confirm(t('breakTaken') + ' ?')) {
      Object.assign(state.drive, { seconds: 0, stopped: 0, warned: false, alarmed: false });
      store.set('drive', state.drive);
      renderDriveTimer();
      toast(t('breakTaken'));
    }
  };

  // ---------- Origin / destination ----------
  function setOrigin(ll) {
    state.origin = ll;
    if (originMarker) originMarker.setLatLng(ll); else originMarker = L.marker(ll, { icon: originIcon }).addTo(map);
    if (state.destination) computeRoutes();
  }

  function setDestination(dest) {
    state.destination = dest;
    const ll = [dest.lat, dest.lon];
    if (destMarker) destMarker.setLatLng(ll); else destMarker = L.marker(ll, { icon: destIcon }).addTo(map);
    computeRoutes();
  }

  function clearRoute() {
    state.destination = null;
    state.routes = [];
    routeLayer.clearLayers();
    if (destMarker) { map.removeLayer(destMarker); destMarker = null; }
    if (originMarker) { map.removeLayer(originMarker); originMarker = null; }
    state.origin = null;
    $('routePanel').classList.add('hidden');
    input.value = '';
    $('btnClearSearch').classList.add('hidden');
  }
  $('btnCancelRoute').onclick = clearRoute;

  // ---------- Routing (Valhalla truck costing) ----------
  function buildRequest(from, heading, alternates) {
    const tr = state.truck;
    const loc0 = { lat: from[0], lon: from[1], type: 'break' };
    if (heading != null && !Number.isNaN(heading)) { loc0.heading = Math.round(heading); loc0.heading_tolerance = 60; }
    return {
      locations: [loc0, { lat: state.destination.lat, lon: state.destination.lon, type: 'break' }],
      costing: 'truck',
      costing_options: {
        truck: {
          height: tr.height, width: tr.width, length: tr.length, weight: tr.weight,
          axle_load: tr.axle_load, axle_count: tr.axle_count, hazmat: !!tr.hazmat,
          use_tolls: tr.avoidTolls ? 0 : 0.5,
          use_highways: tr.avoidHighways ? 0 : 1,
          use_ferry: tr.avoidFerries ? 0 : 0.5,
        },
      },
      units: 'kilometers',
      language: VALHALLA_LANG[state.lang],
      directions_options: { units: 'kilometers', language: VALHALLA_LANG[state.lang] },
      alternates: alternates ? 2 : 0,
    };
  }

  async function fetchRoutes(from, heading, alternates) {
    const res = await fetch(VALHALLA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildRequest(from, heading, alternates)),
    });
    const data = await res.json();
    if (!res.ok || !data.trip) throw Object.assign(new Error(data.error || 'route'), { routing: true });
    return [data.trip, ...((data.alternates || []).map((a) => a.trip))].map(parseTrip);
  }

  function parseTrip(trip) {
    const coords = [];
    const maneuvers = [];
    for (const leg of trip.legs) {
      const shape = Geo.decodePolyline(leg.shape);
      const offset = coords.length ? coords.length - 1 : 0;
      if (coords.length) shape.shift();
      coords.push(...shape);
      for (const m of leg.maneuvers) maneuvers.push(Object.assign({}, m, { begin: m.begin_shape_index + offset }));
    }
    const cum = Geo.cumulative(coords);
    let tAcc = 0;
    for (const m of maneuvers) { m.startDist = cum[m.begin]; m.startTime = tAcc; tAcc += m.time; m.lenM = m.length * 1000; }
    return { coords, cum, maneuvers, summary: trip.summary, total: cum[cum.length - 1], time: trip.summary.time };
  }

  let routeReq = 0;
  async function computeRoutes() {
    const from = state.origin || currentLatLng();
    if (!from) { toast(t('needStart'), 4000); startGps(); return; }
    const req = ++routeReq;
    toast(t('computing'), 15000);
    try {
      const routes = await fetchRoutes(from, state.origin ? null : state.position && state.position.heading, true);
      if (req !== routeReq) return;
      $('toast').classList.add('hidden');
      state.routes = routes;
      state.selected = 0;
      drawRoutes();
      renderRoutePanel();
      const b = L.latLngBounds(routes[0].coords);
      routes.slice(1).forEach((r) => b.extend(L.latLngBounds(r.coords)));
      map.fitBounds(b, { paddingTopLeft: [30, 120], paddingBottomRight: [30, 240] });
    } catch (err) {
      if (req !== routeReq) return;
      toast(err.routing ? `${t('routeError')} ${err.message}` : t('netError'), 6000);
    }
  }

  function drawRoutes() {
    routeLayer.clearLayers();
    const css = getComputedStyle(document.body);
    const main = css.getPropertyValue('--route').trim();
    const alt = css.getPropertyValue('--route-alt').trim();
    state.routes.forEach((r, i) => {
      if (i === state.selected) return;
      const line = L.polyline(r.coords, { color: alt, weight: 7, opacity: 0.9 }).addTo(routeLayer);
      line.on('click', (e) => { L.DomEvent.stop(e); selectRoute(i); });
    });
    const r = state.routes[state.selected];
    if (!r) return;
    L.polyline(r.coords, { color: '#0b2f5c', weight: 11, opacity: 0.9, interactive: false }).addTo(routeLayer);
    L.polyline(r.coords, { color: main, weight: 7, opacity: 1, interactive: false }).addTo(routeLayer);
  }

  function selectRoute(i) {
    state.selected = i;
    drawRoutes();
    renderRoutePanel();
  }

  function renderRoutePanel() {
    const box = $('routeAlts');
    box.innerHTML = '';
    const now = Date.now();
    state.routes.forEach((r, i) => {
      const s = r.summary;
      const div = document.createElement('div');
      div.className = 'alt' + (i === state.selected ? ' selected' : '');
      const tags = [];
      if (s.has_toll) tags.push(`<span class="tag toll">${t('toll')}</span>`);
      if (s.has_ferry) tags.push(`<span class="tag ferry">${t('ferry')}</span>`);
      if (s.has_highway) tags.push(`<span class="tag">${t('highway')}</span>`);
      if (s.has_time_restrictions) tags.push(`<span class="tag">${t('restricted')}</span>`);
      div.innerHTML = `<div><div class="a-time">${Geo.formatDuration(r.time)}</div>
        <div class="a-meta">${Geo.formatDistance(r.total)} · ${t('arrival')} ${Geo.formatClock(new Date(now + r.time * 1000))} · ${i === 0 ? t('fastest') : t('alternative')}</div></div>
        <div class="a-tags">${tags.join('')}</div>`;
      div.onclick = () => selectRoute(i);
      box.appendChild(div);
    });
    const warn = $('routeWarn');
    const sel = state.routes[state.selected];
    if (sel && sel.summary.has_time_restrictions) { warn.textContent = '⚠ ' + t('restricted'); warn.classList.remove('hidden'); }
    else warn.classList.add('hidden');
    $('routePanel').classList.remove('hidden');
  }

  // ---------- Navigation ----------
  $('btnStart').onclick = () => startNavigation(false);
  $('btnSimulate').onclick = () => startNavigation(true);
  $('btnStop').onclick = stopNavigation;

  let wakeLock = null;
  async function requestWakeLock() {
    try {
      if (NativeKeepAwake) await NativeKeepAwake.keepAwake();
      else if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    } catch { /* ignore */ }
  }
  document.addEventListener('visibilitychange', () => { if (state.nav && document.visibilityState === 'visible') requestWakeLock(); });

  function setNavUi(on) {
    $('searchPanel').classList.toggle('hidden', on);
    $('routePanel').classList.add('hidden');
    $('navBanner').classList.toggle('hidden', !on);
    $('navBar').classList.toggle('hidden', !on);
    $('speedBox').classList.toggle('hidden', !on);
    $('driveTimer').classList.toggle('hidden', !on);
    if (!on) $('nextBanner').classList.add('hidden');
  }

  function startNavigation(simulate) {
    const route = state.routes[state.selected];
    if (!route) return;
    // Unlock speech on iOS: it must start from a user gesture.
    if (!NativeTTS && 'speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
    state.nav = { route, spoken: {}, hint: 0, off: 0, rerouting: false, lastReroute: 0, current: -1, startTs: Date.now() };
    state.routes = [route];
    state.selected = 0;
    drawRoutes();
    state.follow = true;
    setNavUi(true);
    requestWakeLock();
    if (originMarker) { map.removeLayer(originMarker); originMarker = null; }
    const first = route.maneuvers[0];
    if (first) speak(first.verbal_pre_transition_instruction || first.instruction);

    if (simulate || !state.position || state.origin) startSimulation(route);
    else { startGps(); navigationTick(state.position); }
  }

  function stopNavigation() {
    stopSimulation();
    state.nav = null;
    state.origin = null;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    if (NativeKeepAwake) NativeKeepAwake.allowSleep().catch(() => {});
    stopSpeech();
    setNavUi(false);
    clearRoute();
  }

  function navigationTick(fix) {
    const nav = state.nav;
    if (!nav || !fix) return;
    const route = nav.route;
    const p = [fix.lat, fix.lon];
    const snap = Geo.snap(p, route.coords, route.cum, nav.hint);
    if (!snap) return;

    // Off-route detection -> reroute from current position.
    const tolerance = Math.max(40, Math.min(120, (fix.accuracy || 15) * 1.5));
    if (snap.dist > tolerance) {
      nav.off++;
      if (nav.off >= 3 && !nav.rerouting && Date.now() - nav.lastReroute > 8000) reroute(fix);
    } else {
      nav.off = 0;
      nav.hint = snap.seg;
    }

    const along = snap.dist > tolerance ? route.cum[nav.hint] : snap.along;
    const ms = route.maneuvers;
    let idx = ms.findIndex((m, i) => i > 0 && m.startDist > along + 3);
    if (idx === -1) idx = ms.length - 1;
    const m = ms[idx];
    const distToMan = Math.max(0, m.startDist - along);

    // Banner
    if (nav.current !== idx) {
      // Just finished a maneuver: announce the long stretch ahead.
      if (nav.current !== -1 && idx > nav.current) {
        const prev = ms[idx - 1];
        if (prev && prev.verbal_post_transition_instruction && distToMan > 2500) speak(prev.verbal_post_transition_instruction);
      }
      nav.current = idx;
      $('manIcon').innerHTML = maneuverSvg(m.type);
      $('manInstr').textContent = m.instruction;
      const nxt = ms[idx + 1];
      if (nxt && nxt.startDist - m.startDist < 400) {
        $('nextIcon').innerHTML = maneuverSvg(nxt.type);
        $('nextBanner').classList.remove('hidden');
      } else $('nextBanner').classList.add('hidden');
    }
    $('manDist').textContent = Geo.formatDistance(distToMan);

    // Remaining distance / time
    const prev = ms[idx - 1] || ms[0];
    const frac = prev.lenM > 0 ? Math.min(1, Math.max(0, (along - prev.startDist) / prev.lenM)) : 1;
    const remTime = Math.max(0, route.time - (prev.startTime + frac * prev.time));
    const remDist = Math.max(0, route.total - along);
    $('remDistVal').textContent = Geo.formatDistance(remDist);
    $('remTimeVal').textContent = Geo.formatDuration(remTime);
    $('etaVal').textContent = Geo.formatClock(new Date(Date.now() + remTime * 1000));

    // Voice guidance
    const speed = fix.speed || 0;
    const sp = nav.spoken[idx] || (nav.spoken[idx] = {});
    const near = Math.max(60, speed * 8);
    const far = speed > 19 ? 2000 : speed > 11 ? 1000 : 400;
    const legLen = m.startDist - prev.startDist;
    if (!sp.far && distToMan <= far && distToMan > near + 150 && legLen > near + 300) {
      sp.far = true;
      speak(`${t('in')} ${spokenDistance(distToMan)}, ${m.verbal_transition_alert_instruction || m.verbal_succinct_transition_instruction || m.instruction}`);
    }
    if (!sp.near && distToMan <= near) {
      sp.near = true;
      sp.far = true;
      speak(m.verbal_pre_transition_instruction || m.instruction);
    }

    // Arrival
    const isDest = m.type === 4 || m.type === 5 || m.type === 6;
    if (isDest && distToMan < 25) {
      toast(t('arrived'), 6000);
      if (!sp.near) speak(t('arrived'));
      setTimeout(stopNavigation, 1500);
      return;
    }

    // Camera
    if (state.follow) {
      const zoom = speed > 22 ? 15 : speed > 12 ? 16 : 17;
      map.setView(p, zoom, { animate: true, duration: 0.8 });
    }
  }

  async function reroute(fix) {
    const nav = state.nav;
    nav.rerouting = true;
    nav.lastReroute = Date.now();
    toast(t('rerouting'), 4000);
    speak(t('rerouting'));
    try {
      const [route] = await fetchRoutes([fix.lat, fix.lon], fix.heading, false);
      if (state.nav !== nav) return;
      Object.assign(nav, { route, spoken: {}, hint: 0, off: 0, current: -1 });
      state.routes = [route];
      state.selected = 0;
      drawRoutes();
    } catch {
      toast(t('netError'));
    } finally {
      nav.rerouting = false;
    }
  }

  function spokenDistance(m) {
    if (m >= 1000) {
      const km = Math.round(m / 500) / 2;
      return state.lang === 'fr' ? `${String(km).replace('.', ',')} kilomètre${km >= 2 ? 's' : ''}` : `${km} kilometre${km === 1 ? '' : 's'}`;
    }
    const r = Math.round(m / 50) * 50;
    return state.lang === 'fr' ? `${r} mètres` : `${r} metres`;
  }

  // ---------- Simulation (demo drive along the route) ----------
  function startSimulation(route) {
    stopSimulation();
    toast(t('simulating'), 2500);
    const sim = { dist: 0, factor: 3, route };
    state.sim = sim;
    let lastTs = Date.now();
    sim.timer = setInterval(() => {
      const nav = state.nav;
      if (!nav) { stopSimulation(); return; }
      if (nav.route !== sim.route) { sim.route = nav.route; sim.dist = 0; }
      const r = sim.route;
      const now = Date.now();
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      const at = Geo.pointAlong(r.coords, r.cum, sim.dist);
      const m = [...r.maneuvers].reverse().find((x) => x.startDist <= sim.dist) || r.maneuvers[0];
      const speed = m && m.time > 0 ? Math.min(25, m.lenM / m.time) : 14; // m/s
      sim.dist = Math.min(r.total, sim.dist + speed * dt * sim.factor);
      onPosition({ lat: at.point[0], lon: at.point[1], heading: at.bearing, speed, accuracy: 5, ts: now });
    }, 1000);
  }
  function stopSimulation() {
    if (state.sim) { clearInterval(state.sim.timer); state.sim = null; }
  }

  // ---------- Voice ----------
  let voice = null;
  function pickVoice() {
    if (!('speechSynthesis' in window)) return;
    const want = SPEECH_LANG[state.lang];
    const voices = speechSynthesis.getVoices();
    voice = voices.find((v) => v.lang === want) || voices.find((v) => v.lang.startsWith(state.lang)) || null;
  }
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = pickVoice;

  function speak(text, force) {
    if (!text || !hasSpeech || (!state.voiceOn && !force)) return;
    if (NativeTTS) {
      NativeTTS.stop().catch(() => {}).then(() =>
        NativeTTS.speak({ text, lang: SPEECH_LANG[state.lang], rate: 1.0, pitch: 1.0, volume: 1.0, category: 'playback' })
      ).catch(() => {});
      return;
    }
    pickVoice();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = SPEECH_LANG[state.lang];
    if (voice) u.voice = voice;
    u.rate = 1.0;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  }

  // ---------- Maneuver icons ----------
  // Valhalla maneuver types -> arrow angle (deg) or special glyph.
  const TURN_ANGLE = {
    1: 0, 2: 45, 3: -45, 7: 0, 8: 0, 9: 35, 10: 90, 11: 135, 14: -135, 15: -90, 16: -35,
    17: 0, 18: 35, 19: -35, 20: 35, 21: -35, 22: 0, 23: 20, 24: -20, 25: 0, 37: 20, 38: -20,
  };
  function maneuverSvg(type) {
    if (type === 4 || type === 5 || type === 6) {
      return `<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>`;
    }
    if (type === 12 || type === 13) {
      const flip = type === 12 ? 'transform="matrix(-1 0 0 1 24 0)"' : '';
      return `<svg viewBox="0 0 24 24"><g ${flip}><path d="M16 21V10a5 5 0 00-10 0v4"/><path d="M3 11l3 3 3-3"/></g></svg>`;
    }
    if (type === 26 || type === 27) {
      return `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.5"/><path d="M12 21v-4.5M16 8l3.5-3.5M19.5 9V4.5H15"/></svg>`;
    }
    if (type === 28 || type === 29) {
      return `<svg viewBox="0 0 24 24"><path d="M3 17l2 3h14l2-3H3zM6 17V9h12v8M12 9V4"/><path d="M2 22c2 0 2-1 4-1s2 1 4 1 2-1 4-1 2 1 4 1 2-1 4-1"/></svg>`;
    }
    const a = TURN_ANGLE[type] ?? 0;
    if (a === 0) return `<svg viewBox="0 0 24 24"><path d="M12 21V4M6 10l6-6 6 6"/></svg>`;
    // Stem going up, then bending in the turn direction.
    const r = (a * Math.PI) / 180;
    const ex = 12 + Math.sin(r) * 8, ey = 11 - Math.cos(r) * 8;
    const hx1 = ex - Math.sin(r + 0.6) * 5, hy1 = ey + Math.cos(r + 0.6) * 5;
    const hx2 = ex - Math.sin(r - 0.6) * 5, hy2 = ey + Math.cos(r - 0.6) * 5;
    return `<svg viewBox="0 0 24 24"><path d="M12 22V11L${ex.toFixed(1)} ${ey.toFixed(1)}"/><path d="M${hx1.toFixed(1)} ${hy1.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}L${hx2.toFixed(1)} ${hy2.toFixed(1)}"/></svg>`;
  }

  // ---------- Boot ----------
  applyLanguage();
  applyNight();
  applyVoice();
  renderDriveTimer();
  startGps();
  setTimeout(() => { if (!state.destination) toast(t('longPress'), 3500); }, 1500);

  if (!isNative && 'serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // Exposed for debugging / tests.
  window.GpsCamion = { state, map, setDestination, setOrigin, computeRoutes };
})();
