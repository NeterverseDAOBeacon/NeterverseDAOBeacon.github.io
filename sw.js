/* ---------- the part that runs when the app is closed ----------
   Keeps the shell for use offline, opens the app's sealed files as the page asks for them (app/<id>/...), and shows alerts. */
importScripts('config.js', 'core.js');
const SHELL = 'nx-shell-2661004a1e33', FILES = ['./', 'index.html', 'config.js', 'core.js', 'connect.js', 'shell.js', 'shell.css', 'runtime.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'crest.webp'];
const ROOT = new URL('./', location.href), at = p => new URL(p, ROOT).href;
const API = new URL(NX.C.backend).origin;
/** x: the few script libraries a page asks for by name, listed by the publisher */
const rules = (x = []) => `default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'${x.length ? ' blob: ' + x.join(' ') : ''}; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' ${API} data: blob:; frame-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;

addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(at(f), { cache: 'reload' })))).then(() => skipWaiting())); });
addEventListener('activate', e => { e.waitUntil((async () => { for (const k of await caches.keys()) if (k.startsWith('nx-shell-') && k !== SHELL) await caches.delete(k); await clients.claim(); })()); });

addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET') return;
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) return e.respondWith(fonts(e.request));
  if (u.origin !== location.origin || !u.href.startsWith(ROOT.href)) return;
  const p = u.pathname.slice(ROOT.pathname.length), m = /^app\/([\w-]+)\/(.*)$/.exec(p);
  if (m) return e.respondWith(serve(m[1], decodeURIComponent(m[2]) || 'index.html', e.request));
  e.respondWith(shell(p, e.request));
});
async function shell(p, req) {
  const c = await caches.open(SHELL), hit = await c.match(p === '' || req.mode === 'navigate' ? at('index.html') : at(p)); if (hit) return hit;
  return fetch(req);
}
async function fonts(req) { const c = await caches.open('nx-fonts'), hit = await c.match(req.url); if (hit) return hit; try { const r = await fetch(req.url, { mode: 'cors', credentials: 'omit' }); if (r.ok) await c.put(req.url, r.clone()); return r; } catch { return new Response('', { status: 504 }); } }

const plain = (s, t) => new Response(t, { status: s, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
async function serve(id, path, req) {
  const page = req.mode === 'navigate', top = page && req.destination === 'document';
  try {
    if (!await NX.link(page)) return page ? Response.redirect(at('./')) : plain(401, 'Not linked');
    const l = await NX.lock.state(); if (!l.open) return page ? Response.redirect(at('./?to=' + encodeURIComponent(id))) : plain(423, 'Locked');
    const m = top ? await NX.app.turn(id) : await NX.app.get(id), f = m?.files[path] || m?.files[path.replace(/\/?$/, '/index.html')]; if (!f) return plain(404, 'Not in this app');
    return new Response(await NX.file(f), { headers: { 'content-type': f.t, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...(/html/.test(f.t) ? { 'content-security-policy': rules(f.x) } : {}) } });
  } catch (e) { return top ? Response.redirect(at('./?trouble=' + encodeURIComponent(e.code || 'unknown'))) : plain(503, (e.message || 'Not available') + (e.why ? ' ' + e.why : '')); }
}

/* ----- alerts. The server sends only which alert is due; the words are kept on this device ----- */
const day = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
async function words(x) {
  if (x.k === 'test') return { title: 'Alerts are working', body: 'You will get your coach times here, even when the app is closed.', tag: 'test', to: '' };
  const plan = await NX.kv.get('plan'), now = new Date(), a = plan?.times?.find(t => t.m === x.m); if (!a) return { title: NX.C.name || 'Neterverse', body: 'A moment you set is here.', tag: 'm' + x.m, to: plan?.to || '' };
  const w = a.days[now.getDay()] || a.days[0]; let more = '';
  if (plan.due && plan.times[0].m === x.m) { let n = 0; for (const [p, r] of await NX.docs.all()) if (p.startsWith(plan.due) && r.v?.k === 'task' && r.v.st !== 'done' && !r.v.trash && r.v.due && r.v.due <= day(now)) n++; if (n) more = `\n${n === 1 ? 'One task is' : n + ' tasks are'} due today.`; }
  return { title: w.title, body: w.body + more, tag: 'm' + x.m, to: plan.to || '' };
}
addEventListener('push', e => { e.waitUntil((async () => { let x = {}; try { x = e.data?.json() || {}; } catch { /* an alert with no details still shows */ } let w; try { w = await words(x); } catch { w = { title: 'Neterverse', body: 'A moment you set is here.', tag: 'x', to: '' }; } await registration.showNotification(w.title, { body: w.body, tag: w.tag, icon: at('icon-192.png'), badge: at('icon-192.png'), data: { to: w.to } }); await NX.kv.set('pushgot', Date.now()).catch(() => {}); })()); });
addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil((async () => { const to = e.notification.data?.to || '', all = await clients.matchAll({ type: 'window', includeUncontrolled: true }), c = all.find(x => /\/app\//.test(x.url)) || all[0]; if (c) { await c.focus().catch(() => {}); c.postMessage({ go: to }); } else await clients.openWindow(at('./' + (to ? '?go=' + encodeURIComponent(to) : ''))); })()); });
addEventListener('pushsubscriptionchange', e => { e.waitUntil(NX.kv.set('pushlost', Date.now())); });
addEventListener('message', e => { if (e.data?.k === 'relink') { NX.forget(); e.ports[0]?.postMessage('ok'); } if (e.data?.k === 'push-test') e.waitUntil(words(e.data.x).then(w => e.ports[0]?.postMessage(w))); });
