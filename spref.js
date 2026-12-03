// Reference pictures for species, fetched from Wikipedia and kept on this phone (not synced).
// Your own ID photo always wins; these only fill the gap. Species tagged offline are fetched
// the next time there's signal.
const SpRef = (() => {
  const API = 'https://en.wikipedia.org';
  const RETRY_MISSING = 7 * 864e5;          // look again for "no picture found" after a week
  const key = (s) => String(s || '').trim().toLowerCase();
  const mem = new Map();                     // key -> { url, title, page, missing, at, hidden }
  let index = [];                            // keys saved on this phone
  const queue = new Set();
  let running = false, onNew = () => {}, enabled = true;

  async function init(cb) {
    onNew = cb || onNew;
    enabled = await DB.setting('spRefOn', true);
    index = await DB.setting('spRefIndex', []);
    for (const k of index) {
      const r = await DB.setting('spref:' + k, null);
      if (!r) continue;
      mem.set(k, { ...r, blob: undefined, url: r.blob ? URL.createObjectURL(r.blob) : null });
    }
    window.addEventListener('online', run);
  }

  const get = (s) => { const r = mem.get(key(s)); return enabled && r && r.url && !r.hidden ? r : null; };
  const url = (s) => get(s)?.url || null;

  function want(names) {
    if (!enabled) return;
    for (const s of names || []) {
      const k = key(s); if (!k) continue;
      const r = mem.get(k);
      if (r && (r.url || r.hidden || (r.missing && Date.now() - r.at < RETRY_MISSING))) continue;
      queue.add(s.trim());
    }
    run();
  }

  async function run() {
    if (running || !queue.size || !navigator.onLine || !enabled) return;
    running = true; let got = 0;
    try {
      for (const s of [...queue]) {
        if (!navigator.onLine) break;
        queue.delete(s);
        try { if (await fetchOne(s)) got++; } catch (e) { queue.add(s); break; }   // network trouble: try again later
        if (got && got % 3 === 0) onNew();
      }
    } finally { running = false; }
    if (got) onNew();
  }

  // Best page for a species name: the exact article first, then a search.
  async function lookup(name) {
    const sum = await fetch(`${API}/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g, '_'))}?redirect=true`)
      .then(r => r.ok ? r.json() : null).catch((e) => { if (!navigator.onLine) throw e; return null; });
    if (sum && sum.type !== 'disambiguation' && sum.thumbnail?.source)
      return { title: sum.title, page: sum.content_urls?.mobile?.page || `${API}/wiki/${encodeURIComponent(sum.title)}`, img: sum.thumbnail.source };
    for (const q of [`${name} animal`, name]) {
      const j = await fetch(`${API}/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=0&gsrlimit=1` +
        `&gsrsearch=${encodeURIComponent(q)}&prop=pageimages|info&inprop=url&piprop=thumbnail&pithumbsize=480`).then(r => r.json());
      const p = j?.query?.pages && Object.values(j.query.pages)[0];
      if (p?.thumbnail?.source) return { title: p.title, page: p.fullurl, img: p.thumbnail.source };
    }
    return null;
  }

  async function fetchOne(name) {
    const k = key(name);
    const hit = await lookup(name);
    let rec;
    if (hit) {
      const res = await fetch(hit.img.replace(/\/(\d+)px-/, '/480px-'));
      const blob = res.ok ? await res.blob() : null;
      if (!blob || !blob.type.startsWith('image/')) return false;
      rec = { name, title: hit.title, page: hit.page, blob, at: Date.now() };
    } else rec = { name, missing: true, at: Date.now() };
    await save(k, rec);
    return !!rec.blob;
  }

  async function save(k, rec) {
    await DB.setSetting('spref:' + k, rec);
    if (!index.includes(k)) { index.push(k); await DB.setSetting('spRefIndex', index); }
    const old = mem.get(k); if (old?.url) URL.revokeObjectURL(old.url);
    mem.set(k, { ...rec, blob: undefined, url: rec.blob ? URL.createObjectURL(rec.blob) : null });
  }

  // "Wrong picture" → hide it and never fetch again for this name
  async function hide(s) {
    const k = key(s);
    await save(k, { name: s, hidden: true, at: Date.now() });
    onNew();
  }

  async function setEnabled(on) {
    enabled = !!on; await DB.setSetting('spRefOn', enabled); onNew();
  }

  return { init, url, get, want, run, hide, setEnabled, isEnabled: () => enabled };
})();
