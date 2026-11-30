// Expenses: Splitwise-style shared costs, private to this app. People are just names — nobody is
// contacted. Rows live in the 'entries' store with kind 'exp-person' | 'exp-expense' | 'exp-payment'
// so they sync between Bobby's phones like everything else. Balances are kept per currency
// (no exchange rates to go stale or need signal).
const Exp = (() => {
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (s) => U.esc(s);
  const ME = 'exp-me';
  const CURRENCIES = ['CLP', 'ARS', 'USD', 'QAR', 'EUR', 'INR', 'GBP', 'AED'];
  const DEC = { CLP: 0, ARS: 0, INR: 0, QAR: 2, USD: 2, EUR: 2, GBP: 2, AED: 2 };
  const dec = (c) => DEC[c] ?? 2;
  const toMinor = (amount, c) => Math.round(amount * 10 ** dec(c));
  const fmt = (minor, c) => {
    const v = minor / 10 ** dec(c);
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: c, minimumFractionDigits: dec(c), maximumFractionDigits: dec(c) }).format(v); }
    catch (e) { return `${c} ${v.toFixed(dec(c))}`; }
  };

  let rows = [];
  let editingExp = null, editingPay = null;
  let lastCurrency = 'CLP';
  // ---------- currency conversion (rates = units of a currency per 1 USD) ----------
  let showIn = 'asis';          // 'asis' = keep each currency separate, else a currency code
  let fx = null;                // { rates, fetchedAt, updated, source }
  let fxMine = {};              // Bobby's own rates, e.g. the rate his card actually gave
  const rate = (c) => c === 'USD' ? 1 : (fxMine[c] || fx?.rates?.[c] || null);
  const conv = (minor, from, to) => {
    if (from === to) return minor;
    const a = rate(from), b = rate(to);
    if (!a || !b) return null;
    return Math.round(minor / 10 ** dec(from) / a * b * 10 ** dec(to));
  };
  let fxBusy = false;
  async function refreshRates(force = false) {
    if (fxBusy || !navigator.onLine) return false;
    if (!force && fx && Date.now() - fx.fetchedAt < 12 * 3600e3) return false;
    fxBusy = true;
    try {
      let got = null;
      try {
        const r = await fetch('https://open.er-api.com/v6/latest/USD');
        const j = await r.json();
        if (j.result === 'success' && j.rates) got = { rates: j.rates, updated: (j.time_last_update_unix || 0) * 1000 || Date.now(), source: 'ExchangeRate-API' };
      } catch (e) { /* try the backup */ }
      if (!got) {
        const r = await fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json');
        const j = await r.json();
        if (j.usd) got = { rates: Object.fromEntries(Object.entries(j.usd).map(([k, v]) => [k.toUpperCase(), v])), updated: Date.parse(j.date) || Date.now(), source: 'fawazahmed0 currency-api' };
      }
      if (!got) return false;
      fx = { ...got, fetchedAt: Date.now() };
      await DB.setSetting('expFx', fx);
      return true;
    } catch (e) { return false; } finally { fxBusy = false; }
  }

  const people = () => rows.filter(r => r.kind === 'exp-person').sort((a, b) => (a.id === ME ? -1 : b.id === ME ? 1 : (a.created || 0) - (b.created || 0)));
  const expenses = () => rows.filter(r => r.kind === 'exp-expense').sort((a, b) => b.at - a.at);
  const payments = () => rows.filter(r => r.kind === 'exp-payment').sort((a, b) => b.at - a.at);
  const name = (id) => id === ME ? 'You' : (rows.find(r => r.id === id)?.name || 'Someone');

  async function load() {
    rows = (await DB.all('entries')).filter(e => !e.deleted && typeof e.kind === 'string' && e.kind.startsWith('exp-'));
    if (!rows.some(r => r.id === ME)) {                   // "You" exists on every phone with the same id, so it syncs as one person
      const me = { id: ME, kind: 'exp-person', name: 'You', created: 0 };
      await save(me); rows.push(me);
    }
    lastCurrency = await DB.setting('expCurrency', 'CLP');
    showIn = await DB.setting('expShowIn', 'asis');
    fx = await DB.setting('expFx', null);
    fxMine = await DB.setting('expFxMine', {}) || {};
  }
  async function save(row) {
    const now = Date.now();
    row.updated = Math.max(now, (row.updated || 0) + 1); row.dirty = true;
    if (!row.at) row.at = row.created || now;
    if (!row.tz) row.tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await DB.put('entries', row); Sync.soon();
  }
  async function remove(row) {
    await DB.put('entries', { id: row.id, kind: row.kind, at: row.at || Date.now(), tz: row.tz, deleted: true, updated: Date.now(), dirty: true });
    Sync.soon();
  }

  // ---------- maths ----------
  // Equal split in whole minor units; leftover cents go to the first people so totals always match.
  function shares(total, ids) {
    const n = ids.length, base = Math.floor(total / n), extra = total - base * n, out = {};
    ids.forEach((id, i) => { out[id] = base + (i < extra ? 1 : 0); });
    return out;
  }
  // net[currency][person] > 0 → others owe them; < 0 → they owe
  function balances() {
    const net = {};
    const add = (c, id, v) => { (net[c] ||= {}); net[c][id] = (net[c][id] || 0) + v; };
    for (const e of expenses()) {
      const sp = shares(e.amount, e.split);
      add(e.currency, e.paidBy, e.amount);
      for (const [id, s] of Object.entries(sp)) add(e.currency, id, -s);
    }
    for (const p of payments()) { add(p.currency, p.from, p.amount); add(p.currency, p.to, -p.amount); }
    return net;
  }
  // Fewest payments to settle each currency: largest debtor pays largest creditor, repeat.
  function settle(netC) {
    const cred = [], debt = [];
    for (const [id, v] of Object.entries(netC)) { if (v > 0) cred.push([id, v]); else if (v < 0) debt.push([id, -v]); }
    const out = [];
    cred.sort((a, b) => b[1] - a[1]); debt.sort((a, b) => b[1] - a[1]);
    while (cred.length && debt.length) {
      const c = cred[0], d = debt[0], x = Math.min(c[1], d[1]);
      out.push({ from: d[0], to: c[0], amount: x });
      c[1] -= x; d[1] -= x;
      if (!c[1]) cred.shift(); if (!d[1]) debt.shift();
      cred.sort((a, b) => b[1] - a[1]); debt.sort((a, b) => b[1] - a[1]);
    }
    return out;
  }

  // ---------- rendering ----------
  // Everything in one currency: convert each currency's balances, then make the totals add up to zero.
  function convertNet(net, to) {
    const out = {}, missing = new Set();
    for (const [c, byP] of Object.entries(net)) for (const [id, v] of Object.entries(byP)) {
      if (!v) continue;
      const x = conv(v, c, to);
      if (x == null) { missing.add(c); continue; }
      out[id] = (out[id] || 0) + x;
    }
    const sum = Object.values(out).reduce((a, b) => a + b, 0);
    if (sum && Object.keys(out).length) { const big = Object.keys(out).sort((a, b) => Math.abs(out[b]) - Math.abs(out[a]))[0]; out[big] -= sum; }
    return { net: { [to]: out }, missing: [...missing] };
  }

  async function render() {
    await load();
    if (navigator.onLine && (!fx || Date.now() - fx.fetchedAt > 12 * 3600e3)) refreshRates().then(ok => { if (ok) render(); });
    const ppl = people(), raw = balances(), exps = expenses(), pays = payments();
    let net = raw, missing = [];
    if (showIn !== 'asis') { const r = convertNet(raw, showIn); net = r.net; missing = r.missing; if (missing.length) net = raw; }
    const curs = Object.keys(net).filter(c => Object.values(net[c]).some(v => v));
    const mine = curs.map(c => ({ c, v: net[c][ME] || 0 })).filter(x => x.v);
    const one = showIn !== 'asis' && !missing.length;
    const into = (obj, c, v) => { const cc = one ? showIn : c, vv = one ? conv(v, c, showIn) : v; obj[cc] = (obj[cc] || 0) + vv; };
    const spent = {};
    for (const e of exps) into(spent, e.currency, e.amount);
    const yourShare = {};
    for (const e of exps) if (e.split.includes(ME)) into(yourShare, e.currency, shares(e.amount, e.split)[ME]);
    const usedCurs = [...new Set([...exps.map(e => e.currency), ...pays.map(p => p.currency)])];
    const fxLine = showIn === 'asis' ? '' : missing.length
      ? `<div class="wx-banner">No exchange rate for ${missing.join(', ')} yet — connect to update, or set it yourself under <button class="link" id="xRates2">Rates</button>. Showing each currency separately for now.</div>`
      : `<div class="xfx">${usedCurs.filter(c => c !== showIn).map(c => `1 ${showIn} = ${(rate(c) / rate(showIn)).toLocaleString(undefined, { maximumFractionDigits: rate(c) / rate(showIn) < 10 ? 3 : 1 })} ${c}${fxMine[c] ? ' (your rate)' : ''}`).join(' · ') || ''}${usedCurs.some(c => c !== showIn) ? ` · <button class="link" id="xRates3">rates</button>` : ''}</div>`;
    const showOpts = ['asis', ...new Set([showIn, 'USD', 'QAR', 'CLP', 'ARS', 'EUR', 'INR', 'GBP', 'AED'].filter(c => c !== 'asis'))];

    const plans = curs.flatMap(c => settle(net[c]).map(s => ({ ...s, c })));
    const owedToMe = mine.filter(x => x.v > 0), iOwe = mine.filter(x => x.v < 0);

    // per-person balance with you (pairwise from the settlement plan isn't right for "with you"; use direct view)
    const withYou = {};   // person -> currency -> + they owe you / - you owe them (from simplified plan)
    for (const s of plans) {
      if (s.to === ME) ((withYou[s.from] ||= {})[s.c] = ((withYou[s.from] || {})[s.c] || 0) + s.amount);
      if (s.from === ME) ((withYou[s.to] ||= {})[s.c] = ((withYou[s.to] || {})[s.c] || 0) - s.amount);
    }

    const list = [
      ...exps.map(e => ({ t: 'e', at: e.at, r: e })),
      ...pays.map(p => ({ t: 'p', at: p.at, r: p })),
    ].sort((a, b) => b.at - a.at);

    $('#expenses').innerHTML = `
      <div class="xshow"><label for="xShowIn">Show balances in</label>
        <select id="xShowIn">${showOpts.map(c => `<option value="${c}"${c === showIn ? ' selected' : ''}>${c === 'asis' ? 'As spent (each currency)' : c}</option>`).join('')}</select>
        <button class="link small" id="xRates">Rates</button></div>
      ${fxLine}
      <div class="xsum">
        <div class="xsum-h">Your balance</div>
        ${!mine.length ? `<div class="xsum-big even">All settled up</div>` : ''}
        ${owedToMe.map(x => `<div class="xsum-row"><span>You are owed</span><b class="pos">${fmt(x.v, x.c)}</b></div>`).join('')}
        ${iOwe.map(x => `<div class="xsum-row"><span>You owe</span><b class="neg">${fmt(-x.v, x.c)}</b></div>`).join('')}
        ${Object.keys(spent).length ? `<div class="xsum-foot">Group spent ${Object.entries(spent).map(([c, v]) => fmt(v, c)).join(' · ')}${Object.keys(yourShare).length ? ` · your share ${Object.entries(yourShare).map(([c, v]) => fmt(v, c)).join(' · ')}` : ''}</div>` : ''}
      </div>
      <div class="xbtns"><button class="btn primary" id="xAdd">＋ Add expense</button><button class="btn" id="xSettle">Settle up</button></div>

      <h3 class="wx-sect">People</h3>
      <div class="xpeople">${ppl.map(p => `<button class="xchip${p.id === ME ? ' me' : ''}" data-id="${p.id}">${esc(p.id === ME ? 'You' : p.name)}</button>`).join('')}
        <button class="xchip add" id="xAddPerson">＋ Add person</button></div>
      ${ppl.length < 2 ? `<p class="muted small">Add the people you're sharing costs with. They're just names in your app — nobody gets a message.</p>` : ''}

      ${ppl.length > 1 && Object.keys(withYou).length ? `<h3 class="wx-sect">To settle with you</h3>
      <div class="xcard">${ppl.filter(p => p.id !== ME && withYou[p.id]).map(p => Object.entries(withYou[p.id]).filter(([, v]) => v).map(([c, v]) => `
        <div class="xbal"><span class="xn">${esc(p.name)}</span>${v > 0 ? `<span class="pos">owes you <b>${fmt(v, c)}</b></span>` : `<span class="neg">you owe <b>${fmt(-v, c)}</b></span>`}</div>`).join('')).join('')}</div>` : ''}

      ${plans.some(s => s.from !== ME && s.to !== ME) ? `<h3 class="wx-sect">Others settling up</h3>
      <div class="xcard">${plans.filter(s => s.from !== ME && s.to !== ME).map(s => `<div class="xbal"><span class="xn">${esc(name(s.from))} → ${esc(name(s.to))}</span><b>${fmt(s.amount, s.c)}</b></div>`).join('')}</div>` : ''}

      <h3 class="wx-sect">Expenses${list.length ? ` · ${exps.length}` : ''}</h3>
      ${list.length ? `<div class="xcard">${list.map(({ t, r }) => {
        const d = new Date(r.at).toLocaleDateString([], { day: 'numeric', month: 'short' });
        if (t === 'p') return `<button class="xrow pay" data-pay="${r.id}"><span class="xd">${d}</span><span class="xt"><b>${esc(name(r.from))} paid ${esc(name(r.to))}</b><small>Settle up</small></span><span class="xa">${fmt(r.amount, r.currency)}</span></button>`;
        const sh = shares(r.amount, r.split), my = sh[ME] || 0;
        const mineTxt = r.paidBy === ME ? (r.amount - my ? `<span class="pos">you lent ${fmt(r.amount - my, r.currency)}</span>` : '') : my ? `<span class="neg">you borrowed ${fmt(my, r.currency)}</span>` : '<span class="muted">not involved</span>';
        return `<button class="xrow" data-exp="${r.id}"><span class="xd">${d}</span><span class="xt"><b>${esc(r.desc)}</b>
          <small>${esc(name(r.paidBy))} paid · split ${r.split.length === ppl.length ? 'with everyone' : r.split.length + ' ways'}</small></span>
          <span class="xa">${fmt(r.amount, r.currency)}${one && r.currency !== showIn ? `<small class="muted">≈ ${fmt(conv(r.amount, r.currency, showIn), showIn)}</small>` : ''}<small>${mineTxt}</small></span></button>`;
      }).join('')}</div>` : `<p class="muted small center">No expenses yet. Tap <b>＋ Add expense</b> when someone pays for something.</p>`}
      <p class="wx-note">Private to your app — the people you add are never contacted.${showIn !== 'asis' ? ` Converted at saved rates${fx ? ` from ${new Date(fx.updated).toLocaleDateString([], { day: 'numeric', month: 'short' })} (<a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates By Exchange Rate API</a>)` : ''}; your own rates take priority.` : ''}</p>`;

    $('#xShowIn').addEventListener('change', async (e) => { showIn = e.target.value; await DB.setSetting('expShowIn', showIn); if (showIn !== 'asis') await refreshRates(); render(); });
    for (const id of ['#xRates', '#xRates2', '#xRates3']) $(id)?.addEventListener('click', () => openRates(usedCurs));
    $('#xAdd').addEventListener('click', () => openExpense(null));
    $('#xSettle').addEventListener('click', () => openPayment(null, plans));
    $('#xAddPerson').addEventListener('click', addPerson);
    $$('#expenses .xchip[data-id]').forEach(b => b.addEventListener('click', () => personMenu(b.dataset.id)));
    $$('#expenses [data-exp]').forEach(b => b.addEventListener('click', () => openExpense(b.dataset.exp)));
    $$('#expenses [data-pay]').forEach(b => b.addEventListener('click', () => openPayment(b.dataset.pay)));
  }

  // ---------- people ----------
  async function addPerson() {
    const n = (prompt('Name of the person (only you will see this):') || '').trim();
    if (!n) return;
    if (people().some(p => p.name.toLowerCase() === n.toLowerCase())) return toast(`${n} is already in the group`);
    await save({ id: U.uid(), kind: 'exp-person', name: n.slice(0, 40), created: Date.now() });
    await render(); toast(`${n} added`);
  }
  async function personMenu(id) {
    if (id === ME) return toast('That\'s you — every expense can include you');
    const p = rows.find(r => r.id === id);
    const used = expenses().some(e => e.paidBy === id || e.split.includes(id)) || payments().some(x => x.from === id || x.to === id);
    const n = prompt(used ? `Rename ${p.name}:` : `Rename ${p.name} (or clear the name to remove them):`, p.name);
    if (n === null) return;
    const t = n.trim();
    if (!t) {
      if (used) return toast(`${p.name} is in some expenses — remove those first`);
      if (!confirm(`Remove ${p.name} from the group?`)) return;
      await remove(p); await render(); return toast('Removed');
    }
    p.name = t.slice(0, 40); await save(p); await render();
  }

  // ---------- expense sheet ----------
  function curOptions(sel) { return CURRENCIES.map(c => `<option${c === sel ? ' selected' : ''}>${c}</option>`).join(''); }
  function openExpense(id) {
    const ppl = people();
    if (ppl.length < 2) { toast('Add at least one person first'); return addPerson(); }
    const e = id ? rows.find(r => r.id === id) : null;
    editingExp = e ? { ...e, split: [...e.split] } : { id: null, desc: '', amount: 0, currency: lastCurrency, paidBy: ME, split: ppl.map(p => p.id), at: Date.now() };
    $('#xExpTitle').textContent = e ? 'Edit expense' : 'Add expense';
    $('#xDesc').value = editingExp.desc;
    $('#xAmt').value = editingExp.amount ? (editingExp.amount / 10 ** dec(editingExp.currency)).toString() : '';
    $('#xCur').innerHTML = curOptions(editingExp.currency);
    $('#xPaid').innerHTML = ppl.map(p => `<option value="${p.id}"${p.id === editingExp.paidBy ? ' selected' : ''}>${esc(p.id === ME ? 'You' : p.name)}</option>`).join('');
    $('#xDate').value = new Date(editingExp.at - new Date(editingExp.at).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    $('#xDel').hidden = !e;
    renderSplit();
    $('#xExpSheet').hidden = false;
    if (!e) setTimeout(() => $('#xDesc').focus(), 60);
  }
  function renderSplit() {
    const ppl = people(), c = $('#xCur').value, amt = toMinor(parseFloat($('#xAmt').value) || 0, c);
    const sel = editingExp.split.filter(id => ppl.some(p => p.id === id));
    const sh = sel.length && amt ? shares(amt, sel) : {};
    $('#xSplit').innerHTML = ppl.map(p => `<button class="xs${sel.includes(p.id) ? ' on' : ''}" data-id="${p.id}"><span class="xbox">${sel.includes(p.id) ? '✓' : ''}</span>
      <span class="xsn">${esc(p.id === ME ? 'You' : p.name)}</span><span class="xsv">${sh[p.id] != null ? fmt(sh[p.id], c) : ''}</span></button>`).join('');
    $('#xSplitHint').textContent = sel.length ? `Split equally between ${sel.length}` : 'Pick at least one person';
    $$('#xSplit .xs').forEach(b => b.addEventListener('click', () => {
      const i = editingExp.split.indexOf(b.dataset.id);
      i >= 0 ? editingExp.split.splice(i, 1) : editingExp.split.push(b.dataset.id);
      renderSplit();
    }));
  }
  async function saveExpense() {
    const desc = $('#xDesc').value.trim(), c = $('#xCur').value, amt = toMinor(parseFloat(($('#xAmt').value || '').replace(',', '.')) || 0, c);
    const split = editingExp.split.filter(id => people().some(p => p.id === id));
    if (!desc) { $('#xDesc').focus(); return toast('What was it for?'); }
    if (!(amt > 0)) { $('#xAmt').focus(); return toast('Enter the amount'); }
    if (!split.length) return toast('Pick who shares this cost');
    const d = $('#xDate').value, base = editingExp.id ? new Date(editingExp.at) : new Date();
    const at = d ? new Date(`${d}T${String(base.getHours()).padStart(2, '0')}:${String(base.getMinutes()).padStart(2, '0')}:00`).getTime() : Date.now();
    const row = editingExp.id ? rows.find(r => r.id === editingExp.id) : { id: U.uid(), kind: 'exp-expense', created: Date.now() };
    Object.assign(row, { desc: desc.slice(0, 80), amount: amt, currency: c, paidBy: $('#xPaid').value, split, at });
    await save(row);
    lastCurrency = c; await DB.setSetting('expCurrency', c);
    $('#xExpSheet').hidden = true; await render();
    toast(editingExp.id ? 'Expense updated' : 'Expense added');
  }
  async function deleteExpense() {
    const r = rows.find(x => x.id === editingExp.id);
    if (!confirm(`Delete “${r.desc}” (${fmt(r.amount, r.currency)})?`)) return;
    await remove(r); $('#xExpSheet').hidden = true; await render(); toast('Expense deleted');
  }

  // ---------- settle-up sheet ----------
  function openPayment(id, plans = []) {
    const ppl = people();
    if (ppl.length < 2) return toast('Add at least one person first');
    const p = id ? rows.find(r => r.id === id) : null;
    // suggest the first settlement that involves you
    const sug = plans.find(s => s.from === ME || s.to === ME) || plans[0];
    editingPay = p ? { ...p } : { id: null, from: sug?.from || ME, to: sug?.to || ppl.find(x => x.id !== ME).id, amount: sug?.amount || 0, currency: sug?.c || lastCurrency, at: Date.now() };
    const opts = (sel) => ppl.map(x => `<option value="${x.id}"${x.id === sel ? ' selected' : ''}>${esc(x.id === ME ? 'You' : x.name)}</option>`).join('');
    $('#xPayTitle').textContent = p ? 'Edit payment' : 'Settle up';
    $('#xFrom').innerHTML = opts(editingPay.from); $('#xTo').innerHTML = opts(editingPay.to);
    $('#xPayCur').innerHTML = curOptions(editingPay.currency);
    $('#xPayAmt').value = editingPay.amount ? (editingPay.amount / 10 ** dec(editingPay.currency)).toString() : '';
    $('#xPayDel').hidden = !p;
    $('#xPaySheet').hidden = false;
  }
  async function savePayment() {
    const from = $('#xFrom').value, to = $('#xTo').value, c = $('#xPayCur').value, amt = toMinor(parseFloat(($('#xPayAmt').value || '').replace(',', '.')) || 0, c);
    if (from === to) return toast('Pick two different people');
    if (!(amt > 0)) return toast('Enter the amount');
    const row = editingPay.id ? rows.find(r => r.id === editingPay.id) : { id: U.uid(), kind: 'exp-payment', created: Date.now(), at: Date.now() };
    Object.assign(row, { from, to, amount: amt, currency: c });
    await save(row); $('#xPaySheet').hidden = true; await render(); toast('Payment recorded');
  }
  async function deletePayment() {
    const r = rows.find(x => x.id === editingPay.id);
    if (!confirm('Delete this payment?')) return;
    await remove(r); $('#xPaySheet').hidden = true; await render(); toast('Payment deleted');
  }

  // ---------- rates sheet ----------
  function openRates(used) {
    const list = [...new Set([...(used || []), ...(showIn !== 'asis' ? [showIn] : []), 'CLP', 'ARS', 'QAR'])].filter(c => c !== 'USD');
    $('#xRateList').innerHTML = list.map(c => `<label class="xrate"><span>1 USD =</span>
        <input type="number" inputmode="decimal" step="any" data-c="${c}" value="${rate(c) ? +rate(c).toFixed(rate(c) < 10 ? 4 : 2) : ''}" placeholder="?">
        <b>${c}</b>${fxMine[c] ? `<button class="link small" data-reset="${c}">use official</button>` : '<span class="muted small">official</span>'}</label>`).join('');
    $('#xRateInfo').textContent = fx ? `Official rates from ${new Date(fx.updated).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Type your own rate (e.g. what your card charged) to use it instead.` : 'No rates downloaded yet — tap Update when you have signal, or type rates yourself.';
    $$('#xRateList [data-reset]').forEach(b => b.addEventListener('click', async (e) => { e.preventDefault(); delete fxMine[b.dataset.reset]; await DB.setSetting('expFxMine', fxMine); openRates(used); render(); }));
    $('#xRateSheet').hidden = false;
    $('#xRateSheet').dataset.used = JSON.stringify(used || []);
  }
  async function saveRates() {
    for (const inp of $$('#xRateList input')) {
      const c = inp.dataset.c, v = parseFloat((inp.value || '').replace(',', '.'));
      const official = fx?.rates?.[c];
      if (v > 0 && (!official || Math.abs(v - official) / official > 0.0005)) fxMine[c] = v;
      else if (!(v > 0) && !official) delete fxMine[c];
    }
    await DB.setSetting('expFxMine', fxMine);
    $('#xRateSheet').hidden = true; render(); toast('Rates saved');
  }

  function wire() {
    $('#xRateSave').addEventListener('click', saveRates);
    $('#xRateCancel').addEventListener('click', () => { $('#xRateSheet').hidden = true; });
    $('#xRateUpdate').addEventListener('click', async () => {
      if (!navigator.onLine) return toast('No signal — try again when you\'re online');
      toast('Updating rates…');
      const ok = await refreshRates(true);
      toast(ok ? 'Rates updated' : 'Could not update rates right now', 3000);
      openRates(JSON.parse($('#xRateSheet').dataset.used || '[]')); render();
    });
    $('#xRateSheet').addEventListener('click', (e) => { if (e.target.id === 'xRateSheet') $('#xRateSheet').hidden = true; });
    $('#xSave').addEventListener('click', saveExpense);
    $('#xCancel').addEventListener('click', () => { $('#xExpSheet').hidden = true; });
    $('#xDel').addEventListener('click', deleteExpense);
    $('#xAmt').addEventListener('input', renderSplit);
    $('#xCur').addEventListener('change', renderSplit);
    $('#xAll').addEventListener('click', () => { editingExp.split = people().map(p => p.id); renderSplit(); });
    $('#xExpSheet').addEventListener('click', (e) => { if (e.target.id === 'xExpSheet') $('#xExpSheet').hidden = true; });
    $('#xPaySave').addEventListener('click', savePayment);
    $('#xPayCancel').addEventListener('click', () => { $('#xPaySheet').hidden = true; });
    $('#xPayDel').addEventListener('click', deletePayment);
    $('#xPaySheet').addEventListener('click', (e) => { if (e.target.id === 'xPaySheet') $('#xPaySheet').hidden = true; });
  }

  async function exportData() {
    await load();
    const net = balances();
    return {
      people: people().map(p => p.id === ME ? 'You' : p.name),
      expenses: expenses().map(e => ({ date: new Date(e.at).toISOString(), desc: e.desc, amount: e.amount / 10 ** dec(e.currency), currency: e.currency, paidBy: name(e.paidBy), splitWith: e.split.map(name) })),
      payments: payments().map(p => ({ date: new Date(p.at).toISOString(), from: name(p.from), to: name(p.to), amount: p.amount / 10 ** dec(p.currency), currency: p.currency })),
      settleUp: Object.keys(net).flatMap(c => settle(net[c]).map(s => ({ from: name(s.from), to: name(s.to), amount: s.amount / 10 ** dec(c), currency: c }))),
      ...(showIn !== 'asis' && !convertNet(net, showIn).missing.length ? { settleUpIn: showIn, settleUpConverted: settle(convertNet(net, showIn).net[showIn]).map(s => ({ from: name(s.from), to: name(s.to), amount: s.amount / 10 ** dec(showIn), currency: showIn })) } : {}),
    };
  }

  return { render, wire, exportData, refreshRates, isExp: (e) => typeof e.kind === 'string' && e.kind.startsWith('exp-') };
})();
