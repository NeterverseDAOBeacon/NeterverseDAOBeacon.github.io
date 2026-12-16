/* ---------- core: shared by the pages, the service worker and the publisher ----------
   Everything private is sealed on the publishing computer or on this device with the workspace key. The server only ever holds sealed bytes.
   IndexedDB "neterverse":  kv (settings, link, keys)   docs (path -> {v, t, d})   t is the time of the last edit, d marks one still to send */
(g => {
  const te = new TextEncoder(), td = new TextDecoder(), C = g.NX_CONFIG || {}, sub = crypto.subtle;
  const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  const b64 = b => { b = new Uint8Array(b); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); };
  const un64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const b64u = b => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const random = n => crypto.getRandomValues(new Uint8Array(n));
  const err = (code, message, more) => Object.assign(new Error(message || code), { code }, more);

  /* ----- keys and sealing ----- */
  /** the workspace key (32 bytes) becomes one key that seals and one that names things without revealing them */
  async function keysOf(raw) {
    const k = await sub.importKey('raw', raw, 'HKDF', false, ['deriveKey']), h = info => ({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('neterverse-sites/v1'), info: te.encode(info) });
    return { enc: await sub.deriveKey(h('seal'), k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']), mac: await sub.deriveKey(h('name'), k, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']) };
  }
  /** sealed bytes: 1 (the format), 12 bytes of nonce, then the text. `about` ties them to their place, so two can never be swapped */
  async function seal(k, bytes, about) { const iv = random(12), c = new Uint8Array(await sub.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(about) }, k.enc, bytes)), o = new Uint8Array(13 + c.length); o[0] = 1; o.set(iv, 1); o.set(c, 13); return o; }
  async function unseal(k, b, about) { b = new Uint8Array(b); if (b[0] !== 1) throw err('sealed', 'This was made by a newer version of the app.'); try { return new Uint8Array(await sub.decrypt({ name: 'AES-GCM', iv: b.subarray(1, 13), additionalData: te.encode(about) }, k.enc, b.subarray(13))); } catch { throw err('sealed', 'This could not be opened with the key on this device.'); } }
  const nameOf = async (k, kind, what) => { const a = te.encode(kind + '\0'), b = typeof what === 'string' ? te.encode(what) : new Uint8Array(what), j = new Uint8Array(a.length + b.length); j.set(a); j.set(b, a.length); return hex(await sub.sign('HMAC', k.mac, j)).slice(0, 40); };
  const pipe = async (b, s) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer());
  const zip = b => pipe(b, new CompressionStream('gzip')), unzip = b => pipe(b, new DecompressionStream('gzip'));
  const sealDoc = async (k, p, v) => b64(await seal(k, await zip(te.encode(JSON.stringify({ p, v }))), 'doc'));
  const openDoc = async (k, c) => JSON.parse(td.decode(await unzip(await unseal(k, un64(c), 'doc'))));

  /* ----- link codes: ten characters, good once, for ten minutes ----- */
  const ABC = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  const newCode = () => { let s = ''; while (s.length < 10) for (const x of random(16)) if (x < 240 && s.length < 10) s += ABC[x % 30]; return s.slice(0, 5) + '-' + s.slice(5); };
  const cleanCode = s => String(s || '').toUpperCase().replace(/[^2-9A-HJKMNP-TV-Z]/g, '').slice(0, 10);
  /** the code gives the name it is filed under and the key that opens it; the server sees only the name */
  async function codeKeys(code) { const k = await sub.importKey('raw', te.encode(code.replace('-', '')), 'PBKDF2', false, ['deriveBits']), b = new Uint8Array(await sub.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('neterverse-sites/link/v1'), iterations: 600000 }, k, 384)); return { lookup: hex(b.subarray(0, 16)), enc: await sub.importKey('raw', b.subarray(16), 'AES-GCM', false, ['encrypt', 'decrypt']) }; }
  async function offer(raw) { const code = newCode(), k = await codeKeys(code); return { code, lookup: k.lookup, wrapped: b64(await seal(k, raw, 'link')) }; }
  const accept = async (k, wrapped) => unseal(k, un64(wrapped), 'link');

  /* ----- this device's own store ----- */
  let dbP;
  const idb = () => dbP ||= new Promise((ok, no) => { const r = indexedDB.open('neterverse', 1); r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('docs'); }; r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbP = null; }; ok(r.result); }; r.onerror = () => { dbP = null; no(err('storage', 'This device would not open its storage.')); }; });
  const tx = async (st, mode, fn) => { const d = await idb(); return new Promise((ok, no) => { const t = d.transaction(st, mode); let r; t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(err('storage', t.error?.name === 'QuotaExceededError' ? 'This device is out of space for the app.' : 'This device could not save that.')); r = fn(t.objectStore(st)); }); };
  const kv = { get: k => tx('kv', 'readonly', s => s.get(k)), set: (k, v) => tx('kv', 'readwrite', s => s.put(v, k)), del: k => tx('kv', 'readwrite', s => s.delete(k)), keys: () => tx('kv', 'readonly', s => s.getAllKeys()) };
  const docs = {
    put: rows => tx('docs', 'readwrite', s => { for (const [p, r] of rows) r ? s.put(r, p) : s.delete(p); }),
    async all() { const d = await idb(); return new Promise((ok, no) => { const m = new Map(), r = d.transaction('docs').objectStore('docs').openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return ok(m); m.set(c.key, c.value); c.continue(); }; r.onerror = () => no(err('storage', 'This device could not read its storage.')); }); }
  };
  let linkP; const link = again => (again || !linkP) ? linkP = kv.get('link').then(async l => { if (!l) { linkP = null; return null; } l.k = await keysOf(l.raw); return l; }) : linkP;

  /* ----- the server ----- */
  async function api(path, body, token) {
    const t = token ?? (await link())?.token; let r;
    try { r = await fetch(C.backend + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { 'x-nx-device': t } : {}) }, body: JSON.stringify(body || {}) }); } catch (e) { throw err('offline', 'No connection right now.', { why: String(e) }); }
    const j = await r.json().catch(() => null); if (r.ok) return j;
    throw err(j?.error || 'http_' + r.status, j?.message || (r.status >= 500 ? 'The app’s server did not answer. Try again shortly.' : 'The app’s server did not accept that.'), { status: r.status });
  }

  /* ----- the app's files: sealed, kept in the browser cache, opened as they are asked for ----- */
  const cacheKey = id => new URL('/__sealed/' + id, location.origin).href;
  let want = new Map(), soon = null;
  /** asks for many addresses in one go */
  const addressOf = id => new Promise((ok, no) => { (want.get(id) || want.set(id, []).get(id)).push([ok, no]); soon ||= setTimeout(async () => { const w = want; want = new Map(); soon = null; try { const { urls } = await api('/blobs/get', { ids: [...w.keys()] }); for (const [i, a] of w) for (const [y, n] of a) urls[i] ? y(urls[i]) : n(err('missing', 'A file of this app is no longer on the server.')); } catch (e) { for (const a of w.values()) for (const [, n] of a) n(e); } }, 12); });
  async function sealed(id) {
    const c = await caches.open('nx-sealed'), hit = await c.match(cacheKey(id)); if (hit) return hit.arrayBuffer();
    const u = await addressOf(id); let r; try { r = await fetch(u); } catch { throw err('offline', 'No connection right now.'); } if (!r.ok) throw err('missing', 'A file of this app did not download.');
    const b = await r.arrayBuffer(); await c.put(cacheKey(id), new Response(b)).catch(() => {}); return b;
  }
  /** f: {b: its sealed name, n: size, t: type, z: 1 when packed} */
  async function file(f) { const l = await link(); if (!l) throw err('unlinked', 'This device is not linked.'); const b = await unseal(l.k, await sealed(f.b), f.b); return f.z ? unzip(b) : b; }

  const app = {
    get: id => kv.get('app:' + id),
    /** asks the server for newer versions. A new one waits under next: until the app is opened again, so an open page never mixes two */
    async check() {
      const l = await link(), { apps } = await api('/apps'), out = [];
      for (const a of apps) { const cur = await kv.get('app:' + a.id), nx = await kv.get('next:' + a.id); if (cur?.v === a.v || nx?.v === a.v) { out.push(nx?.v === a.v ? nx : cur); continue; } const m = { ...JSON.parse(td.decode(await unzip(await unseal(l.k, un64(a.m), 'app:' + a.id)))), id: a.id, v: a.v }; await kv.set((cur ? 'next:' : 'app:') + a.id, m); out.push(m); }
      await kv.set('apps', out.map(m => ({ id: m.id, name: m.name, v: m.v, about: m.about || '' }))); return out;
    },
    async turn(id) { const n = await kv.get('next:' + id); if (!n) return kv.get('app:' + id); await kv.set('app:' + id, n); await kv.del('next:' + id); return n; },
    /** brings every file onto this device, so the app opens with no connection; forgets files no version uses */
    async keep(id, say) {
      const ms = [await kv.get('app:' + id), await kv.get('next:' + id)].filter(Boolean), m = ms.at(-1); if (!m) return; const c = await caches.open('nx-sealed'), have = new Set((await c.keys()).map(r => r.url.split('/').pop())), all = [...new Map(Object.values(m.files).map(f => [f.b, f])).values()], q = all.filter(f => !have.has(f.b)), total = all.reduce((n, f) => n + f.n, 0); let done = total - q.reduce((n, f) => n + f.n, 0); say?.(done, total);
      const go = async () => { while (q.length) { const f = q.shift(); await sealed(f.b); done += f.n; say?.(done, total); } }; await Promise.all([go(), go(), go(), go()]);
      const used = new Set(); for (const k of await kv.keys()) if (/^(app|next):/.test(k)) for (const f of Object.values((await kv.get(k)).files)) used.add(f.b); for (const h of have) if (!used.has(h)) await c.delete(cacheKey(h));
    },
    async size(id) { const m = await kv.get('next:' + id) || await kv.get('app:' + id); if (!m) return null; const c = await caches.open('nx-sealed'), have = new Set((await c.keys()).map(r => r.url.split('/').pop())), all = [...new Map(Object.values(m.files).map(f => [f.b, f])).values()]; return { total: all.reduce((n, f) => n + f.n, 0), here: all.filter(f => have.has(f.b)).reduce((n, f) => n + f.n, 0) }; }
  };

  /* ----- records: the last edit wins, on every device ----- */
  const sync = {
    busy: null,
    /** sends what changed here and takes what changed elsewhere. `put` receives [path, row] pairs that arrived */
    run(mem, put, say) { return this.busy ||= this.once(mem, put, say).finally(() => { this.busy = null; }); },
    async once(mem, put, say) {
      const l = await link(); if (!l) throw err('unlinked', 'This device is not linked.'); let since = await kv.get('cursor') || 0, got = 0, sent = 0;
      for (let more = true, first = true; more || first; first = false) {
        const out = []; let size = 0, left = false;
        for (const [p, r] of mem) if (r.d) { if (out.length >= 60 || size > 6e5) { left = true; break; } const c = r.v === null ? null : await sealDoc(l.k, p, r.v); size += c?.length || 0; out.push({ p, t: r.t, i: await nameOf(l.k, 'doc', p), c }); }
        const a = await api('/docs/sync', { since, docs: out.map(({ i, t, c }) => ({ i, t, c })) }), rows = [];
        for (const o of out) { const r = mem.get(o.p); if (r && r.t === o.t) { if (r.v === null) { mem.delete(o.p); rows.push([o.p, null]); } else { delete r.d; rows.push([o.p, r]); } } } sent += out.length;
        const came = [];
        for (const x of a.rows) { if (!x.c) { for (const [p, r] of mem) if (r.n === x.i || (r.n ||= await nameOf(l.k, 'doc', p)) === x.i) { if (x.t > r.t) { mem.delete(p); rows.push([p, null]); came.push([p, null]); } break; } continue; } let d; try { d = await openDoc(l.k, x.c); } catch { continue; } const r = mem.get(d.p); if (r && r.t >= x.t) continue; const n = { v: d.v, t: x.t, n: x.i }; mem.set(d.p, n); rows.push([d.p, n]); came.push([d.p, n]); }
        if (rows.length) await docs.put(rows); if (came.length) put?.(came); got += came.length; since = a.next; await kv.set('cursor', since); more = a.more || left; say?.(got, sent);
      }
      await kv.set('synced', Date.now()); return { got, sent };
    }
  };

  /* ----- the lock ----- */
  const GRACE = 4 * 60000;
  const lock = {
    async state() { const l = await kv.get('lock'); return l?.on ? { on: true, open: Date.now() - (l.last || 0) < GRACE, ...l } : { on: false, open: true }; },
    async touch() { const l = await kv.get('lock'); if (l?.on) { l.last = Date.now(); await kv.set('lock', l); } },
    async shut() { const l = await kv.get('lock'); if (l?.on) { l.last = 0; await kv.set('lock', l); } }
  };

  g.NX = { C, te, td, hex, b64, un64, b64u, random, err, keysOf, seal, unseal, nameOf, zip, unzip, sealDoc, openDoc, newCode, cleanCode, codeKeys, offer, accept, idb, kv, docs, link, api, sealed, file, app, sync, lock, forget: () => { linkP = null; } };
})(globalThis);
