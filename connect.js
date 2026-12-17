/* ---------- connections: the phone's own sign-ins to Notion, ClickUp and the rest ----------
   Each service is an MCP server. The owner signs in on the service's own page (OAuth with PKCE); the sign-in is kept on this device only.
   Calls pass through the app's server because browsers may not call these services directly. It keeps no copy.
   kv: conn:<name> {url, id, token, refresh, until, at, tokenUrl, session}   oauth:<state> {name, verifier, ...} while a sign-in is open */
(g => {
  const { C, kv, api, err, b64u, random, te } = g.NX;
  const SERVERS = C.servers || {
    Notion: ['https://mcp.notion.com/mcp', 'Pages, databases and edits'], Composio: ['https://connect.composio.dev/mcp', 'GitHub, Google Calendar, Google Drive, YouTube and more'],
    ClickUp: ['https://mcp.clickup.com/mcp', 'Tasks and approvals'], Canva: ['https://mcp.canva.com/mcp', 'Designs'], Linear: ['https://mcp.linear.app/mcp', 'Issues'], 'Otter.ai': ['https://mcp.otter.ai/mcp', 'Meeting transcripts']
  };
  const tryJson = t => { try { return JSON.parse(t); } catch { return null; } };
  const call = (url, method, headers, body) => api('/proxy', { url, method, headers, body });
  const form = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();

  /* ----- signing in ----- */
  async function discover(url) {
    const u = new URL(url), at = async (o, w, p) => { for (const x of p && p !== '/' ? [`${o}/.well-known/${w}${p}`, `${o}/.well-known/${w}`] : [`${o}/.well-known/${w}`]) { const r = await call(x, 'GET', { accept: 'application/json' }).catch(e => { if (e.code === 'offline') throw e; return null; }), j = r?.status === 200 && tryJson(r.body); if (j) return j; } return null; };
    const pr = await at(u.origin, 'oauth-protected-resource', u.pathname), as = new URL(pr?.authorization_servers?.[0] || u.origin), m = await at(as.origin, 'oauth-authorization-server', as.pathname) || await at(as.origin, 'openid-configuration', as.pathname);
    if (!m?.authorization_endpoint || !m.token_endpoint) throw err('no_sign_in', 'This service did not say how to sign in. Try again later.'); return { m, scopes: pr?.scopes_supported, resource: pr?.resource || url };
  }
  /** returns the address of the service's own sign-in page */
  async function begin(name, back) {
    const url = SERVERS[name][0], { m, scopes, resource } = await discover(url); if (!m.registration_endpoint) throw err('no_sign_in', `${name} does not let new apps sign in.`);
    const reg = await call(m.registration_endpoint, 'POST', { 'content-type': 'application/json', accept: 'application/json' }, JSON.stringify({ client_name: (C.name || 'Neterverse') + ' app', redirect_uris: [back], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' })), cl = tryJson(reg.body);
    if (reg.status > 299 || !cl?.client_id) throw err('refused', `${name} did not accept this app${cl?.error_description ? ': ' + String(cl.error_description).slice(0, 140) : '. It may only allow apps it has approved.'}`);
    const state = b64u(random(24)), verifier = b64u(random(48)), challenge = b64u(await crypto.subtle.digest('SHA-256', te.encode(verifier)));
    await api('/relay/open', { state }); await kv.set('oauth:' + state, { name, url, verifier, id: cl.client_id, secret: cl.client_secret || null, tokenUrl: m.token_endpoint, resource, back, at: Date.now() });
    const a = new URL(m.authorization_endpoint), want = m.scopes_supported?.includes('offline_access') && !scopes?.includes('offline_access') ? [...scopes || [], 'offline_access'] : scopes; for (const [k, v] of Object.entries({ response_type: 'code', client_id: cl.client_id, redirect_uri: back, state, code_challenge: challenge, code_challenge_method: 'S256', resource, scope: want?.join(' ') })) if (v) a.searchParams.set(k, v); return a.href;
  }
  async function finish(state, code) {
    const o = await kv.get('oauth:' + state); if (!o) return null;
    const r = await call(o.tokenUrl, 'POST', { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, form({ grant_type: 'authorization_code', code, redirect_uri: o.back, client_id: o.id, client_secret: o.secret, code_verifier: o.verifier, resource: o.resource })), j = tryJson(r.body);
    await kv.del('oauth:' + state); if (r.status > 299 || !j?.access_token) throw err('refused', `${o.name} did not finish the sign-in. Start it again.`);
    await kv.set('conn:' + o.name, { url: o.url, id: o.id, secret: o.secret, tokenUrl: o.tokenUrl, resource: o.resource, token: j.access_token, refresh: j.refresh_token || null, until: j.expires_in ? Date.now() + j.expires_in * 1000 : 0, at: Date.now() }); return o.name;
  }
  /** a sign-in that ended in another window is picked up here */
  async function pickUp() { const got = []; for (const k of await kv.keys()) if (k.startsWith('oauth:')) { const o = await kv.get(k), state = k.slice(6); if (Date.now() - o.at > 15 * 60000) { await kv.del(k); continue; } const { body } = await api('/relay/take', { state }); const b = body && tryJson(body); if (b?.code) got.push(await finish(state, b.code)); else if (b) await kv.del(k); } return got.filter(Boolean); }
  const renewing = {};
  const renew = (name, c) => renewing[name] ||= (async () => { if (!c.refresh) throw err('needs_reauth', `Sign in to ${name} again.`); const r = await call(c.tokenUrl, 'POST', { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, form({ grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.id, client_secret: c.secret, resource: c.resource })), j = tryJson(r.body); if (r.status >= 500) throw err('server_unavailable', `${name} did not answer.`, { retryable: true }); if (!j?.access_token) { await kv.set('conn:' + name, { ...c, token: null, refresh: null }); throw err('needs_reauth', `Sign in to ${name} again.`); } const n = { ...c, token: j.access_token, refresh: j.refresh_token || c.refresh, until: j.expires_in ? Date.now() + j.expires_in * 1000 : 0 }; await kv.set('conn:' + name, n); return n; })().finally(() => { delete renewing[name]; });

  /* ----- talking: JSON-RPC, answered as JSON or as an event stream ----- */
  let seq = 0; const sess = {};
  const pick = (body, type, id) => { if (!/event-stream/.test(type || '')) { const j = tryJson(body); return Array.isArray(j) ? j.find(x => x.id === id) : j; } for (const ev of body.split(/\r?\n\r?\n/)) { const j = tryJson(ev.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n')); if (j?.id === id) return j; } return null; };
  async function rpc(name, method, params, o = {}) {
    let c = await kv.get('conn:' + name); if (!c) throw err('server_not_connected', `${name} is not connected on this device.`); if (!c.token) throw err('needs_reauth', `Sign in to ${name} again.`); if (c.until && c.until < Date.now() + 60000 && c.refresh) c = await renew(name, c);
    const id = o.note ? undefined : ++seq, s = sess[name], r = await call(c.url, 'POST', { authorization: 'Bearer ' + c.token, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(s?.id ? { 'mcp-session-id': s.id } : {}), ...(s?.v ? { 'mcp-protocol-version': s.v } : {}) }, JSON.stringify({ jsonrpc: '2.0', ...(id ? { id } : {}), method, ...(params ? { params } : {}) }));
    if (r.status === 401) { if (o.again) { await kv.set('conn:' + name, { ...c, token: null }); throw err('needs_reauth', `Sign in to ${name} again.`); } await renew(name, c); return rpc(name, method, params, { ...o, again: true }); }
    if (r.status === 404 && s?.id && method !== 'initialize') throw err('session', 'The session ended.'); if (r.status === 429) throw err('rate_limited', `${name} is busy.`, { retryable: true, retryAfterMs: (+r.headers['retry-after'] || 2) * 1000 }); if (r.status >= 500) throw err('server_unavailable', `${name} did not answer.`, { retryable: true }); if (r.status === 403) throw err('blocked_by_policy', `${name} does not allow this.`);
    if (o.note) return null; if (r.status > 299) throw err('upstream_error', `${name} answered ${r.status}.`);
    const j = pick(r.body, r.headers['content-type'], id); if (!j) throw err('upstream_error', `${name} sent an answer this app could not read.`); if (j.error) throw err('tool_error', String(j.error.message || `${name} could not do that.`).slice(0, 300)); if (method === 'initialize') sess[name] = { id: r.headers['mcp-session-id'], v: j.result?.protocolVersion }; return j.result;
  }
  const hello = name => (hello[name] ||= (async () => { await rpc(name, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'neterverse-app', version: '1.0.0' } }); await rpc(name, 'notifications/initialized', null, { note: true }).catch(() => {}); })().catch(e => { delete hello[name]; throw e; }));
  async function tool(name, t, input) { await hello(name); try { return await rpc(name, 'tools/call', { name: t, arguments: input || {} }); } catch (e) { if (e.code !== 'session') throw e; delete hello[name]; delete sess[name]; await hello(name); return rpc(name, 'tools/call', { name: t, arguments: input || {} }); } }
  const tools = async name => { await hello(name); return (await rpc(name, 'tools/list', {})).tools || []; };

  /* ----- Google's own servers do not let apps like this one sign in, so calendar and Drive go through Composio, with their answers put in the shape the pages expect ----- */
  const local = s => s && !/(Z|[+-]\d\d:?\d\d)$/.test(s) ? s.slice(0, 19) : s, zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const drive = d => ({ files: (d.files || []).map(f => ({ id: f.id, title: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, viewUrl: f.webViewLink })) });
  const VIA = {
    'Google Calendar': {
      list_events: a => ['GOOGLECALENDAR_EVENTS_LIST', { calendarId: a.calendarId || 'primary', timeMin: a.startTime || new Date().toISOString(), timeMax: a.endTime || new Date(Date.now() + 7 * 864e5).toISOString(), maxResults: a.pageSize || 25, singleEvents: true, orderBy: 'startTime' }, d => ({ events: d.items || d.events || [] })],
      create_event: a => ['GOOGLECALENDAR_CREATE_EVENT', { calendar_id: a.calendarId || 'primary', summary: a.summary, description: a.description, start_datetime: local(a.startTime), end_datetime: local(a.endTime), timezone: zone(), recurrence: a.recurrenceData, transparency: a.availability === 'AVAILABILITY_FREE' ? 'transparent' : 'opaque', visibility: a.visibility || 'default', create_meeting_room: false, exclude_organizer: true, send_updates: 'none', ...(a.overrideReminders ? { reminders: { useDefault: false, overrides: a.overrideReminders } } : {}) }, d => d.response_data || d],
      delete_event: a => ['GOOGLECALENDAR_DELETE_EVENT', { calendar_id: a.calendarId || 'primary', event_id: a.eventId, send_updates: 'none' }, d => d]
    },
    'Google Drive': {
      list_recent_files: a => ['GOOGLEDRIVE_FIND_FILE', { q: 'trashed = false', orderBy: 'modifiedTime desc', pageSize: a.pageSize || 10 }, drive],
      search_files: a => ['GOOGLEDRIVE_FIND_FILE', { q: String(a.query || '').replace(/\btitle contains\b/g, 'name contains'), pageSize: a.pageSize || 10 }, drive]
    }
  };
  /* ----- public data: no sign-in and no cost. The pages ask for it the way they ask Claude's data connection, so the answers take that shape ----- */
  const get = async u => { const r = await call(u, 'GET', { accept: '*/*' }); if (r.status === 429) throw err('rate_limited', 'The source is busy.', { retryable: true, retryAfterMs: 3000 }); if (r.status !== 200) throw err('upstream_error', 'The source answered ' + r.status + '.'); return r.body; }, nap = ms => new Promise(f => setTimeout(f, ms));
  const dayOf = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  /* arXiv asks for no more than one request every three seconds */
  const unx = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&'), tag = (e, n) => unx(new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`).exec(e)?.[1] || '').replace(/\s+/g, ' ').trim(); let arxivAt = 0;
  const PUBLIC = {
    'arxiv-org/papers/search_papers': async ({ query, sort_by = 'submittedDate', sort_order = 'descending', max_results = 12 }) => { const w = arxivAt + 3100 - Date.now(); if (w > 0) await nap(w); arxivAt = Date.now(); const x = await get(`https://export.arxiv.org/api/query?search_query=${encodeURIComponent(query)}&sortBy=${encodeURIComponent(sort_by)}&sortOrder=${encodeURIComponent(sort_order)}&max_results=${Math.min(50, +max_results || 12)}`); arxivAt = Date.now(); return { papers: [...x.matchAll(/<entry\b[\s\S]*?<\/entry>/g)].map(([e]) => ({ title: tag(e, 'title'), abs_url: tag(e, 'id').replace(/^http:/, 'https:'), published: tag(e, 'published'), summary: tag(e, 'summary'), authors: [...e.matchAll(/<name>([^<]+)<\/name>/g)].map(m => ({ name: unx(m[1]).trim() })) })) }; },
    'federalregister-gov/government-publication/search_documents': async ({ term, order = 'newest', per_page = 15 }) => JSON.parse(await get('https://www.federalregister.gov/api/v1/documents.json?' + new URLSearchParams([['conditions[term]', String(term || '')], ['order', order], ['per_page', String(Math.min(50, +per_page || 15))], ...['title', 'html_url', 'publication_date', 'abstract', 'excerpts', 'agencies', 'type'].map(f => ['fields[]', f])]))),
    'kraken-com/crypto-market-data/get_ohlc': async ({ pair, interval, limit = 60 }) => { for (let i = 0; ; i++) { const j = JSON.parse(await get(`https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=${+interval}&since=${Math.floor(Date.now() / 1000) - interval * 60 * (limit + 2)}`)), a = Object.entries(j.result || {}).find(([k, v]) => k !== 'last' && Array.isArray(v))?.[1]; if (a) return { candles: a.slice(-limit).map(([time, open, high, low, close, , , count]) => ({ time, open, high, low, close, count })) }; if (i > 2 || !/many|busy|limit/i.test(String(j.error))) throw err('upstream_error', 'The price source did not answer.', { retryable: true }); await nap(1500 * (i + 1)); } },
    'cboe-com/options-volatility-market-data/get_index_history': async ({ index, limit = 60 }) => ({ observations: (await get(`https://cdn.cboe.com/api/global/us_indices/daily_prices/${encodeURIComponent(index)}_History.csv`)).trim().split(/\r?\n/).slice(-limit).reverse().map(l => { const c = l.split(','), [m, d, y] = c[0].split('/'); return { date: `${y}-${m}-${d}`, close: +c[4] }; }) }),
    'cboe-com/options-volatility-market-data/get_daily_market_stats': async ({ date }) => ({ date, ratios: JSON.parse(await get(`https://cdn.cboe.com/data/us/options/market_statistics/daily/${encodeURIComponent(date)}_daily_options`)).ratios || [] }),
    'forexfactory-com/economic-calendar/list_events': async ({ currencies, impacts }) => { const a = JSON.parse(await get('https://nfs.faireconomy.media/ff_calendar_thisweek.json')), first = new Date(a[0]?.date || Date.now()), sun = new Date(first.getFullYear(), first.getMonth(), first.getDate() - first.getDay()), sat = new Date(sun); sat.setDate(sat.getDate() + 6); return { start_date: dayOf(sun), end_date: dayOf(sat), events: a.filter(e => currencies.includes(e.country) && impacts.includes(String(e.impact).toLowerCase())).map(e => ({ dateline: Date.parse(e.date) / 1000, currency: e.country, name: e.title, forecast: e.forecast, previous: e.previous, actual: e.actual })) }; }
  };
  async function open1(t, input) {
    if (t !== 'alexandria_library_read') throw err('not_in_manifest', 'The app cannot do that.'); const out = []; let bad = null; for (const c of input.calls || []) { const f = PUBLIC[c.provider + '/' + c.capability]; try { if (!f) throw err('not_in_manifest', 'The app does not have that source.'); out.push({ data: await f(c.options || {}) }); } catch (e) { if (e.code === 'offline') throw e; bad = e; out.push({ error: { code: e.code || 'upstream_error', message: e.message } }); } }
    if (bad && out.every(x => x.error)) throw bad; return { content: [{ type: 'text', text: JSON.stringify({ data: { alexandria: out } }) }] };
  }
  async function through(name, t, input) {
    const f = VIA[name][t]; if (!f) throw err('not_in_manifest', `${name} cannot do that from this app.`); const [slug, args, shape] = f(input || {});
    const r = await tool('Composio', 'COMPOSIO_MULTI_EXECUTE_TOOL', { sync_response_to_workbench: false, tools: [{ tool_slug: slug, arguments: JSON.parse(JSON.stringify(args)) }] }), d = r.structuredContent || tryJson((r.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n')), one = (d?.data || d)?.results?.[0], x = one?.response;
    if (r.isError || !x || x.successful === false || one.error) throw err('tool_error', String(x?.error?.message || x?.error || one?.error || `${name} could not do that.`).slice(0, 300)); const b = typeof x.data === 'string' ? tryJson(x.data) : x.data ?? x.data_preview ?? {}; return { content: [{ type: 'text', text: JSON.stringify(shape(b || {})) }] };
  }

  /* ----- what the pages ask for: answers are kept a while, as Claude keeps them ----- */
  const held = new Map(), keyOf = (s, t, i) => s + '\n' + t + '\n' + JSON.stringify(i || {});
  const real = n => VIA[n] ? 'Composio' : n, OPEN = 'Firecrawl', can = n => n === OPEN || !!SERVERS[real(n)];
  async function callTool(server, t, input, o = {}) {
    const n = real(server); if (!can(server)) throw err('server_not_connected', `${server} does not work on the phone yet.`); const k = keyOf(server, t, input), c = o.cache, h = held.get(k); if (c && !c.refresh && h && Date.now() - h.at < (c.staleTime ?? 0)) return h.r;
    const r = server === OPEN ? await open1(t, input) : VIA[server] ? await through(server, t, input) : await tool(n, t, input), at = Date.now(), out = { ...r, cache: { storedAt: new Date(at).toISOString() } }; if (c && !r.isError) { held.set(k, { r: out, at }); if (held.size > 120) held.delete(held.keys().next().value); } return out;
  }
  function watchTool(server, t, input, on, o = {}) {
    let off = false, timer; const go = async () => { if (off) return; if (document.visibilityState !== 'hidden') try { const result = await callTool(server, t, input); if (!off) on({ type: 'data', result, cache: result.cache }); } catch (error) { if (!off) on({ type: 'error', error }); } if (!off && o.refetchInterval) timer = setTimeout(go, Math.max(15000, o.refetchInterval)); }; go(); return () => { off = true; clearTimeout(timer); };
  }
  async function listTools() { const out = [{ server: OPEN, authStatus: 'ok', tools: [] }]; for (const n of [...Object.keys(SERVERS), ...Object.keys(VIA)]) { const c = await kv.get('conn:' + real(n)); if (c) out.push({ server: n, authStatus: c.token ? 'ok' : 'needs_reauth', tools: [] }); } return { servers: out }; }
  const state = async () => Promise.all(Object.entries(SERVERS).map(async ([name, [, about]]) => { const c = await kv.get('conn:' + name); return { name, about, on: !!c?.token, again: !!c && !c.token, at: c?.at }; }));
  async function drop(name) { await kv.del('conn:' + name); delete hello[name]; delete sess[name]; held.clear(); }
  async function any() { for (const k of await kv.keys()) if (k.startsWith('conn:')) return true; return false; }

  g.NX.mcp = { SERVERS, can, real, begin, finish, pickUp, callTool, watchTool, listTools, tools, state, drop, any, invalidate: async s => { for (const k of held.keys()) if (!s || k.startsWith(s + '\n')) held.delete(k); } };
})(globalThis);
