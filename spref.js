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
  let running = false, onNew = () => {}, enabled = true, lastError = '', lastTry = 0;

  async function init(cb) {
    onNew = cb || onNew;
    enabled = await DB.setting('spRefOn', true);
    index = await DB.setting('spRefIndex', []);
    for (const k of index) {
      const r = await DB.setting('spref:' + k, null);
      if (!r) continue;
      mem.set(k, { ...r, blob: undefined, url: r.blob ? URL.createObjectURL(r.blob) : null });
    }
    window.addEventListener('online', () => run());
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

  // One fetch loop at a time; callers share (and can await) the loop that's already going.
  let current = null;
  function run() {
    if (current) return current;
    if (!queue.size || !navigator.onLine || !enabled) return Promise.resolve();
    running = true;
    current = (async () => {
      let got = 0;
      try {
        while (queue.size && navigator.onLine && enabled) {
          const s = queue.values().next().value; queue.delete(s);
          lastTry = Date.now();
          try { if (await fetchOne(s)) { got++; lastError = ''; } }
          catch (e) { lastError = e.message || String(e); queue.add(s); break; }   // network trouble: try again later
          if (got && got % 3 === 0) onNew();
        }
      } finally { running = false; current = null; }
      if (got) onNew();
    })();
    return current;
  }

  // Best page for a species name: the exact article first, then a search.
  async function lookup(name) {
    const sum = await fetch(`${API}/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g, '_'))}?redirect=true`)
      .then(r => r.ok ? r.json() : null).catch((e) => { if (!navigator.onLine) throw e; return null; });
    if (sum && sum.type !== 'disambiguation' && sum.thumbnail?.source)
      return { title: sum.title, page: sum.content_urls?.mobile?.page || `${API}/wiki/${encodeURIComponent(sum.title)}`, img: sum.thumbnail.source };
    for (const q of [`${name} animal`, name]) {
      const j = await fetch(`${API}/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=0&gsrlimit=1` +
        `&gsrsearch=${encodeURIComponent(q)}&prop=pageimages|info&inprop=url&piprop=thumbnail&pithumbsize=330`).then(r => { if (!r.ok) throw new Error('Wikipedia search ' + r.status); return r.json(); });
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
      // Wikimedia serves a fixed set of thumbnail widths (330 is one); fall back to the URL as given
      let blob = null;
      for (const u of [...new Set([hit.img.replace(/\/(\d+)px-/, '/330px-'), hit.img])]) {
        const res = await fetch(u).catch(() => null);
        if (res?.ok) { const b = await res.blob(); if (b.type.startsWith('image/')) { blob = b; break; } }
        else lastError = `picture download failed (${res ? res.status : 'no response'})`;
      }
      if (!blob) return false;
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

  // for ⚙ Settings: what's saved and the last problem, plus a manual retry (also retries "not found")
  function status() {
    let saved = 0, missing = 0, hidden = 0;
    for (const r of mem.values()) r.hidden ? hidden++ : r.url ? saved++ : r.missing ? missing++ : 0;
    return { saved, missing, hidden, waiting: queue.size, lastError, lastTry, running };
  }
  async function retryNow(names) {
    for (const [k, r] of mem) if (r.missing) mem.delete(k);
    want(names); await run(); return status();
  }

  async function setEnabled(on) {
    enabled = !!on; await DB.setSetting('spRefOn', enabled); onNew();
  }

  return { init, url, get, want, run, hide, setEnabled, status, retryNow, isEnabled: () => enabled };
})();
