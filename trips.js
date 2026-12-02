// Trips: the journal holds many trips. Each trip is a row in the 'entries' store with kind 'trip'
// (so it syncs like everything else). Journal entries and plan sections carry `tripId`; anything
// saved before trips existed has no tripId and belongs to the first trip, 'trip-legacy' (Patagonia).
// A trip's cover photo is a media row with kind 'cover' (synced like any photo), or an existing
// photo from the trip.
const Trips = (() => {
  const LEGACY = 'trip-legacy';
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (s) => U.esc(s);
  let trips = [], current = null, editing = null, pendingCover = null, coverURLs = [];

  const tripOf = (e) => e.tripId || LEGACY;
  const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const today = () => dayKey(Date.now(), tz());
  const plusDays = (k, n) => { const d = new Date(k + 'T12:00:00'); d.setDate(d.getDate() + n); return dayKey(d.getTime(), tz()); };
  const endOf = (t) => plusDays(t.start, Math.max(1, t.length || 1) - 1);
  const status = (t) => { const k = today(); return k < t.start ? 'soon' : k > endOf(t) ? 'past' : 'now'; };
  const get = (id) => trips.find(t => t.id === id);
  const fmtRange = (t) => {
    const a = new Date(t.start + 'T12:00:00'), b = new Date(endOf(t) + 'T12:00:00');
    const f = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short', year: 'numeric' });
    try { return f.formatRange(a, b); } catch (e) { return `${f.format(a)} – ${f.format(b)}`; }   // e.g. "Feb 12 – 20, 2027"
  };

  async function load() { trips = (await DB.all('entries')).filter(e => e.kind === 'trip' && !e.deleted); }
  async function save(row) {
    row.updated = Math.max(Date.now(), (row.updated || 0) + 1); row.dirty = true;
    if (!row.at) row.at = row.created || Date.now();
    if (!row.tz) row.tz = tz();
    await DB.put('entries', row); Sync.soon();
  }

  // The first trip: built from the old single-trip settings. Fixed id, and an 'updated' of 1, so the
  // two phones create the same row and any real edit always wins over this starting version.
  async function ensureLegacy() {
    if (await DB.get('entries', LEGACY)) return;          // exists (or was deleted on purpose)
    await DB.put('entries', {
      id: LEGACY, kind: 'trip', name: await DB.setting('tripName', 'Patagonia') || 'Patagonia',
      start: await DB.setting('tripStart', '2026-11-30') || '2026-11-30', length: +(await DB.setting('tripLength', 12)) || 12,
      where: 'Chile & Argentina', created: 1, at: 1, tz: tz(), updated: 1, dirty: true,
    });
  }

  // Make the app show this trip: the rest of the app reads the current trip from `settings`.
  function apply(t) {
    current = t ? t.id : null;
    settings.tripName = t ? t.name : '';
    settings.tripStart = t ? t.start : null;
    settings.tripLength = t ? t.length : 12;
    $('#tripStart').value = t ? t.start : ''; $('#tripName').value = t ? t.name : ''; $('#tripLength').value = t ? t.length : '';
  }

  async function init() {
    await ensureLegacy(); await load();
    const saved = await DB.setting('currentTrip', null);
    const now = activeTrip();
    const pick = now || get(saved) || [...trips].sort((a, b) => b.start.localeCompare(a.start))[0] || null;
    apply(pick);
    if (!now) await showHome();                           // no trip on right now → start on My trips
  }
  const activeTrip = () => trips.filter(t => status(t) === 'now').sort((a, b) => b.start.localeCompare(a.start))[0];

  // Coming back to the app after a while behaves like opening it fresh: the trip on right now,
  // else My trips. Never while something is open (editor, camera, entry view, photo, a sheet).
  const RESUME_AFTER = 2 * 60e3;
  let hiddenAt = 0;
  const busy = () => ['#sheet', '#viewSheet', '#cam', '#lightbox', '#viewer'].some(s => !$(s).hidden) ||
    [...document.querySelectorAll('.chooser-backdrop')].some(el => !el.hidden);
  async function landOnActive() {
    await load();
    const now = activeTrip();
    if (now) { if (now.id !== current || isHome()) await open(now.id); }
    else if (!isHome()) await showHome();
  }
  function wireResume() {
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      const away = hiddenAt ? Date.now() - hiddenAt : 0; hiddenAt = 0;
      if (away < RESUME_AFTER || busy()) return;          // a quick app switch doesn't move you
      await landOnActive();
    });
  }

  // ---------- open / switch ----------
  async function open(id) {
    await load();
    const t = get(id); if (!t) return;
    document.documentElement.classList.remove('app-settings');
    apply(t); await DB.setSetting('currentTrip', t.id);
    // past or future trip: show its last day with entries (or its first day) instead of today
    const k = today();
    if (k >= t.start && k <= endOf(t)) { selectedDay = k; followToday = true; }
    else {
      const days = (await liveEntries()).filter(e => tripOf(e) === t.id).map(e => entryDay(e)).sort();
      selectedDay = days.length ? days[days.length - 1] : t.start; followToday = false;
    }
    hideHome();
    mapStale = true;
    await renderAll();
    showView('timeline');
    scrollTo(0, 0);
  }

  // ---------- home screen ----------
  const themeColor = (c) => document.querySelector('meta[name=theme-color]')?.setAttribute('content', c);
  function hideHome() { $('#tripsHome').hidden = true; document.documentElement.classList.remove('home-open'); themeColor('#14211f'); coverURLs.forEach(URL.revokeObjectURL); coverURLs = []; }
  async function showHome() {
    document.documentElement.classList.remove('app-settings');
    await renderHome();
    $('#tripsHome').hidden = false; document.documentElement.classList.add('home-open'); themeColor('#f2f2f0');
    $('#tripsHome').scrollTop = 0;
  }
  const isHome = () => !$('#tripsHome').hidden;

  async function stats() {
    const entries = await liveEntries(), media = await liveMediaAll();
    const plans = (await DB.all('entries')).filter(e => e.kind === 'plan-section' && !e.deleted);
    const byEntry = {}; for (const m of media) (byEntry[m.entryId] ||= []).push(m);
    const out = {};
    for (const t of trips) out[t.id] = { entries: 0, species: new Set(), photos: 0, plans: 0, firstPhoto: null };
    for (const e of entries.sort((a, b) => a.at - b.at)) {
      const s = out[tripOf(e)]; if (!s) continue;
      s.entries++; (e.species || []).forEach(x => s.species.add(x));
      for (const m of byEntry[e.id] || []) if (m.kind === 'photo') { s.photos++; if (!m.species && !s.firstPhoto && (m.blob || m.thumb)) s.firstPhoto = m; }
    }
    for (const p of plans) if (out[p.tripId || LEGACY]) out[p.tripId || LEGACY].plans++;
    return { out, media };
  }
  async function coverOf(t, st, media) {
    if (t.coverId) { const m = media.find(x => x.id === t.coverId) || await DB.get('media', t.coverId); if (m && (m.blob || m.thumb) && !m.deleted) return m.blob || m.thumb; }
    return st?.firstPhoto ? (st.firstPhoto.blob || st.firstPhoto.thumb) : null;
  }
  const url = (b) => { if (!b) return ''; const u = URL.createObjectURL(b); coverURLs.push(u); return u; };

  async function renderHome() {
    await load();
    coverURLs.forEach(URL.revokeObjectURL); coverURLs = [];
    const { out, media } = await stats();
    const all = Object.values(out);
    const nE = all.reduce((a, s) => a + s.entries, 0), nS = new Set(all.flatMap(s => [...s.species])).size;
    $('#tripsSub').textContent = trips.length ? `${trips.length} trip${trips.length > 1 ? 's' : ''} · ${nE} entr${nE === 1 ? 'y' : 'ies'} · ${nS} species` : '';
    const live = trips.filter(t => status(t) !== 'past').sort((a, b) => a.start.localeCompare(b.start));
    const past = trips.filter(t => status(t) === 'past').sort((a, b) => b.start.localeCompare(a.start));
    const big = async (t) => {
      const s = out[t.id], st = status(t), img = await coverOf(t, s, media);
      const day = Math.round((new Date(today() + 'T12:00:00') - new Date(t.start + 'T12:00:00')) / 864e5) + 1;
      const until = Math.round((new Date(t.start + 'T12:00:00') - new Date(today() + 'T12:00:00')) / 864e5);
      const badge = st === 'now' ? `<span class="tbadge now">On now · Day ${day}</span>` : `<span class="tbadge soon">${until === 1 ? 'Tomorrow' : `In ${until} days`}</span>`;
      return `<div class="tcard${t.id === current ? ' cur' : ''}" data-id="${t.id}">
        <button class="tcover${img ? '' : ' none'}" data-open="${t.id}" style="${img ? `background-image:url(${url(img)})` : ''}">${badge}
          <span class="tname"><b>${esc(t.name)}</b><span>${esc(fmtRange(t))}${t.where ? ' · ' + esc(t.where) : ''}</span></span></button>
        <div class="tstats"><button class="tstat-row" data-open="${t.id}"><span><b>${s.entries}</b>entries</span><span><b>${s.species.size}</b>species</span><span><b>${s.photos}</b>photos</span><span><b>${s.plans}</b>plans</span></button>
          <button class="tedit" data-edit="${t.id}" aria-label="Edit ${esc(t.name)}">✎</button></div></div>`;
    };
    const small = async (t) => {
      const s = out[t.id], img = await coverOf(t, s, media);
      return `<div class="tcard small${t.id === current ? ' cur' : ''}"><button class="tsmall" data-open="${t.id}">
        <span class="tthumb${img ? '' : ' none'}" style="${img ? `background-image:url(${url(img)})` : ''}"></span>
        <span class="tinfo"><b>${esc(t.name)}</b><span>${esc(fmtRange(t))} · ${s.entries} entr${s.entries === 1 ? 'y' : 'ies'} · ${s.species.size} species</span></span></button>
        <button class="tedit" data-edit="${t.id}" aria-label="Edit ${esc(t.name)}">✎</button></div>`;
    };
    $('#tripsList').innerHTML = `
      ${!trips.length ? `<div class="empty"><h2>No trips yet</h2><p>Create your first trip — everything you log goes inside it.</p></div>` : ''}
      ${(await Promise.all(live.map(big))).join('')}
      ${past.length ? `<h3 class="wx-sect">Past trips</h3>${(await Promise.all(past.map(small))).join('')}` : ''}
      <button class="newsec" id="newTripBtn">＋ New trip</button>`;
    $$('#tripsList [data-open]').forEach(b => b.addEventListener('click', () => open(b.dataset.open)));
    $$('#tripsList [data-edit]').forEach(b => b.addEventListener('click', () => openSheet(b.dataset.edit)));
    $('#newTripBtn').addEventListener('click', () => openSheet(null));
  }

  // ---------- new / edit trip ----------
  async function openSheet(id) {
    await load();
    const t = id ? get(id) : null;
    editing = t ? { ...t } : { id: null, name: '', where: '', start: today(), length: 7, coverId: null };
    pendingCover = null;
    $('#tripSheetTitle').textContent = t ? 'Edit trip' : 'New trip';
    $('#tsName').value = editing.name; $('#tsWhere').value = editing.where || '';
    $('#tsStart').value = editing.start; $('#tsEnd').value = endOf(editing);
    $('#tsDelete').hidden = !t; $('#tsGrid').hidden = true; $('#tsFromTrip').hidden = !t;
    $('#tsSave').textContent = t ? 'Save' : 'Create trip';
    await showCoverPreview();
    $('#tripSheet').hidden = false;
    if (!t) setTimeout(() => $('#tsName').focus(), 60);
  }
  async function showCoverPreview() {
    let blob = null;
    if (pendingCover?.type === 'blob') blob = pendingCover.blob;
    else if (pendingCover?.type === 'media') { const m = await DB.get('media', pendingCover.id); blob = m && (m.blob || m.thumb); }
    else if (pendingCover?.type !== 'none' && editing.coverId) { const m = await DB.get('media', editing.coverId); blob = m && !m.deleted && (m.blob || m.thumb); }
    const el = $('#tsCover');
    el.style.backgroundImage = blob ? `url(${url(blob)})` : '';
    el.classList.toggle('none', !blob);
    el.textContent = blob ? '' : 'No cover photo yet — the trip\'s first photo is used';
    $('#tsRemove').hidden = !blob;
  }
  async function pickFromTrip() {
    const g = $('#tsGrid');
    if (!g.hidden) { g.hidden = true; return; }
    const ids = new Set((await liveEntries()).filter(e => tripOf(e) === editing.id).map(e => e.id));
    const photos = (await liveMediaAll()).filter(m => m.kind === 'photo' && ids.has(m.entryId) && (m.blob || m.thumb)).sort((a, b) => b.takenAt - a.takenAt).slice(0, 60);
    g.innerHTML = photos.length ? photos.map(m => `<button data-m="${m.id}" style="background-image:url(${url(m.blob || m.thumb)})" aria-label="Use this photo"></button>`).join('')
      : '<p class="muted small">No photos in this trip yet.</p>';
    $$('#tsGrid [data-m]').forEach(b => b.addEventListener('click', async () => { pendingCover = { type: 'media', id: b.dataset.m }; g.hidden = true; await showCoverPreview(); }));
    g.hidden = false;
  }
  async function saveSheet() {
    const name = $('#tsName').value.trim(), start = $('#tsStart').value, end = $('#tsEnd').value || start;
    if (!name) { $('#tsName').focus(); return toast('Give the trip a name'); }
    if (!start) return toast('Pick the start date');
    if (end < start) return toast('The end date is before the start date');
    const length = Math.round((new Date(end + 'T12:00:00') - new Date(start + 'T12:00:00')) / 864e5) + 1;
    if (length > 366) return toast('That trip is longer than a year — check the dates');
    const row = editing.id ? (await DB.get('entries', editing.id)) : { id: U.uid(), kind: 'trip', created: Date.now() };
    Object.assign(row, { name: name.slice(0, 60), where: $('#tsWhere').value.trim().slice(0, 60), start, length });
    // cover photo
    const oldCover = row.coverId ? await DB.get('media', row.coverId) : null;
    const dropOldOwnCover = async () => { if (oldCover && oldCover.kind === 'cover') await tombstoneMedia(oldCover.id); };
    if (pendingCover?.type === 'blob') {
      const m = { id: U.uid(), kind: 'cover', entryId: row.id, mime: 'image/jpeg', blob: pendingCover.blob, takenAt: Date.now(), updated: Date.now(), dirty: true };
      await DB.put('media', m); await dropOldOwnCover(); row.coverId = m.id;
    } else if (pendingCover?.type === 'media') { await dropOldOwnCover(); row.coverId = pendingCover.id; }
    else if (pendingCover?.type === 'none') { await dropOldOwnCover(); row.coverId = null; }
    await save(row);
    $('#tripSheet').hidden = true;
    if (!editing.id) { toast(`${row.name} created`); await open(row.id); return; }
    if (row.id === current) { apply(row); await renderAll(); }
    if (isHome()) await renderHome();
    toast('Trip saved');
  }
  async function deleteTrip() {
    const t = await DB.get('entries', editing.id);
    const entries = (await liveEntries()).filter(e => tripOf(e) === t.id);
    const secs = (await DB.all('entries')).filter(e => e.kind === 'plan-section' && !e.deleted && (e.tripId || LEGACY) === t.id);
    if (!confirm(`Delete the trip “${t.name}”${entries.length ? ` with its ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, photos and voice notes` : ''}${secs.length ? ` and ${secs.length} plan list${secs.length > 1 ? 's' : ''}` : ''}?\n\nIt will be removed from both phones and the cloud.`)) return;
    const typed = prompt('This cannot be undone.\n\nType DELETE to confirm.');
    if (typed === null) return;
    if (typed.trim().toUpperCase() !== 'DELETE') return toast('Not deleted — you need to type DELETE');
    const gone = (row) => ({ id: row.id, kind: row.kind, at: row.at || Date.now(), tz: row.tz, deleted: true, updated: Date.now(), dirty: true });
    for (const e of entries) { for (const m of await DB.mediaFor(e.id)) if (!m.deleted) await tombstoneMedia(m.id); await DB.put('entries', gone(e)); }
    const items = (await DB.all('entries')).filter(e => e.kind === 'plan-item' && !e.deleted && secs.some(s => s.id === e.sectionId));
    for (const r of [...items, ...secs]) await DB.put('entries', gone(r));
    if (t.coverId) { const c = await DB.get('media', t.coverId); if (c?.kind === 'cover') await tombstoneMedia(c.id); }
    await DB.put('entries', gone(t));
    Sync.soon();
    $('#tripSheet').hidden = true;
    await load();
    if (current === t.id) apply([...trips].sort((a, b) => b.start.localeCompare(a.start))[0] || null);
    await renderAll(); await showHome(); toast('Trip deleted');
  }

  // Settings fields (⚙) edit the current trip
  async function updateCurrent(patch) {
    const row = current && await DB.get('entries', current);
    if (!row) return;
    Object.assign(row, patch); await save(row); await load(); apply(row);
  }

  function wire() {
    wireResume();
    $('#tripsBtn').addEventListener('click', showHome);
    $('#homeGear').addEventListener('click', () => {
      document.documentElement.classList.add('app-settings');
      hideHome(); showView('settings'); $('#dayTitle').textContent = 'Settings';
    });
    $('#tsSave').addEventListener('click', saveSheet);
    $('#tsCancel').addEventListener('click', () => { $('#tripSheet').hidden = true; });
    $('#tsDelete').addEventListener('click', deleteTrip);
    $('#tripSheet').addEventListener('click', (e) => { if (e.target.id === 'tripSheet') $('#tripSheet').hidden = true; });
    $('#tsGallery').addEventListener('click', () => $('#tsFile').click());
    $('#tsFile').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      pendingCover = { type: 'blob', blob: await U.resizeImage(f, 1600, 0.85) };
      await showCoverPreview();
    });
    $('#tsFromTrip').addEventListener('click', pickFromTrip);
    $('#tsRemove').addEventListener('click', async () => { pendingCover = { type: 'none' }; await showCoverPreview(); });
    $('#tsStart').addEventListener('change', () => { if ($('#tsEnd').value < $('#tsStart').value) $('#tsEnd').value = $('#tsStart').value; });
    $('#editTripBtn').addEventListener('click', () => current && openSheet(current));
  }

  // Trips for the entry editor's "Trip" picker, newest first
  const list = () => [...trips].sort((a, b) => b.start.localeCompare(a.start));

  return {
    LEGACY, init, wire, open, showHome, renderHome, isHome, tripOf, list, updateCurrent, load,
    current: () => current, get: (id) => get(id),
    refresh: async () => { await load(); const t = get(current); if (t) apply(t); else if (current) apply(list()[0] || null); if (isHome()) await renderHome(); },
  };
})();
