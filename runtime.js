/* ---------- runtime: what an app made for Claude finds when it runs on the phone ----------
   The publisher puts this first in an app's page, so the same page runs in both places. window.claude.use(name) gives:
   db (kept on this device and synced), user, mcp (the phone's own sign-ins, and public market data that needs none), downloads (the share sheet), sample (hands a question to the Claude app), tts.
   window.claude.phone is only here: the app can hand over its alert times and open the phone settings. */
(() => {
  if (window !== window.top || !globalThis.NX) return;
  const { kv, docs, sync, lock, err, C } = NX, ROOT = new URL('../../', location.href), ME = 'me';
  const copy = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  const freeze = v => { if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const k in v) freeze(v[k]); } return v; };

  /* ----- records ----- */
  let mem = null; const subs = new Set(), snaps = new Map(), line = 'BroadcastChannel' in window ? new BroadcastChannel('nx') : null;
  const ready = docs.all().then(m => { mem = m; });
  const tell = ps => { for (const p of ps) snaps.delete(p); for (const s of subs) if (ps.some(s.hit)) s.due(); };
  if (line) line.onmessage = async e => { if (e.data?.docs) { mem = await docs.all(); tell(e.data.docs); } };
  const parts = (p, even) => { const a = String(p).split('/'); if (a.some(x => !x) || a.length % 2 !== (even ? 0 : 1)) throw new TypeError((even ? 'A document' : 'A collection') + ' path has the wrong number of parts: ' + p); return a; };
  const check = v => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw err('invalid_argument', 'A record must be an object.'); const s = JSON.stringify(v); if (s.length > 600000) throw err('invalid_argument', 'This record is too large.'); return JSON.parse(s); };
  async function write(p, v) { await ready; const was = mem.get(p), r = { v, t: Math.max(Date.now(), (was?.t || 0) + 1), d: 1, ...(was?.n ? { n: was.n } : {}) }; if (v === null && !was) return; mem.set(p, r); try { await docs.put([[p, r]]); } catch (e) { was ? mem.set(p, was) : mem.delete(p); tell([p]); throw e; } tell([p]); line?.postMessage({ docs: [p] }); later(1200); }
  const snap = p => { let s = snaps.get(p); if (!s) { const r = mem.get(p), v = r && r.v !== null ? freeze(copy(r.v)) : undefined; snaps.set(p, s = { id: p.split('/').pop(), exists: v !== undefined, data: () => v, get: k => v?.[k], metadata: { fromCache: false, hasPendingWrites: !!r?.d }, ref: null }); s.ref = doc(p); } return s; };
  const watch = (hit, get, on, bad) => { if (typeof on !== 'function') throw new TypeError('onSnapshot needs a function'); let q = false; const s = { hit, due() { if (q) return; q = true; setTimeout(() => { q = false; if (subs.has(s)) on(get()); }, 0); } }; subs.add(s); ready.then(() => s.due(), e => bad?.(e)); return () => { subs.delete(s); }; };
  const mix = (a, b) => { const o = { ...a }; for (const k of Object.keys(b)) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? mix(o[k], b[k]) : b[k]; return o; };
  function doc(p) {
    parts(p, true); return { id: p.split('/').pop(), path: p, get: async () => { await ready; return snap(p); }, set: (v, o) => write(p, o?.merge && mem?.get(p)?.v ? mix(copy(mem.get(p).v), check(v)) : check(v)), update: async v => { await ready; const r = mem.get(p); if (!r || r.v === null) throw err('not_found', 'That record does not exist.'); return write(p, mix(copy(r.v), check(v))); }, delete: () => write(p, null), collection: c => coll(p + '/' + c), onSnapshot: (on, bad) => watch(x => x === p, () => snap(p), on, bad) };
  }
  const OPS = { '==': (a, b) => a === b, '!=': (a, b) => a !== undefined && a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, in: (a, b) => b.includes(a), 'not-in': (a, b) => a !== undefined && !b.includes(a), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b) };
  const field = (v, k) => k.split('.').reduce((o, x) => o?.[x], v);
  function coll(c, f = [], by = [], max = 0) {
    const n = parts(c, false).length, pre = c + '/', inside = p => p.startsWith(pre) && p.indexOf('/', pre.length) < 0;
    const get = () => { let a = [...mem.keys()].filter(p => inside(p) && mem.get(p).v !== null).sort().map(snap).filter(s => f.every(([k, o, v]) => OPS[o](field(s.data(), k), v))); for (const [k, d] of [...by].reverse()) a.sort((x, y) => { const p = field(x.data(), k), q = field(y.data(), k); return (p < q ? -1 : p > q ? 1 : 0) * (d === 'desc' ? -1 : 1); }); if (max) a = a.slice(0, max); return { docs: a, size: a.length, empty: !a.length, forEach: g => a.forEach(g), metadata: { fromCache: false, hasPendingWrites: false } }; };
    return { path: c, id: c.split('/').pop(), parts: n, doc: id => doc(pre + (id ?? newId())), add: async v => { const d = doc(pre + newId()); await d.set(v); return d; }, where: (k, o, v) => { if (!OPS[o]) throw new TypeError('Unknown comparison ' + o); return coll(c, [...f, [k, o, v]], by, max); }, orderBy: (k, d = 'asc') => coll(c, f, [...by, [k, d]], max), limit: m => coll(c, f, by, m), get: async () => { await ready; return get(); }, onSnapshot: (on, bad) => watch(inside, get, on, bad) };
  }
  const newId = () => NX.b64u(NX.random(15)).replace(/[-_]/g, 'x');
  const db = Object.freeze({ doc, collection: c => coll(c) });

  /* ----- sync: soon after a change, when the app comes back, and each minute while it is open ----- */
  let timer, at = 0, state = { on: navigator.onLine, busy: false, last: 0, msg: '' };
  const later = ms => { clearTimeout(timer); timer = setTimeout(go, ms); }, shout = () => dispatchEvent(new CustomEvent('nx-sync', { detail: { ...state } }));
  async function go() {
    await ready; if (state.busy) return later(1500); state.busy = true; shout();
    try { await sync.run(mem, rows => { tell(rows.map(r => r[0])); line?.postMessage({ docs: rows.map(r => r[0]) }); }); state = { on: true, busy: false, last: Date.now(), msg: '' }; }
    catch (e) { state = { ...state, busy: false, on: e.code !== 'offline', msg: e.message }; if (e.code === 'unlinked') return leave('?out=1'); }
    shout(); if (document.visibilityState !== 'hidden') later(60000);
  }
  const leave = q => { location.replace(new URL('./' + (q || ''), ROOT)); };
  ready.then(() => later(400)); addEventListener('online', () => later(200));
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') { at = Date.now(); if (shade.on) document.documentElement.append(shade.el); await lock.touch(); if ([...mem?.values() || []].some(r => r.d)) go(); return; }
    const l = await lock.state(); if (!l.open) return leave('?to=' + encodeURIComponent(app) + '&at=' + encodeURIComponent(location.hash.slice(1))); shade.el.remove(); if (Date.now() - at > 8000) later(150);
  });
  setInterval(() => { if (document.visibilityState !== 'hidden') lock.touch(); }, 45000); const app = location.pathname.slice(ROOT.pathname.length).split('/')[1];
  /* hides the page in the app switcher when the lock is on */
  const shade = { on: false, el: Object.assign(document.createElement('div'), { ariaHidden: 'true' }) }; shade.el.style.cssText = `position:fixed;inset:0;z-index:2147483647;background:#08080e url(${new URL('crest.webp', ROOT)}) center/120px no-repeat`; lock.state().then(l => { shade.on = l.on; });

  /* ----- sheets: one small dialog, kept apart from the app's own styles ----- */
  const CSS = `:host{all:initial}dialog{box-sizing:border-box;width:min(520px,100vw);max-height:88dvh;overflow:auto;margin:auto auto 0;padding:22px 20px calc(20px + env(safe-area-inset-bottom));border:1px solid #4a4130;border-bottom:0;border-radius:18px 18px 0 0;background:#12121b;color:#f4eddc;font:400 17px/1.5 -apple-system,system-ui,'Segoe UI',sans-serif;max-width:100vw}dialog::backdrop{background:rgb(0 0 0/.6)}h2{margin:0 0 6px;font:600 21px/1.25 'Cinzel','Times New Roman',serif}p{margin:0 0 14px;color:#c9c1ab}ol{margin:0 0 14px;padding-left:22px;color:#c9c1ab}li{margin:4px 0}button{font:600 17px/1.2 inherit;font-family:inherit;min-height:48px;width:100%;margin-top:10px;border-radius:11px;border:1px solid #4a4130;background:#1c1c28;color:#f4eddc}button.pri{background:#e3bb5c;border-color:#e3bb5c;color:#140f05}button:disabled{opacity:.5}textarea{box-sizing:border-box;width:100%;min-height:120px;border-radius:11px;border:1px solid #5d5340;background:#08080e;color:#f4eddc;font:400 16px/1.45 inherit;font-family:inherit;padding:12px}label{display:block;margin:6px 0;font-weight:600}:focus-visible{outline:2px solid #e3bb5c;outline-offset:2px}@media(min-width:640px){dialog{margin:auto;border-bottom:1px solid #4a4130;border-radius:18px}}`;
  const el = (t, o, ...k) => { const e = Object.assign(document.createElement(t), o); e.append(...k.filter(x => x != null && x !== false)); return e; };
  function sheet(title, build) { const host = el('div', {}), root = host.attachShadow({ mode: 'open' }), d = el('dialog', {}); d.setAttribute('aria-label', title); root.append(el('style', { textContent: CSS }), d); document.body.append(host); const close = () => { d.open && d.close(); host.remove(); }; d.append(el('h2', { textContent: title }), ...build(close, d)); d.addEventListener('close', () => host.remove()); d.showModal(); return d; }

  /** there is no paid AI key in this app. The question goes to the Claude app on this phone, and the answer is pasted back */
  const sample = (input, o = {}) => new Promise((ok, no) => {
    const text = typeof input === 'string' ? input : Array.isArray(input) ? input.map(m => typeof m === 'string' ? m : `${m.role === 'assistant' ? 'Claude' : 'Me'}: ${typeof m.content === 'string' ? m.content : (m.content || []).map(c => c.text || '').join('\n')}`).join('\n\n') : [input?.system, ...(input?.messages || []).map(m => typeof m.content === 'string' ? m.content : (m.content || []).map(c => c.text || '').join('\n')), input?.prompt].filter(Boolean).join('\n\n');
    let done = false; const end = (f, v) => { if (!done) { done = true; f(v); } };
    const d = sheet('Ask Claude', close => {
      const area = el('textarea', { id: 'a', placeholder: 'Paste Claude’s answer here' }), use = el('button', { className: 'pri', textContent: 'Use this answer', disabled: true }), note = el('p', { textContent: 'Your question is ready to send to the Claude app on this phone.' });
      const fill = () => { use.disabled = !area.value.trim(); }; area.oninput = fill;
      const send = el('button', { className: 'pri', textContent: 'Copy the question and open Claude', onclick: async () => { try { await navigator.clipboard.writeText(text); note.textContent = 'Copied. Paste it into Claude, copy the answer, then come back here.'; } catch { note.textContent = 'This phone did not allow copying. Use Share instead.'; return; } send.className = ''; window.open('https://claude.ai/new', '_blank', 'noopener'); } });
      const share = navigator.share && el('button', { textContent: 'Share it another way', onclick: () => navigator.share({ text }).catch(() => {}) });
      const paste = navigator.clipboard?.readText && el('button', { textContent: 'Paste the answer', onclick: async () => { try { area.value = await navigator.clipboard.readText(); fill(); } catch { area.focus(); } } });
      use.onclick = () => { const t = area.value.trim(); o.onText?.({ text: t }); end(ok, { text: t }); close(); };
      return [note, send, share, el('label', { htmlFor: 'a', textContent: 'Claude’s answer' }), area, paste, use, el('button', { textContent: 'Cancel', onclick: close })];
    });
    d.addEventListener('close', () => end(no, err('cancelled', 'You closed the question before Claude answered.'))); o.signal?.addEventListener('abort', () => { d.close(); end(no, new DOMException('Stopped', 'AbortError')); });
  });

  const downloads = { save: ({ filename, data }) => new Promise((ok, no) => {
    const b = data instanceof Blob ? data : new Blob([data], { type: typeof data === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream' }), type = b.type || { zip: 'application/zip', csv: 'text/csv', md: 'text/markdown', json: 'application/json', ics: 'text/calendar', pdf: 'application/pdf' }[filename.split('.').pop()] || 'application/octet-stream', f = new File([b], filename, { type });
    const direct = () => { const u = URL.createObjectURL(f), a = el('a', { href: u, download: filename }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); ok({ saved: true }); };
    if (!navigator.canShare?.({ files: [f] }) || !/iPhone|iPad|Android/.test(navigator.userAgent) && navigator.maxTouchPoints < 2) return direct();
    let done = false; const d = sheet('Your file is ready', close => [el('p', { textContent: `${filename}, ${b.size > 1048576 ? (b.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b.size / 1024)) + ' KB'}` }), el('button', { className: 'pri', textContent: 'Save or share', onclick: () => navigator.share({ files: [f] }).then(() => { done = true; ok({ saved: true }); close(); }, () => {}) }), el('button', { textContent: 'Cancel', onclick: close })]); d.addEventListener('close', () => { if (!done) no(err('declined', 'The file was not saved.')); });
  }) };
  const tts = { async speak(text, o = {}) { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(String(text)); u.rate = o.rate || .96; const v = speechSynthesis.getVoices().filter(v => /^en/.test(v.lang)), best = v.find(x => /Samantha|Ava|Zoe|Evan|Premium|Enhanced/i.test(x.name)) || v.find(x => x.default); if (best) u.voice = best; return new Promise((ok, no) => { u.onend = () => ok(); u.onerror = e => e.error === 'canceled' || e.error === 'interrupted' ? ok() : no(err('unavailable', 'This phone could not read that aloud.')); speechSynthesis.speak(u); }); }, stop() { speechSynthesis.cancel(); } };
  const mcp = Object.freeze({ callTool: NX.mcp.callTool, watchTool: NX.mcp.watchTool, listTools: NX.mcp.listTools, invalidate: NX.mcp.invalidate });
  /* the one person here is the owner. Nothing in this app knows their name, so a page gets the same blanks Claude gives when a name is not available */
  const FACE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="20" fill="#e3bb5c"/><circle cx="20" cy="16" r="6.5" fill="#140f05"/><path d="M8 34a12 10 0 0 1 24 0z" fill="#140f05"/></svg>');
  const who = id => ({ id, name: '', avatarUrl: FACE, color: '#e3bb5c', email: null, isMe: id === ME, guest: false, roles: null });
  const user = Object.freeze({ id: async () => ME, isOwner: async () => true, canEdit: async () => true, can: async n => ['data.write', 'files.write', 'assets.write'].includes(n), me: async () => ({ id: ME, name: '', avatarUrl: FACE, color: '#e3bb5c', email: null, isOwner: true, canEdit: true }), profiles: async ids => Object.fromEntries([...new Set([ids].flat())].map(i => [i, who(i)])), name: async () => '', avatarUrl: async () => FACE, search: async () => [], email: async () => null });
  const kit = { db: () => db, user: () => user, mcp: () => mcp, downloads: () => downloads, sample: () => sample, tts: () => 'speechSynthesis' in window ? tts : null };

  const phone = {
    /** times: [{m, days: [{title, body} for Sunday to Saturday]}], due: where tasks are kept, to: the page an alert opens */
    async plan(p) { const was = await kv.get('plan'), same = JSON.stringify(was) === JSON.stringify(p); if (same) return; await kv.set('plan', p); if (await kv.get('push')) { const t = p.times.map(x => x.m); if (JSON.stringify(t) !== JSON.stringify((was?.times || []).map(x => x.m))) await phone.alerts(); } },
    /** tells the server which minutes to wake this phone; the words stay here */
    async alerts() { const reg = await navigator.serviceWorker.ready, s = await reg.pushManager?.getSubscription(); if (!s) return false; await NX.api('/push/on', { sub: s.toJSON(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone, times: ((await kv.get('plan'))?.times || []).map(x => x.m) }); return true; },
    state: async () => ({ ...state, waiting: [...mem?.values() || []].filter(r => r.d).length, alerts: !!await kv.get('push') }), /** can: whether a service works on the phone; via: whose sign-in it uses */ can: NX.mcp.can, via: NX.mcp.real, sync: () => go(), settings: (at = '') => leave('?settings=' + at + '&to=' + encodeURIComponent(app) + '&at=' + encodeURIComponent(location.hash.slice(1)))
  };
  Object.defineProperty(window, 'claude', { configurable: true, value: { use: async n => kit[n] ? (n === 'db' && await ready, await kit[n]()) : null, phone } });
  navigator.serviceWorker?.addEventListener('message', e => { if (typeof e.data?.go === 'string' && e.data.go) location.hash = e.data.go; });
  /* after the first opening, the rest of the app is brought over so it works with no connection; newer versions are looked for too */
  addEventListener('load', () => setTimeout(async () => { try { if (await kv.get('pushlost') || await kv.get('push')) { await phone.alerts(); await kv.del('pushlost'); } } catch { /* tried again next time */ } try { await NX.app.check(); if (!navigator.connection?.saveData) await NX.app.keep(app); } catch { /* no connection: the app already here goes on */ } }, 5000));
})();
