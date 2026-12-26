// Cloudflare Pages worker (advanced mode) for the CBE report system.
// Serves the static app plus an API that reads and writes Google Sheets with a Google Cloud service account.
// Users sign in with their 4-digit employee ID; the password is "cbe@" + ID (organisation's choice). Roles come from the "users" tab.
//
// Pages → Settings → Variables and Secrets:
//   GOOGLE_SA        (secret) service account JSON key
//   SESSION_SECRET   (secret) 32+ random characters for signing the session cookie
//   SYSTEM_SHEET_ID  spreadsheet with tabs users, forms, state, log (see mockup/DEPLOY.md)
//   FILES_FOLDER_ID  evidence root: the "กลุ่มที่ 3 Core Business Enablers" folder (optional)
//   DRIVE_OAUTH      (secret) {"client_id","client_secret","refresh_token"} of the Google account that owns that folder.
//                    Service accounts have no Drive storage, so files in a personal Drive must be uploaded as a real account;
//                    without it the service account is used (works only on a Shared Drive).
//   CUR_FY           current fiscal year (default 2570)
//   LINE_CHANNEL_SECRET (secret) Messaging API channel secret: checks webhook signatures
//   LINE_CHANNEL_TOKEN  (secret) long-lived channel access token: sends messages
//   LINE_ADD_URL     add-friend link of the LINE Official Account (https://line.me/R/ti/p/@...)
//   CRON_KEY         (secret) shared with the GitHub Actions job that calls /api/notify every morning
//   BACKUP_FOLDER_ID folder for the monthly backup (default: "CBE สำรองข้อมูล" in My Drive of the DRIVE_OAUTH account)
//   GUIDE_SHEET_ID   last year's consolidated report (one tab per part) shown as a writing guide (default: the 2569 sheet)
//   GEMINI_API_KEY   (secret) Google Gemini API key for the reporters' writing assistant (optional; paid tier: data not used for training)
//   GEMINI_TIER      'paid' hides the free-tier notice (free tier: Google may use the text to improve its products)
//   GEMINI_MODEL     Gemini model (default gemini-flash-latest) · GEMINI_DAILY_CALLS cap per day (default 800), 40 per person
//   AI               Workers AI binding (Settings → Bindings) for the กปม. AI pre-check (optional)
//   AI_MODEL         Workers AI text model (default @cf/google/gemma-4-26b-a4b-it)
//   AI_DAILY_NEURONS stop calling the AI after this many Neurons per UTC day (default 8000 of the free 10,000)

const IND_PARTS = { CG: ['CG'], SP: ['SP'], RM: ['RM'], SCM: ['SM', 'CM'], DT: ['DT'], HCM: ['HCM'], KMIM: ['KM', 'IM'], IA: ['IA'] };
// pfb: กปม. feedback on a level's plans (key IND|PART|code|lv → { p, g, at }); pfsent: when it was sent to the form's reporters (IND|PART → { at, t, n })
// prv: กปม. review mark per level in plan review ('ok' | 'fix'); snap: what a level looked like when กปม. returned the report (R|key) or sent plan feedback (P|key)
const STORES = ['patch', 'wf', 'wfnote', 'tri', 'trinote', 'unlock', 'cfg', 'ai', 'pfb', 'pfsent', 'prv', 'snap'];
const WF = ['draft', 'submitted', 'approved', 'returned'];
const MONTHS = ['ต.ค.', 'พ.ย.', 'ธ.ค.', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.'];
const SUM_TAB = "'1.สรุปรายงานผู้บริหาร'", FORM_TAB = "'2.ผลตามเกณฑ์และ GAP'";
const MONTH_COLS = [...'GHIJKLMNOPQR'];
const FILE_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
const INLINE = ['pdf', 'png', 'jpg', 'jpeg'];
const MAX_FILE = 10 * 1024 * 1024, TTL = 60e3, FORM_TTL = 10 * 60e3;
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets/', DRIVE = 'https://www.googleapis.com/drive/v3/files/';

export default {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname, fy = +(env.CUR_FY || 2570);
    try {
      if (path.startsWith('/tools/') || path.startsWith('/.test/')) return new Response('Not found', { status: 404 });
      if (path === `/data-${fy}.js`) {
        try { const t0 = Date.now(), g0 = STATS.google, w0 = STATS.ms429, body = await boot(req, env, fy), ms = Date.now() - t0;
          // Server-Timing shows in the browser's DevTools (Network → data-xxxx.js → Timing); slow boots are logged for Cloudflare's log stream
          if (ms > 3000) console.warn('slow boot', JSON.stringify({ ms, google: STATS.google - g0, wait429: Math.round(STATS.ms429 - w0) }));
          return new Response(body, { headers: { 'content-type': 'text/javascript; charset=utf-8', ...noStore, 'server-timing': `boot;dur=${ms}, google;desc="calls ${STATS.google - g0}", quota;desc="429 wait";dur=${Math.round(STATS.ms429 - w0)}` } });
        } catch (e) {
          if (!e.status) { console.error('boot', e.stack || e); return js('window.CBE_API=' + JSON.stringify({ error: 'ระบบโหลดข้อมูลไม่สำเร็จชั่วคราว กรุณาลองใหม่', retry: true }) + ';'); } // never a silent drop back to the sign-in page
          return js('window.CBE_API=' + JSON.stringify(e.status === 401 ? { login: true, error: '' } : { error: e.message }) + ';');
        }
      }
      if (path === '/data.js' || path === '/history.js' || path === '/history-axes.js') { try { return await archive(req, env, { '/data.js': 'ARCHIVE', '/history.js': 'HISTORY', '/history-axes.js': 'HISTORY_AXES' }[path]); } catch (e) { if (e.status !== 401) throw e; return js(''); } }
      if (path === '/api/login' && req.method === 'POST') return await login(req, env);
      if (path === '/api/logout' && req.method === 'POST') return json({ ok: true }, 200, { 'set-cookie': SESSION + '=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
      if (path === '/api/role' && req.method === 'POST') return await switchRole(req, env);
      if (path === '/api/password' && req.method === 'POST') return await changePassword(req, env, ctx);
      if (path === '/api/password/reset' && req.method === 'POST') return json(await resetPassword(req, env, ctx));
      if (path === '/api/save' && req.method === 'POST') return json(await save(req, env, fy, ctx));
      if (path === '/api/theme' && req.method === 'GET') return json({ off: await cached('festOff:' + fy, 60e3, async () => !!((await loadState(env, fy)).st.cfg.fest || {}).off) }); // public: the sign-in page asks it on festival days only
      if (path === '/api/guide' && req.method === 'GET') return json(await guide(req, env));
      if (path === '/api/ai/write' && req.method === 'POST') return json(await aiWrite(req, env, fy));
      if (path === '/api/ai/check' && req.method === 'POST') return json(await aiCheck(req, env, fy, ctx));
      if (path === '/api/ai/plan' && req.method === 'POST') return json(await aiPlan(req, env, fy, ctx));
      if (path === '/api/line/webhook' && req.method === 'POST') return await lineWebhook(req, env, fy);
      // config check for setup: booleans only, never values
      if (path === '/api/line/webhook' && req.method === 'GET') return json({ secret: !!env.LINE_CHANNEL_SECRET, token: !!env.LINE_CHANNEL_TOKEN, addUrl: !!env.LINE_ADD_URL, cronKey: !!env.CRON_KEY });
      if (/^\/api\/line\/(code|status|unlink|test|announce)$/.test(path) && req.method === 'POST') return json(await lineApi(req, env, path.slice(10)));
      if (path === '/api/issue' && req.method === 'POST') return json(await issueNew(req, env));
      if (path === '/api/issue/list' && req.method === 'GET') return json(await issueList(req, env));
      if (path === '/api/issue/done' && req.method === 'POST') return json(await issueDone(req, env));
      if (path === '/api/issue/to' && req.method === 'POST') return json(await issueTo(req, env));
      if (path === '/api/issue/img' && req.method === 'GET') return await issueImg(req, env);
      if (path === '/api/notify' && req.method === 'POST') return json(await notify(req, env, fy));
      if (path === '/api/backup' && req.method === 'POST') return json(await backup(req, env));
      if (path === '/api/export' && req.method === 'GET') return await exportForm(req, env, fy);
      if (path === '/api/file' && req.method === 'POST') return json(await upload(req, env, fy));
      if (path.startsWith('/api/file/')) return await download(req, env, fy, path.slice(10));
      if (path.startsWith('/api/')) return new Response('Not found', { status: 404 });
      return env.ASSETS.fetch(req);
    } catch (e) {
      if (!e.status) console.error(e.stack || e);
      if (!e.status && e.google) return json({ error: 'ระบบไม่ว่างชั่วคราว ลองใหม่อีกครั้ง' }, 503, { 'retry-after': '5' }); // Google busy: the page keeps the edits and retries
      return json({ error: e.status ? e.message : 'ระบบขัดข้อง ลองใหม่อีกครั้ง' }, e.status || 500);
    }
  }
};

/* ---------- helpers ---------- */
const enc = new TextEncoder(), dec = new TextDecoder();
const noStore = { 'cache-control': 'no-store' };
const json = (o, status = 200, extra) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...noStore, ...extra } });
const js = s => new Response(s, { headers: { 'content-type': 'text/javascript; charset=utf-8', ...noStore } });
function fail(status, message, why) { const e = new Error(message); e.status = status; if (why) e.why = why; throw e; }
const b64url = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const memo = {}; // per-isolate cache; every isolate refreshes on its own
// No sharing of in-flight fetches between requests: on Cloudflare a request may not await I/O started by another request
async function cached(key, ttl, fn) {
  const m = memo[key];
  if (m && Date.now() - m.at < ttl) return m.v;
  const v = await fn();
  memo[key] = { at: Date.now(), v };
  return v;
}
const STATS = { google: 0, wait429: 0, ms429: 0 };
// Bangkok time: month index in the fiscal year (ต.ค. = 0) and the log timestamp
function bkk() { return new Date(Date.now() + 7 * 3600e3); }
const fyMonth = d => (d.getUTCMonth() + 3) % 12;
function stamp() { const d = bkk(); return `${d.getUTCDate()} ${MONTHS[fyMonth(d)]} ${d.getUTCFullYear() + 543} ${d.toISOString().slice(11, 16)}`; }
// Reporting deadline: the 5th of a calendar month (mo from 0), or the first working day after it when the 5th is a weekend or holiday.
// TH_HOL = fixed-date public holidays (one on a weekend is made up on Monday); hol = days added by กปม. (cfg "hol" { 'YYYY-MM-DD': name })
// Same code in _worker.js and index.html; tests/mockup/cycle_test.js compares them
var TH_HOL = ['01-01', '04-06', '04-13', '04-14', '04-15', '05-04', '06-03', '07-28', '08-12', '10-13', '10-23', '12-05', '12-10', '12-31'];
function dueDay(y, mo, hol) {
  var d = new Date(Date.UTC(y, mo, 5)), iso = function (x) { return x.toISOString().slice(0, 10); }, fix = function (n) { return TH_HOL.indexOf(iso(new Date(+d - n * 864e5)).slice(5)) >= 0; };
  for (var i = 0; i < 31; i++, d = new Date(+d + 864e5)) {
    var w = d.getUTCDay();
    if (w !== 0 && w !== 6 && !fix(0) && !(w === 1 && (fix(1) || fix(2))) && !(hol && hol[iso(d)])) break;
  }
  return iso(d);
}
// Months before this one are closed; last month stays open until its reporting deadline (dueDay)
// cfg "rep" (set by กปม.) reopens earlier months until a day, e.g. { m: 0, to: '2027-01-05' } = report ต.ค.–ธ.ค. until 5 ม.ค. 2570
// LINE reminders keep the normal cycle (normal = true); edit checks and the page do not
function openFrom(st, normal) {
  const d = bkk(), m = fyMonth(d), cfg = (st && st.cfg) || {}, base = d.toISOString().slice(0, 10) <= dueDay(d.getUTCFullYear(), d.getUTCMonth(), cfg.hol) ? Math.max(0, m - 1) : m, r = !normal && cfg.rep;
  return r && Number.isInteger(r.m) && r.m >= 0 && r.to && d.toISOString().slice(0, 10) <= r.to ? Math.min(base, r.m) : base;
}

/* ---------- sign-in: employee ID + "cbe@ID", HMAC-signed session cookie ---------- */
const SESSION = 'cbe_session', SESSION_HOURS = 8, MAX_FAILS = 5, LOCK_MS = 15 * 60e3;
const FAILS = {}; // per isolate: "id|ip" → { n, until }; pair with a Cloudflare rate-limiting rule on /api/login
function hmacKey(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET is missing or shorter than 32 characters');
  return cached('hmac', Infinity, () => crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
}
async function sessionId(req, env) {
  const m = new RegExp('(?:^|;\\s*)' + SESSION + '=([^;]+)').exec(req.headers.get('cookie') || '');
  if (!m) fail(401, 'กรุณาเข้าสู่ระบบ');
  const [p, s] = m[1].split('.');
  const key = await hmacKey(env);
  let body = null;
  try { if (await crypto.subtle.verify('HMAC', key, unb64url(s || ''), enc.encode(p))) body = JSON.parse(dec.decode(unb64url(p))); } catch (e) { /* malformed cookie */ }
  if (!body || body.exp < Date.now()) fail(401, 'หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบใหม่');
  return body;
}
// Browsers send SameSite=Strict cookies only from this site; the Origin check also blocks forms posted from elsewhere
function sameOrigin(req) { const o = req.headers.get('origin'); if (o && o !== new URL(req.url).origin) fail(403, 'คำขอไม่ได้มาจากหน้าระบบ'); }
async function login(req, env) {
  sameOrigin(req);
  const b = await req.json().catch(() => ({})), id = str(b.id), slot = id + '|' + (req.headers.get('cf-connecting-ip') || ''), now = Date.now();
  let f = FAILS[slot];
  if (f && f.until > now) fail(429, 'ใส่รหัสผ่านผิดหลายครั้ง ลองใหม่อีกครั้งใน 15 นาที');
  if (f && f.until) f = null; // lock expired
  const u = (await system(env)).users[id], a = u ? await authRow(env, id, true) : null;
  if (!/^\d{4}$/.test(id) || !u || !(await pwMatches(id, a, String(b.password || '')))) {
    const n = (f ? f.n : 0) + 1;
    FAILS[slot] = { n, until: n >= MAX_FAILS ? now + LOCK_MS : 0 };
    fail(401, 'รหัสพนักงานหรือรหัสผ่านไม่ถูกต้อง');
  }
  delete FAILS[slot];
  checkUser(u);
  // Several roles: ask which one first (password already checked; nothing is issued until a role is chosen)
  if (u.roles.length > 1 && !Number.isInteger(b.r)) return json({ choose: u.roles.map((x, i) => ({ r: i, label: roleLabel(x) })), name: u.name });
  const cu = asRole(u, b.r);
  await appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', [[stamp(), id, label(cu), 'เข้าสู่ระบบ']]);
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', ...noStore });
  h.append('set-cookie', await sessionCookie(env, id, cu.r, a && a.pv)); h.append('set-cookie', LIVE_COOKIE);
  return new Response(JSON.stringify({ ok: true, name: cu.name, role: roleLabel(cu), mustChange: !(a && a.hash) }), { headers: h });
}
// pv = password version: changing or resetting a password ends every session issued before it
// Readable marker (no secret): tells the page it is the live system, so a failed data load shows an error instead of the mock-up sign-in
const LIVE_COOKIE = 'cbe_live=1; Path=/; Secure; SameSite=Lax; Max-Age=31536000';
async function sessionCookie(env, id, r, pv) {
  const p = b64url(enc.encode(JSON.stringify({ id, r, pv: pv || '', exp: Date.now() + SESSION_HOURS * 3600e3 })));
  const token = p + '.' + b64url(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(p)));
  return `${SESSION}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`;
}
async function switchRole(req, env) {
  sameOrigin(req);
  const s = await sessionId(req, env), u = (await system(env)).users[s.id], b = await req.json().catch(() => ({}));
  if (!u) fail(401, 'บัญชีนี้ถูกยกเลิกแล้ว');
  if (!Number.isInteger(b.r) || b.r < 0 || b.r >= u.roles.length) fail(400, 'ไม่มีบทบาทนี้');
  const cu = asRole(u, b.r); checkUser(cu);
  await appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', [[stamp(), u.id, label(cu), 'สลับบทบาทเป็น ' + roleLabel(cu)]]);
  return json({ ok: true }, 200, { 'set-cookie': await sessionCookie(env, u.id, cu.r, s.pv) });
}

/* ---------- Google APIs (service account) ---------- */
function gToken(env) {
  return cached('gtoken', 50 * 60e3, async () => {
    const sa = JSON.parse(env.GOOGLE_SA), now = Math.floor(Date.now() / 1000);
    const part = o => b64url(enc.encode(JSON.stringify(o)));
    const unsigned = part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({ iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
      scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive' });
    const der = Uint8Array.from(atob(sa.private_key.replace(/-----[A-Z ]+-----|\s/g, '')), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, RS256, false, ['sign']);
    const assertion = unsigned + '.' + b64url(await crypto.subtle.sign(RS256, key, enc.encode(unsigned)));
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + assertion });
    if (!r.ok) throw new Error('Google token ' + r.status + ': ' + await r.text());
    return (await r.json()).access_token;
  });
}
// Evidence files go through the folder owner's account when DRIVE_OAUTH is set
function driveToken(env) {
  if (!env.DRIVE_OAUTH) return gToken(env);
  return cached('dtoken', 50 * 60e3, async () => {
    const o = JSON.parse(env.DRIVE_OAUTH);
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: o.client_id, client_secret: o.client_secret, refresh_token: o.refresh_token, grant_type: 'refresh_token' }).toString() });
    if (!r.ok) throw new Error('Drive token ' + r.status + ': ' + await r.text());
    return (await r.json()).access_token;
  });
}
// Google caps requests per minute for the one service account every user shares: rate-limit and transient errors are retried twice
async function g(env, url, { json: body, headers, drive, ...init } = {}) {
  let r;
  for (let n = 0; ; n++) {
    r = await fetch(url, { ...init, body: body ? JSON.stringify(body) : init.body,
      headers: { authorization: 'Bearer ' + await (drive ? driveToken(env) : gToken(env)), ...(body ? { 'content-type': 'application/json' } : {}), ...headers } });
    // 429 = the service account's per-minute Sheets quota (shared by every user): wait longer than for a 5xx blip
    STATS.google++;
    if (r.ok || n >= (r.status === 429 ? 4 : 2) || ![429, 500, 502, 503].includes(r.status)) break;
    const wait = (r.status === 429 ? 1500 * 2 ** n : 500 * (n + 1)) + Math.random() * 600;
    if (r.status === 429) { STATS.wait429++; STATS.ms429 += wait; console.warn('google 429, retry in', Math.round(wait), 'ms', url.split('?')[0]); }
    await new Promise(z => setTimeout(z, wait));
  }
  if (!r.ok) throw Object.assign(new Error('Google ' + r.status + ' ' + url.split('?')[0] + ': ' + (await r.text()).slice(0, 300)), { google: r.status });
  return r;
}
async function getRanges(env, id, ranges) {
  const q = ranges.map(r => 'ranges=' + encodeURIComponent(r)).join('&');
  return (await (await g(env, `${SHEETS}${id}/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE`)).json()).valueRanges.map(v => v.values || []);
}
// RAW keeps text like "=..." from becoming a formula
async function putRanges(env, id, data) { if (data.length) await g(env, `${SHEETS}${id}/values:batchUpdate`, { method: 'POST', json: { valueInputOption: 'RAW', data } }); }
async function appendRows(env, id, range, values) {
  if (values.length) await g(env, `${SHEETS}${id}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', json: { values } });
}

/* ---------- passwords: tab auth = A id | B hash | C salt | D iterations | E changed at | F version ----------
   No row (or an empty hash) = the default password, which must be replaced at first sign-in.
   PBKDF2-SHA256 with a random salt; iterations kept per row so PBKDF2_ITER can be raised later. */
const PW_ITER = env => Math.min(100000, Math.max(10000, +env.PBKDF2_ITER || 20000));
function authRows(env, fresh) {
  if (fresh) delete memo.auth;
  return cached('auth', TTL, async () => {
    let rows;
    try { [rows] = await getRanges(env, env.SYSTEM_SHEET_ID, ['auth!A2:F']); }
    catch (e) { // first use: create the tab
      await g(env, `${SHEETS}${env.SYSTEM_SHEET_ID}:batchUpdate`, { method: 'POST', json: { requests: [{ addSheet: { properties: { title: 'auth' } } }] } });
      await putRanges(env, env.SYSTEM_SHEET_ID, [{ range: 'auth!A1:F1', values: [['id', 'hash', 'salt', 'iterations', 'changed_at', 'version']] }]);
      rows = [];
    }
    return rows.map((r, i) => ({ row: i + 2, id: str(r[0]), hash: str(r[1]), salt: str(r[2]), iter: +r[3] || 0, at: str(r[4]), pv: str(r[5]) })).filter(r => r.id);
  });
}
const authRow = async (env, id, fresh) => (await authRows(env, fresh)).find(r => r.id === id) || null;
const b64 = u8 => btoa(String.fromCharCode(...u8)), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function pbkdf2(pw, salt, iter) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return b64(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, k, 256)));
}
function sameStr(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
async function pwMatches(id, a, pw) {
  if (!a || !a.hash) return pw === 'cbe@' + id;
  return sameStr(await pbkdf2(pw, unb64(a.salt), a.iter), a.hash);
}
function pwProblem(id, pw) {
  if (pw.length < 8) return 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร';
  if (pw.length > 64) return 'รหัสผ่านยาวเกิน 64 ตัวอักษร';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'รหัสผ่านต้องมีทั้งตัวอักษรภาษาอังกฤษและตัวเลข';
  if (pw === 'cbe@' + id || pw.includes(id)) return 'รหัสผ่านต้องไม่ใช่รหัสเริ่มต้นและไม่มีรหัสพนักงานอยู่ในนั้น';
  return '';
}
async function authWrite(env, id, patch) {
  const a = await authRow(env, id, true), r = Object.assign({ id, hash: '', salt: '', iter: '', at: '', pv: '' }, a || {}, patch);
  const v = [[r.id, r.hash, r.salt, r.iter ? String(r.iter) : '', r.at, r.pv]];
  if (a) await putRanges(env, env.SYSTEM_SHEET_ID, [{ range: `auth!A${a.row}:F${a.row}`, values: v }]);
  else await appendRows(env, env.SYSTEM_SHEET_ID, 'auth!A:F', v);
  delete memo.auth;
}
async function changePassword(req, env, ctx) {
  sameOrigin(req);
  const s = await sessionId(req, env), u = await me(req, env, true), b = await req.json().catch(() => ({}));
  const cur = String(b.current || ''), next = String(b.next || ''), a = await authRow(env, u.id, true);
  if (!(await pwMatches(u.id, a, cur))) fail(400, 'รหัสผ่านปัจจุบันไม่ถูกต้อง');
  const bad = pwProblem(u.id, next); if (bad) fail(400, bad);
  if (next === cur) fail(400, 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม');
  const salt = crypto.getRandomValues(new Uint8Array(16)), iter = PW_ITER(env), pv = String(Date.now());
  await authWrite(env, u.id, { hash: await pbkdf2(next, salt, iter), salt: b64(salt), iter, at: stamp(), pv });
  await appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', [[stamp(), u.id, label(u), 'เปลี่ยนรหัสผ่าน']]);
  ctx.waitUntil(pwNotice(env, u.id, new URL(req.url).origin, 'changed').catch(e => console.error('pw line', e.message)));
  return json({ ok: true }, 200, { 'set-cookie': await sessionCookie(env, u.id, s.r, pv) });
}
// กปม. puts a user back on the default password (forgotten password); their open sessions end
async function resetPassword(req, env, ctx) {
  sameOrigin(req);
  const u = await me(req, env), b = await req.json().catch(() => ({})), id = str(b.id);
  if (u.role !== 'audit') fail(403, 'เฉพาะ กปม.');
  const t = (await system(env)).users[id]; if (!t) fail(404, 'ไม่พบรหัสพนักงานนี้ในระบบ');
  await authWrite(env, id, { hash: '', salt: '', iter: '', at: stamp(), pv: String(Date.now()) });
  await appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', [[stamp(), u.id, label(u), 'รีเซ็ตรหัสผ่านของ ' + id + (t.name ? ' ' + t.name : '')]]);
  ctx.waitUntil(pwNotice(env, id, new URL(req.url).origin, 'reset').catch(e => console.error('pw line', e.message)));
  return { ok: true, name: t.name || '' };
}
async function pwNotice(env, id, origin, kind) {
  if (!env.LINE_CHANNEL_TOKEN) return;
  const r = (await lineRows(env)).find(x => x.id === id && x.user); if (!r) return;
  const reset = kind === 'reset';
  await linePush(env, r.user, [flex(reset ? 'กปม. รีเซ็ตรหัสผ่านของคุณ' : 'รหัสผ่านถูกเปลี่ยนแล้ว', bubble({ tone: reset ? C.warn : C.blue, tag: 'ความปลอดภัย', eyebrow: thDay(todayIso()) + ' · ' + stamp().slice(-5) + ' น.',
    title: reset ? 'รีเซ็ตรหัสผ่านแล้ว' : 'เปลี่ยนรหัสผ่านแล้ว', sub: 'รหัสพนักงาน ' + id,
    body: [txt(reset ? 'กปม. รีเซ็ตรหัสผ่านตามคำขอ เข้าระบบด้วยรหัสเริ่มต้น แล้วตั้งรหัสผ่านใหม่ทันที' : 'รหัสผ่านบัญชี CBE ของคุณถูกเปลี่ยน อุปกรณ์อื่นที่เข้าระบบค้างไว้ถูกออกจากระบบแล้ว', { wrap: true, color: C.ink }),
      txt('ถ้าไม่ใช่คุณ ติดต่อ กองประเมินผล 343 ทันที', { wrap: true, size: 'xs', color: C.bad, margin: 'md', weight: 'bold' })], url: origin }))], 'pw|' + id + '|' + Date.now());
}

/* ---------- system spreadsheet: users, form ids, workflow state, audit log ---------- */
const str = v => v == null ? '' : String(v).trim();
function system(env) {
  return cached('system', TTL, async () => {
    const [users, forms] = await getRanges(env, env.SYSTEM_SHEET_ID, ['users!A2:E', 'forms!A2:C']);
    const byId = {};
    users.forEach(r => {
      const id = str(r[0]); if (!id) return;
      const x = { role: str(r[1]).toLowerCase(), ind: str(r[2]).toUpperCase() || null, part: str(r[3]).toUpperCase() || null };
      const u = byId[id] = byId[id] || { id, name: '', roles: [] };
      if (!u.name) u.name = str(r[4]);
      if (!u.roles.some(y => y.role === x.role && y.ind === x.ind && y.part === x.part)) u.roles.push(x);
    });
    // Rows with a valid role come first; the first one is the default, invalid rows only matter when nothing else is valid
    Object.values(byId).forEach(u => { const ok = u.roles.filter(roleOk); if (ok.length) u.roles = ok; Object.assign(u, u.roles[0]); });
    return { users: byId, forms: forms.filter(r => str(r[1]) && str(r[2])).map(r => ({ fy: +r[0] || 0, code: str(r[1]), id: str(r[2]) })) };
  });
}
const roleOk = x => x.role === 'audit' || x.role === 'exec' || (x.role === 'reporter' && !!IND_PARTS[x.ind] && (!x.part || IND_PARTS[x.ind].includes(x.part)));
function checkUser(u) {
  if (!roleOk(u)) fail(403, `รหัสพนักงาน ${u.id} ยังไม่ได้กำหนดสิทธิ์ในระบบ ติดต่อ กปม.`);
}
const rolesOf = u => u.roles || [u];
const roleLabel = x => x.role === 'audit' ? 'กปม.' : x.role === 'exec' ? 'ผู้บริหาร' : 'ผู้รายงาน ' + (x.part || x.ind);
// The role in use for this session; `self` lists indicators the person reports, which they may not review as กปม.
function asRole(u, r) {
  const i = Number.isInteger(r) && r >= 0 && r < u.roles.length ? r : 0;
  return Object.assign({}, u, u.roles[i], { r: i, self: [...new Set(u.roles.filter(x => x.role === 'reporter').map(x => x.part ? x.ind + '|' + x.part : x.ind))] });
}
const SELF_MSG = 'ตัวชี้วัดที่ท่านรายงานเอง ต้องให้ กปม. ท่านอื่นตรวจ';
// self holds what the person reports: a whole indicator ("RM") or one form ("SCM|SM"). Reporting SM blocks reviewing SM, not CM.
// Without a form (e.g. a key for the whole SCM) any form the person reports counts, to stay on the safe side.
const isSelf = (u, ind, part) => u.role === 'audit' && (u.self || []).some(x => x === ind || (x.startsWith(ind + '|') && (!part || x === ind + '|' + part)));
// A user removed from the "users" tab loses access within a minute (system() cache), even with a valid cookie
// allowMust: the few calls a user may make before replacing the default password (boot, archive files, change itself)
async function me(req, env, allowMust) {
  const s = await sessionId(req, env), base = (await system(env)).users[s.id];
  if (!base) fail(401, 'บัญชีนี้ถูกยกเลิกแล้ว');
  let a = await authRow(env, s.id);
  if ((s.pv || '') !== (a && a.pv || '')) a = await authRow(env, s.id, true); // this isolate's copy may be older than the cookie
  if ((s.pv || '') !== (a && a.pv || '')) fail(401, 'รหัสผ่านถูกเปลี่ยนแล้ว กรุณาเข้าสู่ระบบใหม่');
  if (!(a && a.hash) && !allowMust) fail(403, 'กรุณาตั้งรหัสผ่านใหม่ก่อนใช้งาน');
  const u = asRole(base, s.r);
  checkUser(u);
  u.mustChange = !(a && a.hash);
  return u;
}
const label = u => (u.name || roleLabel(u)) + (u.roles && u.roles.length > 1 ? ' (' + roleLabel(u) + ')' : '');
// One row per (fy, store, key): A fy | B store | C key | D JSON value | E by | F at
async function loadState(env, fy, pre) {
  const rows = pre || (await getRanges(env, env.SYSTEM_SHEET_ID, ['state!A2:D']))[0], st = {}, at = {};
  STORES.forEach(s => { st[s] = {}; });
  rows.forEach((r, i) => {
    const s = str(r[1]), k = str(r[2]);
    if (+r[0] !== fy || !st[s] || !k) return;
    at[s + '\n' + k] = i + 2;
    if (r[3] === '' || r[3] == null) delete st[s][k]; else st[s][k] = JSON.parse(r[3]);
  });
  return { st, at };
}
// Reporters get only their own indicator's state: keys "IND", "IND:…", "IND|…", or finding ids "R1|IND|…"
function stateFor(u, st) {
  if (u.role !== 'reporter') return st;
  const mine = k => k === u.ind || k.startsWith(u.ind + ':') || k.startsWith(u.ind + '|') || k.split('|')[1] === u.ind, out = {};
  STORES.forEach(s => { out[s] = {}; Object.keys(st[s] || {}).filter(mine).forEach(k => { out[s][k] = st[s][k]; }); });
  out.cfg = st.cfg; // plan-entry windows apply to every reporter
  out.ai = {}; // AI pre-check results are for กปม. only
  out.prv = {}; out.snap = {}; // review marks and snapshots are กปม.'s working notes
  // plan feedback: only what กปม. has sent, not drafts
  Object.keys(out.pfb).forEach(k => { const sn = (st.pfsent || {})[k.split('|').slice(0, 2).join('|')]; if (!sn || !(out.pfb[k].at <= sn.at)) delete out.pfb[k]; });
  return out;
}

/* ---------- report forms (one Google Sheet per part, same layout as the Excel forms) ---------- */
const COL = c => [...c].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
// Same reading as tools/newforms-to-json.ps1; row / mrRows remember where each level sits so results can be written back
function parseForm(sum, rows) {
  const cell = (r, c) => str((r || [])[COL(c)]).replace(/\r/g, '');
  const num = v => { if (v === '') return null; const n = Number(v); return isNaN(n) ? null : n; };
  const targets = {}, sumRows = {}, subs = [];
  sum.forEach((r, i) => { const a = cell(r, 'A'); if (i + 1 >= 13 && /^\d/.test(a)) { targets[a] = num(cell(r, 'D')); sumRows[a] = i + 1; } });
  let sub = null, lv = null, m;
  for (let i = 6; i <= rows.length; i++) {
    const r = rows[i - 1], B = cell(r, 'B');
    if ((m = /^(.*?)\s*\(น้ำหนัก ([\d.]+)\)/.exec(B))) {
      sub = { code: cell(r, 'A'), name: m[1].trim(), weight: +m[2], target: targets[cell(r, 'A')] ?? null, sumRow: sumRows[cell(r, 'A')] || null, hRow: i, score: null, levels: [] };
      subs.push(sub); lv = null; continue;
    }
    if (!sub) continue;
    if ((m = /^ระดับ (\d)/.exec(B))) {
      const plan = MONTH_COLS.map(c => num(cell(r, c)) || 0), result = MONTH_COLS.map(c => num(cell(rows[i], c)) || 0), target = num(cell(r, 'D'));
      lv = { level: +m[1], criteria: cell(r, 'C'), gap: cell(r, 'AA'), narrative: cell(r, 'V'), remark: '', note: '', mr: [], row: i, mrRows: [],
        steps: cell(r, 'E') !== AGG_UNIT && (target || plan.some(Boolean)) ? [{ name: 'ดำเนินการตามค่าเกณฑ์ระดับ ' + m[1], unit: cell(r, 'E'), target, plan, result }] : [] };
      sub.levels.push(lv);
    }
    if (lv && cell(r, 'W')) { lv.mr.push({ req: cell(r, 'W'), has: cell(r, 'X') === '✓', evidence: cell(r, 'Y') }); lv.mrRows.push(i); }
  }
  // Every sub has levels 1-5 even when the form sheet skips a row (CG 1.1 had no ระดับ 1/4): such a level has no row, so it is planned in the system only
  subs.forEach(sb => {
    for (let n = 1; n <= 5; n++) if (!sb.levels.some(L => L.level === n)) sb.levels.push({ level: n, criteria: '', gap: '', narrative: '', remark: '', note: '', mr: [], row: null, mrRows: [], steps: [] });
    sb.levels.sort((a, b) => a.level - b.level);
  });
  return { title: '', owner: '', target: null, topics: [], subs };
}
async function form(env, fy, code) {
  const f = (await system(env)).forms.find(x => x.fy === fy && x.code === code);
  if (!f) return null;
  // The form sheet holds criteria and the base plan; every edit made in the system lives in the state sheet and is
  // applied on top, so a form read can be reused for FORM_TTL
  return cached('form:' + f.id, FORM_TTL, async () => ({ id: f.id, data: parseForm(...await getRanges(env, f.id, [SUM_TAB + '!A1:D400', FORM_TAB + '!A1:AA2000'])) }));
}
const hideRows = (k, v) => k === 'row' || k === 'mrRows' || k === 'sumRow' || k === 'hRow' ? undefined : v;
async function findLevel(env, fy, lvKey) {
  const [, part, code, lv] = lvKey.split('|'), f = await form(env, fy, part), s = f && f.data.subs.find(x => x.code === code);
  return { f, s, L: s && s.levels.find(x => x.level === +lv) };
}

/* ---------- evidence folders: <root>/3.6 HCM/3.6.4.4 ชื่อประเด็น/เอกสารแนบค่าเกณฑ์ระดับ 1 ---------- */
const PART_DIR = { CG: '3.1 CG', SP: '3.2 SP', RM: '3.3 RM', SM: '3.4.1 SM', CM: '3.4.2 CM', DT: '3.5 DT', HCM: '3.6 HCM', KM: '3.7.1 KM', IM: '3.7.2 IM', IA: '3.8 IA' };
const FOLDER = 'application/vnd.google-apps.folder', DRIVE_LIST = DRIVE.slice(0, -1);
// Finds a child folder whose name is `prefix` or starts with "prefix "; creates `name` when there is none
function childFolder(env, parent, prefix, name) {
  return cached('dir:' + parent + '|' + prefix, 6 * 3600e3, async () => {
    const q = `'${parent}' in parents and mimeType='${FOLDER}' and trashed=false`;
    let token = '';
    do {
      const j = await (await g(env, `${DRIVE_LIST}?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name)&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${token ? '&pageToken=' + encodeURIComponent(token) : ''}`, { drive: true })).json();
      const hit = (j.files || []).find(f => f.name.trim() === prefix || f.name.trim().startsWith(prefix + ' '));
      if (hit) return hit.id;
      token = j.nextPageToken;
    } while (token);
    return (await (await g(env, `${DRIVE_LIST}?supportsAllDrives=true&fields=id`, { method: 'POST', drive: true, json: { name: name.slice(0, 120), mimeType: FOLDER, parents: [parent] } })).json()).id;
  });
}
async function levelFolder(env, fy, key) {
  const [, part, code, lv] = key.split('|'), dir = PART_DIR[part];
  if (!dir) fail(400, 'ไม่รู้จักแบบฟอร์ม ' + part);
  const { s } = await findLevel(env, fy, key), subPrefix = dir.split(' ')[0] + '.' + code;
  const p = await childFolder(env, env.FILES_FOLDER_ID, dir, dir);
  const sf = await childFolder(env, p, subPrefix, subPrefix + (s ? ' ' + s.name.replace(/\s+/g, ' ') : ''));
  return childFolder(env, sf, 'เอกสารแนบค่าเกณฑ์ระดับ ' + lv, 'เอกสารแนบค่าเกณฑ์ระดับ ' + lv);
}

/* ---------- routes ---------- */
// The app loads this as a plain script: current-year forms + who is signed in + saved state
async function boot(req, env, fy) {
  const u = await me(req, env, true), codes = u.role === 'reporter' ? IND_PARTS[u.ind] : Object.values(IND_PARTS).flat();
  // state, log and LINE links in ONE Sheets request: all users share the service account's per-minute read quota
  const line = !!env.LINE_CHANNEL_TOKEN, ranges = ['state!A2:D', 'log!A2:D'].concat(line ? ['line!A2:E'] : []);
  const [forms, rows] = await Promise.all([Promise.all(codes.map(c => form(env, fy, c))), getRanges(env, env.SYSTEM_SHEET_ID, ranges)]);
  const { st } = await loadState(env, fy, rows[0]);
  const log = rows[1].slice(-60).reverse().map(r => ({ t: str(r[0]), who: str(r[2]), what: str(r[3]) }));
  const lr = line ? (rows[2] || []).find(r => str(r[0]) === u.id) : null;
  const lineInfo = !line ? { enabled: false } : { enabled: true, linked: !!(lr && str(lr[1])), at: lr && str(lr[1]) ? str(lr[2]) : '', addUrl: env.LINE_ADD_URL || '' };
  const data = {};
  codes.forEach((c, i) => { if (forms[i]) data[c] = forms[i].data; });
  const api = { write: !!(env.GEMINI_API_KEY || env.AI), writeGemini: !!env.GEMINI_API_KEY, writeFree: env.GEMINI_TIER !== 'paid', me: { role: u.role, ind: u.ind, part: u.part, name: u.name, id: u.id, r: u.r, self: u.role === 'audit' ? u.self : [], roles: u.roles.map((x, i) => ({ r: i, label: roleLabel(x) })) }, state: stateFor(u, st), log, openFrom: openFrom(st), line: lineInfo, pw: { must: u.mustChange } };
  return `window.CBE_FORMS_${fy}=${JSON.stringify(data, hideRows)};\nwindow.CBE_API=${JSON.stringify(api)};`;
}
// FY2569 (closed year) and the indicator seed: the data.js built by tools/forms-to-json.ps1, kept as a Drive file
// history.js (past TRIS assessment results, row code HISTORY in the forms tab) is served the same way
// Closed-year files rarely change: the browser keeps them and revalidates with an ETag from Drive's checksum,
// so a repeat sign-in gets "304 Not Modified" instead of re-downloading ~5 MB (and the worker skips Drive too)
async function archive(req, env, code = 'ARCHIVE') {
  await me(req, env, true);
  const f = (await system(env)).forms.find(x => x.code === code);
  if (!f) return js('');
  const meta = await cached('meta:' + f.id, 10 * 60e3, async () => (await g(env, `${DRIVE}${f.id}?fields=md5Checksum,modifiedTime&supportsAllDrives=true`)).json());
  const etag = '"' + (meta.md5Checksum || meta.modifiedTime || f.id) + '"', head = { 'cache-control': 'private, no-cache', etag, vary: 'Cookie' };
  // Cloudflare weakens the ETag when it compresses (W/"…"), so compare without the W/ prefix
  if ((req.headers.get('if-none-match') || '').split(',').some(t => t.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers: head });
  // edge cache shared by every isolate in the data centre (keyed by checksum, so a new upload is a new entry); the Node server has no `caches` and uses memory only
  const text = await cached(code + ':' + f.id + ':' + etag, 3600e3, async () => {
    const edge = typeof caches !== 'undefined' && caches.default, key = new Request('https://cbe-archive.internal/' + f.id + '/' + encodeURIComponent(etag));
    const hit = edge && await edge.match(key).catch(() => null); if (hit) return hit.text();
    const t = await (await g(env, `${DRIVE}${f.id}?alt=media&supportsAllDrives=true`)).text();
    if (edge) await edge.put(key, new Response(t, { headers: { 'cache-control': 'public, max-age=604800', 'content-type': 'text/javascript' } })).catch(e => console.error('edge cache', e));
    return t;
  });
  return new Response(text, { headers: { 'content-type': 'text/javascript; charset=utf-8', ...head } });
}

const own = (u, key) => { const [ind, part] = key.split('|'); return u.role === 'reporter' && ind === u.ind && (!u.part || part === u.part); };
// SCM (SM/CM) and KMIM (KM/IM) are sent and reviewed per part: wf key "IND|PART"; single-part indicators keep "IND"
const wfKeyOf = (ind, part) => (IND_PARTS[ind] || []).length > 1 && part ? ind + '|' + part : ind;
// Each month is sent and reviewed on its own: wf key + "@month" (ต.ค. = 0). FY 2570 ต.ค.–ธ.ค. are one round, kept under the plain key.
// Same rule as rk() in index.html
const rk = (fy, m) => fy === 2570 && m < 3 ? '' : '@' + m;
const bare = k => k.replace(/@\d+/, '');
const wfOf = (st, ind, part, r = '') => st.wf[wfKeyOf(ind, part) + r] || st.wf[ind + r] || 'draft';
const wfInd = (st, ind, r = '') => { const a = (IND_PARTS[ind] || [ind]).map(p => wfOf(st, ind, p, r)); return a.every(x => x === 'approved') ? 'approved' : a.includes('submitted') ? 'submitted' : a.includes('returned') ? 'returned' : 'draft'; };
const unsent = (st, u, r) => ['draft', 'returned'].includes(wfOf(st, u.ind, u.part, r));
// Texts, evidence and plans are shared by all months: editable while any round up to now is not with กปม.
const editable = (st, u, fy) => { for (let m = fyMonth(bkk()); m >= 0; m--) if (unsent(st, u, rk(fy, m))) return true; return false; };
// The round a reporter names in a wf / wfnote key: their own form, a month that has begun, not yet sent
const sendKey = (st, u, fy, k) => { for (let m = fyMonth(bkk()); m >= 0; m--) if (k === wfKeyOf(u.ind, u.part) + rk(fy, m)) return unsent(st, u, rk(fy, m)); return false; };
// Results of month i: closed after the deadline or once its round is sent; a returned round opens again
const monthShut = (st, u, fy, i, from) => { const w = wfOf(st, u.ind, u.part, rk(fy, i)); return w === 'returned' ? '' : w !== 'draft' ? `ผลเดือน ${MONTHS[i]} ส่งตรวจแล้ว แก้ไขได้เมื่อ กปม. ส่งกลับ` : i < from ? `ผลเดือน ${MONTHS[i]} ปิดรอบแล้ว ขอให้ กปม. ปลดล็อกเพื่อแก้ย้อนหลัง` : ''; };
// Plan-entry windows (store cfg, set by กปม.): missing = open; dates are Bangkok calendar days YYYY-MM-DD
// cfg "parts" opens plan entry for chosen forms only (e.g. { CM: { plan: true, gap: true } }); onCfgChange ignores it, so no LINE notice
const planClosed = (st, k, part) => { if (part && ((st.cfg.parts || {})[part] || {})[k]) return false; const c = st.cfg[k] || {}, d = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); return c.open === false || (c.from && d < c.from) || (c.to && d > c.to); };
const same12 = (a, b) => { for (let i = 0; i < 12; i++) if ((+(a || [])[i] || 0) !== (+(b || [])[i] || 0)) return false; return true; };
async function check(env, fy, u, st, op) {
  if (!STORES.includes(op.s) || typeof op.k !== 'string' || !op.k || op.k.length > 200) fail(400, 'คำขอไม่ถูกต้อง');
  if (op.v != null && JSON.stringify(op.v).length > 45000) fail(413, 'ข้อความยาวเกินไป');
  const audit = u.role === 'audit', reporter = u.role === 'reporter';
  if (op.s === 'patch') {
    // กปม. writes only the remark: keep everything else as the reporter saved it
    if (audit && isSelf(u, ...op.k.split('|').slice(0, 2))) fail(403, SELF_MSG);
    if (audit && !op.k.endsWith('|self')) { op.v = Object.assign({}, st.patch[op.k] || {}, { remark: String((op.v || {}).remark || '').slice(0, 5000) }); return; }
    if (!own(u, op.k)) fail(403, 'แก้ไขได้เฉพาะส่วนที่รับผิดชอบ');
    if (!editable(st, u, fy)) fail(409, 'รายงานนี้ส่งตรวจแล้ว แก้ไขได้เมื่อ กปม. ส่งกลับ');
    if (op.v && Array.isArray(op.v.res) && !op.k.endsWith('|self') && !st.unlock[op.k]) {
      const old = st.patch[op.k] && st.patch[op.k].res || ((await findLevel(env, fy, op.k)).L || { steps: [] }).steps.map(x => x.result), from = openFrom(st);
      op.v.res.forEach((r, si) => { for (let i = 0; i < 12; i++) { const why = monthShut(st, u, fy, i, from); if (why && (+(r || [])[i] || 0) !== (+((old[si] || [])[i]) || 0)) fail(409, why); } });
    }
    // steps the unit added (cs) and GAP steps (gs): booked months stay closed too, compared as monthly totals so adding or removing an empty step is fine
    if (op.v && !op.k.endsWith('|self') && !st.unlock[op.k]) {
      const was = st.patch[op.k] || {}, from = openFrom(st), tot = (a, i) => (Array.isArray(a) ? a : []).reduce((n, x) => n + (+((x && x.r) || [])[i] || 0), 0);
      ['cs', 'gs'].forEach(f => { if (Array.isArray(op.v[f])) for (let i = 0; i < 12; i++) { const why = monthShut(st, u, fy, i, from); if (why && tot(op.v[f], i) !== tot(was[f], i)) fail(409, why); } });
    }
    const prev = st.patch[op.k] || {};
    if (op.v && Array.isArray(op.v.plan) && planClosed(st, 'plan', op.k.split('|')[1])) {
      const old = prev.plan || ((await findLevel(env, fy, op.k)).L || { steps: [] }).steps.map(x => x.plan);
      if (op.v.plan.some((a, si) => !same12(a, old[si]))) fail(409, 'ปิดรับการแก้ไขแผนการดำเนินงานแล้ว');
    }
    if (op.v && Array.isArray(op.v.gapPlan) && planClosed(st, 'gap', op.k.split('|')[1]) && !same12(op.v.gapPlan, prev.gapPlan)) fail(409, 'ปิดรับการแก้ไขแผนปรับปรุง GAP แล้ว');
    // sub-plans: steps the unit added (cs) and GAP steps (gs) keep their monthly plans while the window is closed; results stay open
    const plans = a => JSON.stringify((a || []).map(x => (x.p || []).slice(0, 12).map(v => +v || 0)));
    if (op.v && Array.isArray(op.v.cs) && planClosed(st, 'plan', op.k.split('|')[1]) && plans(op.v.cs) !== plans(prev.cs)) fail(409, 'ปิดรับการแก้ไขแผนการดำเนินงานแล้ว');
    if (op.v && Array.isArray(op.v.gs) && planClosed(st, 'gap', op.k.split('|')[1]) && plans(op.v.gs) !== plans(prev.gs || (Array.isArray(prev.gapPlan) && prev.gapPlan.some(Number) ? [{ p: prev.gapPlan }] : []))) fail(409, 'ปิดรับการแก้ไขแผนปรับปรุง GAP แล้ว');
  } else if (op.s === 'ai') {
    fail(403, 'ผล AI บันทึกโดยระบบเท่านั้น');
  } else if (audit && (op.s === 'wf' ? isSelf(u, ...bare(op.k).split('|').slice(0, 2)) : op.s === 'wfnote' ? isSelf(u, ...bare(op.k).split(':')[0].split('|').slice(0, 2)) : op.s === 'tri' || op.s === 'trinote' ? isSelf(u, ...op.k.split('|').slice(1, 3)) : op.s === 'pfb' || op.s === 'pfsent' || op.s === 'prv' ? isSelf(u, ...op.k.split('|').slice(0, 2)) : op.s === 'snap' ? isSelf(u, ...op.k.split('|').slice(1, 3)) : op.s === 'unlock' ? isSelf(u, ...op.k.split('|').slice(0, 2)) : false)) {
    fail(403, SELF_MSG);
  } else if (op.s === 'wf') {
    if (audit ? !WF.includes(op.v) : !(reporter && op.v === 'submitted' && sendKey(st, u, fy, op.k))) fail(403, 'ไม่มีสิทธิ์เปลี่ยนสถานะรายงานนี้');
  } else if (op.s === 'wfnote') {
    if (!audit && !(reporter && op.k.endsWith(':sent') && sendKey(st, u, fy, op.k.slice(0, -5)))) fail(403, 'ไม่มีสิทธิ์แก้หมายเหตุนี้');
  } else if (op.s === 'unlock') {
    if (!audit && !(reporter && op.v == null && op.k.startsWith(u.ind + '|'))) fail(403, 'เฉพาะ กปม. ปลดล็อกได้');
  } else if (!audit) fail(403, 'เฉพาะ กปม.');
}
// Results, narrative and evidence go back into the part's form so the sheet stays readable on its own
// Steps added in the system (cs) live in the state sheet; the form gets their monthly totals per level so its own
// formulas (progress, status, summary) work. E = AGG_UNIT marks such a row so parseForm does not read it back as a step.
const AGG_UNIT = 'รวมจากระบบ';
function aggRows(L, v) {
  const z = () => Array(12).fill(0), plan = z(), res = z(); let target = 0, n = 0;
  const add = (p, r, t) => { for (let i = 0; i < 12; i++) { plan[i] += +(p || [])[i] || 0; res[i] += +(r || [])[i] || 0; } target += +t || 0; n++; };
  L.steps.forEach((st, i) => add((v.plan || [])[i] || st.plan, (v.res || [])[i] || st.result, st.target));
  (v.cs || []).forEach(c => add(c.p, c.r, c.mo === 'pct' ? 100 : (+c.t || (c.p || []).reduce((a, x) => a + (+x || 0), 0))));
  const cell = x => x ? Math.round(x * 100) / 100 : '';
  return n ? { plan: plan.map(cell), res: res.map(cell), target: target || '' } : { plan: z().map(() => ''), res: z().map(() => ''), target: '' };
}
async function mirror(env, fy, ops) {
  const byForm = {};
  for (const op of ops) {
    const { f, L } = await findLevel(env, fy, op.k), v = op.v;
    if (!L || !L.row) continue; // level not in the form sheet: kept in the system only
    const d = byForm[f.id] = byForm[f.id] || [];
    if (Array.isArray(v.cs) && (v.cs.length || !L.steps.length)) {
      const a = aggRows(L, v);
      d.push({ range: `${FORM_TAB}!D${L.row}:E${L.row}`, values: [[a.target, v.cs.length ? AGG_UNIT : '']] });
      d.push({ range: `${FORM_TAB}!G${L.row}:R${L.row}`, values: [a.plan] }, { range: `${FORM_TAB}!G${L.row + 1}:R${L.row + 1}`, values: [a.res] });
    } else {
      if (Array.isArray(v.plan) && v.plan[0] && L.steps.length) d.push({ range: `${FORM_TAB}!G${L.row}:R${L.row}`, values: [v.plan[0].map(x => +x || '')] });
      if (v.res && v.res[0] && L.steps.length) d.push({ range: `${FORM_TAB}!G${L.row + 1}:R${L.row + 1}`, values: [v.res[0].map(x => +x || '')] });
    }
    if (typeof v.narrative === 'string') d.push({ range: `${FORM_TAB}!V${L.row}`, values: [[v.narrative]] });
    (v.mr || []).forEach((x, i) => { if (L.mrRows[i]) d.push({ range: `${FORM_TAB}!X${L.mrRows[i]}:Y${L.mrRows[i]}`, values: [[x[0] ? '✓' : '', x[1] || '']] }); });
  }
  await Promise.all(Object.keys(byForm).map(id => putRanges(env, id, byForm[id])));
}
// The reporter's year-end target score per sub-issue (store patch, key IND|PART|code|self) goes to column D of
// '1.สรุปรายงานผู้บริหาร' (the sub-issue rows from row 13), which the sheet's own total formula weights.
// Sub-issues scored from sub-items (keep in sync with SUB_KIDS in index.html): written once every item has a score.
const SUB_KIDS = { 2570: { SM: { '3.1': [['3.1.1', 5], ['3.1.2', 5], ['3.1.3', 5]], '3.2': [['3.2.1', 5], ['3.2.2', 5]], '3.3': [['3.3.1', 3], ['3.3.2', 3], ['3.3.3', 4]] } } };
function selfOf(fy, patch, ind, part, code) {
  const base = `${ind}|${part}|${code}`, kids = ((SUB_KIDS[fy] || {})[part] || {})[code], has = v => v != null && v !== '';
  if (kids) {
    const v = kids.map(k => patch[`${base}|${k[0]}|self`]);
    if (v.every(has)) return kids.reduce((a, k, i) => a + k[1] * +v[i], 0) / kids.reduce((a, k) => a + k[1], 0);
    if (v.some(has)) return undefined; // partly filled: leave the sheet as it is
  }
  return has(patch[base + '|self']) ? +patch[base + '|self'] : undefined;
}
async function writeSelf(env, fy, patch, ind, part) {
  const f = await form(env, fy, part); if (!f) return;
  const data = f.data.subs.map(s => { const v = s.sumRow ? selfOf(fy, patch, ind, part, s.code) : undefined; return v === undefined ? null : { range: `${SUM_TAB}!D${s.sumRow}`, values: [[v]] }; }).filter(Boolean);
  await putRanges(env, f.id, data);
}
async function writeState(env, fy, at, ops, u) {
  const when = stamp(), updates = [], appends = [];
  ops.forEach(op => {
    const vals = [fy, op.s, op.k, op.v == null ? '' : JSON.stringify(op.v), u.id, when], row = at[op.s + '\n' + op.k];
    if (row) updates.push({ range: `state!A${row}:F${row}`, values: [vals] }); else if (op.v != null) appends.push(vals);
  });
  await putRanges(env, env.SYSTEM_SHEET_ID, updates);
  await appendRows(env, env.SYSTEM_SHEET_ID, 'state!A:F', appends);
  return when;
}
async function save(req, env, fy, ctx) {
  sameOrigin(req);
  const u = await me(req, env), body = await req.json().catch(() => ({}));
  if (+body.fy !== fy) fail(409, 'ปีบัญชีนี้ปิดรอบแล้ว แก้ไขไม่ได้');
  if (u.role === 'exec') fail(403, 'ผู้บริหารดูได้อย่างเดียว');
  const byKey = {};
  (Array.isArray(body.ops) ? body.ops : []).slice(0, 300).forEach(op => { if (op) byKey[op.s + '\n' + op.k] = { s: op.s, k: op.k, v: op.v == null ? null : op.v }; });
  const ops = Object.values(byKey), logs = (Array.isArray(body.log) ? body.log : []).slice(0, 30).map(s => String(s).slice(0, 500));
  const { st, at } = await loadState(env, fy);
  for (const op of ops) await check(env, fy, u, st, op); // all or nothing
  const cfgBefore = JSON.parse(JSON.stringify(st.cfg));
  // Submitting closes every past-month unlock of that indicator
  ops.filter(op => op.s === 'wf' && op.v === 'submitted').forEach(op => Object.keys(st.unlock).forEach(k => {
    if (k.startsWith(bare(op.k) + '|') && !byKey['unlock\n' + k]) ops.push(byKey['unlock\n' + k] = { s: 'unlock', k, v: null });
  }));
  const when = await writeState(env, fy, at, ops, u);
  await appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', logs.map(w => [when, u.id, label(u), w]));
  let mirrored = true;
  try { await mirror(env, fy, ops.filter(op => op.s === 'patch' && op.v && !op.k.endsWith('|self'))); } catch (e) { mirrored = false; console.error('mirror', e.stack || e); }
  const selfOps = ops.filter(op => op.s === 'patch' && op.k.endsWith('|self'));
  if (selfOps.length) {
    const patch = Object.assign({}, st.patch); selfOps.forEach(op => { if (op.v == null) delete patch[op.k]; else patch[op.k] = op.v; });
    const parts = [...new Set(selfOps.map(op => op.k.split('|').slice(0, 2).join('|')))];
    try { for (const ip of parts) await writeSelf(env, fy, patch, ...ip.split('|')); } catch (e) { mirrored = false; console.error('mirror self', e.stack || e); }
  }
  const sentOps = ops.filter(op => op.s === 'pfsent' && op.v);
  if (sentOps.length) { const pfb = Object.assign({}, st.pfb); ops.filter(op => op.s === 'pfb').forEach(op => { if (op.v == null) delete pfb[op.k]; else pfb[op.k] = op.v; });
    const was = st.pfsent, t2 = Promise.all(sentOps.map(op => pfNotice(env, new URL(req.url).origin, op.k, pfb, (was[op.k] || {}).at || 0, op.v.at || Date.now()))).catch(e => console.error('line pf', e.stack || e));
    if (ctx && ctx.waitUntil) ctx.waitUntil(t2); else await t2; }
  const tell = onCfgChange(env, new URL(req.url).origin, cfgBefore, ops).catch(e => console.error('line cfg', e.stack || e));
  if (ctx && ctx.waitUntil) ctx.waitUntil(tell); else await tell;
  return { ok: true, at: when, mirrored };
}
/* ---------- AI pre-check for กปม. (Workers AI): suggestions only, กปม. confirms or dismisses each one ---------- */
const AI_DEFAULT = '@cf/google/gemma-4-26b-a4b-it';
// Neurons per million tokens [input, output] from the Workers AI pricing page; unknown models use a cautious rate
const AI_RATES = { '@cf/google/gemma-4-26b-a4b-it': [9091, 27273], '@cf/qwen/qwen3-30b-a3b-fp8': [4625, 30475], '@cf/aisingapore/gemma-sea-lion-v4-27b-it': [31876, 50488], '@cf/google/gemma-3-12b-it': [31371, 50560] };
const AI_KEY = /^[A-Z]{2,5}\|[A-Z]{2,5}\|\d{1,2}(\.\d{1,2}){1,2}\|[1-5]$/;
const AI_TYPES = ['criteria', 'evidence', 'gap'];
const cut = (v, n) => str(v).slice(0, n);
// Same signature on the page and here: a level is re-checked only when what the AI reads has changed
function aiSig(x) {
  const t = [x.crit, x.narr, (x.mr || []).map(m => m.join('~')).join('^'), x.gap, x.action, x.gapNote].join('\u0001');
  let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '.' + t.length;
}
function aiItem(raw) {
  const x = raw || {};
  return { k: str(x.k), label: cut(x.label, 80), crit: cut(x.crit, 3000), narr: cut(x.narr, 3000), gap: cut(x.gap, 1200), action: cut(x.action, 1200), gapNote: cut(x.gapNote, 1500),
    mr: (Array.isArray(x.mr) ? x.mr : []).slice(0, 8).map(m => [cut(m && m[0], 300), m && m[1] ? '1' : '', cut(m && m[2], 200), cut(m && m[3], 300)]) };
}
function aiPrompt(x) {
  const mr = x.mr.length ? x.mr.map((m, i) => `${i + 1}. ข้อกำหนด: ${m[0]}\n   ติ๊กว่ามีเอกสาร: ${m[1] ? 'มี' : 'ไม่มี'} · ชื่อหลักฐาน: ${m[2] || '(ไม่ระบุ)'} · ไฟล์แนบ: ${m[3] || '(ไม่มี)'}`).join('\n') : '(ไม่มี)';
  return [
    { role: 'system', content: 'คุณเป็นผู้ช่วยตรวจเบื้องต้นของกองประเมินผล (กปม.) ตรวจรายงานผลการดำเนินงานของรัฐวิสาหกิจตามค่าเกณฑ์ SE-AM ' +
      'ชี้เฉพาะจุดที่เห็นได้ชัดจากข้อความที่ให้มา ห้ามเดาหรือแต่งข้อเท็จจริง ถ้าไม่แน่ใจให้ไม่รายงาน ตอบเป็นภาษาไทย และตอบเป็น JSON อย่างเดียว' },
    { role: 'user', content: `ประเด็น ${x.label}\n\n[ค่าเกณฑ์]\n${x.crit || '(ไม่มี)'}\n\n[ผลการดำเนินงานที่ผู้รายงานเขียน]\n${x.narr || '(ว่าง)'}\n\n[Minimum Requirement และหลักฐาน]\n${mr}\n\n` +
      `[ข้อเสนอแนะ สคร. (GAP ปีก่อน)]\n${x.gap || '(ไม่มี)'}\n\n[แนวทางปรับปรุงที่ส่วนงานกำหนด]\n${x.action || '(ไม่มี)'}\n\n[ผลการดำเนินงานตามแนวทางปรับปรุง]\n${x.gapNote || '(ว่าง)'}\n\n` +
      'ตรวจ 3 เรื่อง:\n' +
      'criteria = ผลการดำเนินงานไม่ครอบคลุมองค์ประกอบของค่าเกณฑ์ (ระบุองค์ประกอบที่ขาด)\n' +
      'evidence = ชื่อหลักฐาน/ไฟล์ไม่ตรงกับ Minimum Requirement ข้อนั้น (เฉพาะข้อที่มีชื่อหรือไฟล์)\n' +
      'gap = มีข้อเสนอแนะ สคร. แต่ผลตามแนวทางปรับปรุงไม่ตอบข้อเสนอแนะครบทุกข้อ\n' +
      'ตอบ JSON รูปแบบนี้เท่านั้น ไม่เกิน 4 ข้อค้นพบ ถ้าไม่พบให้ findings เป็น []:\n' +
      '{"findings":[{"type":"criteria|evidence|gap","severity":"warning|info","title":"หัวข้อสั้นไม่เกิน 60 ตัวอักษร","detail":"ขาดอะไร อ้างข้อความจากค่าเกณฑ์หรือข้อเสนอแนะ","fix":"สิ่งที่ผู้รายงานควรทำ"}],' +
      '"return_note":"ร่างข้อความถึงผู้รายงาน 1-3 ประโยค หรือ \\"\\" ถ้าไม่มีประเด็น"}' }
  ];
}
function aiParse(text) {
  const t = String(text || ''), a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let o; try { o = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
  const items = (Array.isArray(o.findings) ? o.findings : []).filter(f => f && AI_TYPES.includes(f.type) && str(f.title)).slice(0, 4)
    .map(f => ({ type: f.type, sev: f.severity === 'info' ? 'info' : 'warning', title: cut(f.title, 120), detail: cut(f.detail, 600), fix: cut(f.fix, 400) }));
  return { items, note: cut(o.return_note, 600) };
}
function aiNeurons(model, usage, x) {
  const r = AI_RATES[model] || [50000, 100000], u = usage || {};
  const pin = +u.prompt_tokens || Math.ceil(JSON.stringify(x).length / 2), pout = +u.completion_tokens || 1500;
  return Math.ceil((pin * r[0] + pout * r[1]) / 1e6);
}
async function aiCall(env, model, messages, maxTokens) {
  // thinking off: a reasoning pass costs output Neurons and time and can use up max tokens before the JSON
  const base = { messages, temperature: 0.2, max_completion_tokens: maxTokens || 1200, chat_template_kwargs: { enable_thinking: false } };
  let r;
  try { r = await env.AI.run(model, { ...base, response_format: { type: 'json_object' } }); } catch (e) { r = await env.AI.run(model, base); } // not every model takes response_format
  const c = r && r.choices && r.choices[0] && r.choices[0].message;
  const text = c ? c.content : r && r.response;
  return { text: typeof text === 'string' ? text : JSON.stringify(text || ''), usage: (r && r.usage) || null, finish: r && r.choices && r.choices[0] && r.choices[0].finish_reason };
}
async function aiAlert(env, used, limit) {
  if (!env.LINE_CHANNEL_TOKEN) return;
  const sys = await system(env), links = (await lineRows(env)).filter(r => r.user && sys.users[r.id] && rolesOf(sys.users[r.id]).some(x => x.role === 'audit'));
  const msg = { type: 'text', text: `AI ช่วยตรวจ: วันนี้ใช้โควตาฟรีไปแล้ว ${Math.min(100, Math.round(used / limit * 100))}% (${used.toLocaleString()} / ${limit.toLocaleString()} Neurons) · เต็มแล้วจะใช้ได้อีกครั้ง 07:00 น.` };
  for (const r of links) await linePush(env, r.user, [msg], 'ai80|' + new Date().toISOString().slice(0, 10) + '|' + r.id);
}
async function aiCheck(req, env, fy, ctx) {
  sameOrigin(req);
  const u = await me(req, env), body = await req.json().catch(() => ({}));
  if (u.role !== 'audit') fail(403, 'เฉพาะ กปม.');
  if (!env.AI) fail(501, 'ยังไม่ได้เปิด Workers AI (เพิ่ม binding ชื่อ AI ในการตั้งค่า Pages)');
  if (+body.fy !== fy) fail(409, 'ตรวจได้เฉพาะปีบัญชีปัจจุบัน');
  const model = env.AI_MODEL || AI_DEFAULT, limit = +env.AI_DAILY_NEURONS || 8000, day = new Date().toISOString().slice(0, 10), ukey = 'usage|' + day; // free quota resets 00:00 UTC
  // one level per request: a Thai level takes ~5–20 s and long requests are cut by the platform
  const list = (Array.isArray(body.items) ? body.items : []).slice(0, 1).map(aiItem).filter(x => AI_KEY.test(x.k));
  if (list.some(x => isSelf(u, ...x.k.split('|').slice(0, 2)))) fail(403, SELF_MSG);
  const { st, at } = await loadState(env, fy), ops = [], results = {};
  const before = (st.ai[ukey] || {}).n || 0;
  let used = before, quota = false;
  for (const x of list) {
    const sig = aiSig(x), old = st.ai[x.k];
    if (old && old.sig === sig && !old.err) { results[x.k] = old; continue; }
    if (used >= limit) { quota = true; break; }
    let rec;
    try {
      const out = await aiCall(env, model, aiPrompt(x)), parsed = aiParse(out.text);
      used += aiNeurons(model, out.usage, x);
      rec = parsed ? { sig, at: stamp(), model, items: parsed.items, note: parsed.note } : { sig, at: stamp(), model, items: [], note: '', err: 'AI ตอบในรูปแบบที่อ่านไม่ได้', raw: cut(out.text, 300), finish: str(out.finish), usage: out.usage };
    } catch (e) {
      console.error('ai', e.stack || e);
      if (/limit|quota|neuron|429|capacity/i.test(String(e.message))) { quota = true; break; }
      rec = { sig, at: stamp(), model, items: [], note: '', err: 'เรียก AI ไม่สำเร็จ' };
    }
    results[x.k] = rec; ops.push({ s: 'ai', k: x.k, v: rec });
  }
  if (used !== before) ops.push({ s: 'ai', k: ukey, v: { n: used, limit } });
  if (ops.length) await writeState(env, fy, at, ops, u);
  if (before < limit * 0.8 && used >= limit * 0.8) { const p = aiAlert(env, used, limit).catch(e => console.error('ai alert', e.stack || e)); if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p; }
  return { results, used, limit, quota, model, day };
}
/* ---------- AI plan review for กปม.: reads one level's action plan and GAP plan, drafts feedback; กปม. edits and sends ----------
   Result in store ai under "P|" + level key (hidden from reporters like every ai entry); same daily Neuron quota as aiCheck */
const AI_PTYPES = ['coverage', 'timing', 'gap', 'measure'];
const planSteps = a => (Array.isArray(a) ? a : []).slice(0, 12).map(x => ({ n: cut(x && x.n, 200), u: cut(x && x.u, 40), t: +(x && x.t) || 0, mo: x && x.mo === 'pct' ? 'pct' : '', p: Array.from({ length: 12 }, (_, i) => +((x && x.p) || [])[i] || 0) }));
function planItem(raw) { const x = raw || {}; return { k: str(x.k), label: cut(x.label, 80), crit: cut(x.crit, 3000), gap: cut(x.gap, 1200), action: cut(x.action, 1200), steps: planSteps(x.steps), gsteps: planSteps(x.gsteps) }; }
// Same on the page (planAiSig): the level is re-checked only when what the AI reads has changed
function planSig(x) {
  const st = a => a.map(y => [y.n, y.u, y.t, y.mo, y.p.join(',')].join('~')).join('^');
  const t = [x.crit, x.gap, x.action, st(x.steps), st(x.gsteps)].join('\u0001');
  let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '.' + t.length;
}
function planPrompt(x) {
  const M = MONTHS, show = (a, none) => a.length ? a.map((y, i) => `${i + 1}. ${y.n || '(ไม่ระบุชื่อ)'} · หน่วย ${y.mo ? '%' : y.u || '-'} · เป้าทั้งปี ${y.mo ? 100 : y.t || y.p.reduce((s, v) => s + v, 0)} · แผน: ` + (y.p.map((v, j) => v ? M[j] + ' ' + v : '').filter(Boolean).join(', ') || 'ยังไม่ลงเดือน')).join('\n') : none;
  return [
    { role: 'system', content: 'คุณเป็นผู้ช่วยตรวจแผนการดำเนินงานของกองประเมินผล (กปม.) การยางแห่งประเทศไทย ตามเกณฑ์ SE-AM ปีบัญชีเริ่ม ต.ค. สิ้นสุด ก.ย. ' +
      'ชี้เฉพาะจุดที่เห็นได้จากข้อความที่ให้มา ห้ามเดาหรือแต่งข้อเท็จจริง ใช้ภาษาไทยแบบราชการ สุภาพ กระชับ ตอบเป็น JSON เท่านั้น' },
    { role: 'user', content: `ประเด็น ${x.label}\n\n[ค่าเกณฑ์]\n${x.crit || '(ไม่มี)'}\n\n[แผนการดำเนินงาน]\n${show(x.steps, '(ยังไม่มีแผน)')}\n\n` +
      `[ข้อเสนอแนะ สคร. (GAP)]\n${x.gap || '(ไม่มี)'}\n\n[แนวทางปรับปรุงที่ส่วนงานกำหนด]\n${x.action || '(ไม่มี)'}\n\n[แผนปรับปรุง GAP]\n${show(x.gsteps, '(ไม่มี)')}\n\n` +
      'ตรวจ 4 เรื่อง:\n' +
      'coverage = ขั้นตอนในแผนไม่ครอบคลุมองค์ประกอบของค่าเกณฑ์ (ระบุองค์ประกอบที่ขาด)\n' +
      'timing = ลำดับหรือช่วงเวลาไม่สมเหตุสมผล เช่น ขั้นตอนที่ต้องทำก่อนอยู่หลัง หรือกระจุกปลายปี\n' +
      'gap = มี GAP แต่แนวทางหรือแผนปรับปรุงไม่ตอบ GAP (ข้ามถ้าไม่มี GAP)\n' +
      'measure = หน่วยนับหรือเป้าหมายวัดผลไม่ได้หรือไม่สะท้อนผลลัพธ์\n' +
      'ตอบ JSON รูปแบบนี้เท่านั้น ไม่เกิน 4 ข้อค้นพบ ถ้าแผนเหมาะสมแล้วให้ findings เป็น []:\n' +
      '{"findings":[{"type":"coverage|timing|gap|measure","severity":"warning|info","title":"หัวข้อสั้นไม่เกิน 60 ตัวอักษร","detail":"เหตุผล อ้างข้อความจากค่าเกณฑ์หรือแผน"}],' +
      '"feedback_plan":"ร่างข้อเสนอแนะต่อแผนการดำเนินงานถึงผู้รายงาน 1-3 ประโยค หรือ \\"\\" ถ้าไม่มี","feedback_gap":"ร่างข้อเสนอแนะต่อแผนปรับปรุง GAP 1-3 ประโยค หรือ \\"\\" ถ้าไม่มี GAP หรือไม่มีประเด็น"}' }
  ];
}
function planParse(text) {
  const t = String(text || ''), a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let o; try { o = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
  const items = (Array.isArray(o.findings) ? o.findings : []).filter(f => f && AI_PTYPES.includes(f.type) && str(f.title)).slice(0, 4)
    .map(f => ({ type: f.type, sev: f.severity === 'info' ? 'info' : 'warning', title: cut(f.title, 120), detail: cut(f.detail, 600) }));
  return { items, fp: cut(o.feedback_plan, 600), fg: cut(o.feedback_gap, 600) };
}
async function aiPlan(req, env, fy, ctx) {
  sameOrigin(req);
  const u = await me(req, env), body = await req.json().catch(() => ({}));
  if (u.role !== 'audit') fail(403, 'เฉพาะ กปม.');
  if (!env.AI) fail(501, 'ยังไม่ได้เปิด Workers AI (เพิ่ม binding ชื่อ AI ในการตั้งค่า Pages)');
  if (+body.fy !== fy) fail(409, 'ตรวจได้เฉพาะปีบัญชีปัจจุบัน');
  const x = planItem(body.item);
  if (!AI_KEY.test(x.k)) fail(400, 'คำขอไม่ถูกต้อง');
  if (isSelf(u, ...x.k.split('|').slice(0, 2))) fail(403, SELF_MSG);
  const model = env.AI_MODEL || AI_DEFAULT, limit = +env.AI_DAILY_NEURONS || 8000, day = new Date().toISOString().slice(0, 10), ukey = 'usage|' + day, key = 'P|' + x.k;
  const { st, at } = await loadState(env, fy), sig = planSig(x), old = st.ai[key], before = (st.ai[ukey] || {}).n || 0;
  if (old && old.sig === sig && !old.err && !body.force) return { result: old, used: before, limit, day, cached: true };
  if (before >= limit) return { result: null, used: before, limit, day, quota: true };
  let rec, used = before;
  try {
    const out = await aiCall(env, model, planPrompt(x), 1200), parsed = planParse(out.text);
    used += aiNeurons(model, out.usage, x);
    rec = parsed ? { sig, at: stamp(), model, ...parsed } : { sig, at: stamp(), model, items: [], fp: '', fg: '', err: 'AI ตอบในรูปแบบที่อ่านไม่ได้' };
  } catch (e) {
    console.error('ai plan', e.stack || e);
    if (/limit|quota|neuron|429|capacity/i.test(String(e.message))) return { result: null, used, limit, day, quota: true };
    rec = { sig, at: stamp(), model, items: [], fp: '', fg: '', err: 'เรียก AI ไม่สำเร็จ' };
  }
  await writeState(env, fy, at, [{ s: 'ai', k: key, v: rec }].concat(used !== before ? [{ s: 'ai', k: ukey, v: { n: used, limit } }] : []), u);
  if (before < limit * 0.8 && used >= limit * 0.8) { const p = aiAlert(env, used, limit).catch(e => console.error('ai alert', e.stack || e)); if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p; }
  return { result: rec, used, limit, day };
}
/* ---------- last year's results as a writing guide (read-only, from the consolidated 2569 report) ---------- */
const GUIDE_DEFAULT = '1k5D_YOgOx-e8f6QYOzUvJYsVSTRkY9388fyeI_PqrXs', GUIDE_FY = 2569;
const gNum = v => { const n = Number(String(v == null ? '' : v).replace(/[,\s]/g, '')); return isNaN(n) ? 0 : n; };
// Tabs differ per indicator, so columns are found by their header text
function parseGuide(rows) {
  const cell = (r, c) => c < 0 ? '' : str((r || [])[c]).replace(/\r/g, '');
  const h = rows.findIndex((r, i) => i < 20 && (r || []).some(x => /^รายละเอียดผลการดำเนินงาน/.test(str(x))));
  if (h < 0) return {};
  const head = rows[h].map(x => str(x).replace(/\s+/g, ' ')), col = re => head.findIndex(x => re.test(x));
  const C = { crit: col(/^ค่าเกณฑ์/), lv: col(/^ระดับ$/), narr: col(/^รายละเอียดผลการดำเนินงาน/), req: col(/^Min/i), has: col(/^ถ้ามีเอกสาร/), ev: col(/^ชื่อหลักฐาน/), rmk: col(/^ข้อสังเกต/), pr: col(/^แผนผล$/) };
  if (C.ev < 0 && C.has >= 0 && /^หมายเหตุ/.test(head[C.has + 1] || '')) C.ev = C.has + 1; // HCM keeps evidence names under "หมายเหตุ"
  const out = {}; let sub = null, lv = null;
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i], a = cell(r, 0), b = cell(r, C.lv < 0 ? 1 : C.lv), m = /^ระดับ(?:ที่)?\s*(\d)/.exec(b);
    if (/^\d{1,2}(\.\d{1,2}){1,2}$/.test(a)) { sub = a; lv = null; continue; }
    if (!sub) continue;
    if (m) { lv = out[sub + '|' + m[1]] = { narr: '', mr: [], remark: '', plan: null, res: null, crit: cell(r, C.crit).slice(0, 600) }; } // crit: to match renumbered sub-issues
    if (!lv) continue;
    const n = cell(r, C.narr); if (n) lv.narr = lv.narr ? lv.narr + '\n' + n : n;
    const k = cell(r, C.rmk); if (k && !lv.remark) lv.remark = k;
    const q = cell(r, C.req); if (q) lv.mr.push([q, /^(true|✓|1)$/i.test(cell(r, C.has)), cell(r, C.ev)]);
    if (C.pr >= 0) { const t = cell(r, C.pr), v = Array.from({ length: 12 }, (_, j) => gNum((r || [])[C.pr + 1 + j])); if (t === 'แผน' && !lv.plan) lv.plan = v; if (t === 'ผล' && !lv.res) lv.res = v; }
  }
  return out;
}
async function guide(req, env) {
  const u = await me(req, env), part = str(new URL(req.url).searchParams.get('part')).toUpperCase();
  if (!Object.values(IND_PARTS).some(p => p.includes(part))) fail(400, 'ไม่รู้จักส่วนนี้');
  if (u.role === 'reporter' && !(IND_PARTS[u.ind] || []).includes(part)) fail(403, 'ดูได้เฉพาะตัวชี้วัดของตน');
  const id = env.GUIDE_SHEET_ID || GUIDE_DEFAULT;
  const levels = await cached('guide:' + id + ':' + part, 10 * 60e3, async () => {
    try { const [rows] = await getRanges(env, id, [`'${part}'!A1:BE1000`]); return parseGuide(rows); }
    catch (e) { if (e.google === 400) return {}; throw e; } // no tab for this part (e.g. CM)
  });
  return { fy: GUIDE_FY, part, levels };
}
/* ---------- writing assistant for reporters (Gemini): drafts only, the reporter reviews and saves ---------- */
const GEM_DEFAULT = 'gemini-flash-latest', GEM_FALLBACK = 'gemini-3.8-flash', GEM_LITE = 'gemini-flash-lite-latest', GEM_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';
const WRITE_MODES = {
  draft: 'เรียบเรียงข้อความของผู้รายงานใหม่ให้ตอบค่าเกณฑ์ครบทุกองค์ประกอบ เรียงตามลำดับข้อของค่าเกณฑ์',
  guide: 'ปรับผลการดำเนินงานปีก่อนให้เป็นร่างของปีบัญชีนี้ คงโครงสร้างที่ดีไว้ แต่วันที่ ครั้งที่ประชุม เลขคำสั่ง ตัวเลข และชื่อเอกสารของปีก่อนต้องเปลี่ยนเป็นช่องให้ระบุทั้งหมด',
  gaps: 'ไม่ต้องเขียนใหม่ ให้ตรวจว่าข้อความปัจจุบันตอบองค์ประกอบใดของค่าเกณฑ์แล้ว และยังขาดอะไร'
};
function writePrompt(mode, x, fy) {
  return {
    system: `คุณเป็นผู้ช่วยเรียบเรียงรายงานผลการดำเนินงานของรัฐวิสาหกิจตามเกณฑ์ SE-AM ปีบัญชี ${fy} ` +
      'กฎ: (1) ใช้เฉพาะข้อเท็จจริงที่ให้มา ห้ามแต่งวันที่ ตัวเลข ครั้งที่ประชุม เลขคำสั่ง หรือชื่อเอกสารขึ้นเอง ' +
      '(2) ข้อมูลที่จำเป็นแต่ไม่มี ให้ใส่ช่องว่างในรูปแบบ 【ระบุ ...】 เช่น 【ระบุวันที่ประชุม】 ' +
      '(3) ภาษาราชการ กระชับ เป็นข้อ ๆ ตามองค์ประกอบของค่าเกณฑ์ อ้างชื่อหลักฐานเมื่อมี (4) ตอบเป็น JSON อย่างเดียว',
    user: `งาน: ${WRITE_MODES[mode]}\n\n[ประเด็น] ${x.label}\n\n[ค่าเกณฑ์]\n${x.crit || '(ไม่มี)'}\n\n[ข้อความปัจจุบันของผู้รายงาน]\n${x.narr || '(ว่าง)'}\n\n` +
      (mode === 'guide' ? `[ผลการดำเนินงานปีก่อน]\n${x.prev || '(ไม่มี)'}\n\n` : '') +
      `[ชื่อหลักฐานที่มี]\n${x.ev.length ? x.ev.map((e, i) => (i + 1) + '. ' + e).join('\n') : '(ไม่มี)'}\n\n` +
      'ตอบรูปแบบนี้: {"draft":"ข้อความร่างทั้งหมด (โหมดตรวจให้เป็น \\"\\")","items":[{"item":"องค์ประกอบของค่าเกณฑ์ (สั้น)","status":"covered|partial|missing","note":"สั้น ๆ ว่าขาดอะไร"}],"tips":["คำแนะนำสั้น ๆ ไม่เกิน 3 ข้อ"]}'
  };
}
async function gemCall(env, p) {
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: p.system }] }, contents: [{ role: 'user', parts: [{ text: p.user }] }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 8192, responseMimeType: 'application/json' } });
  // Several models in turn (missing or overloaded → next); at most ~12 s on Gemini so Workers AI still has time before the platform cuts the request
  const models = [...new Set([env.GEMINI_MODEL || GEM_DEFAULT, GEM_FALLBACK, GEM_LITE])], end = Date.now() + 12e3;
  let why = '';
  for (const model of models) {
    const left = end - Date.now(); if (left < 3e3) break;
    let r, j;
    try { r = await fetch(GEM_URL + model + ':generateContent', { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY }, body, signal: AbortSignal.timeout(Math.min(8e3, left)) }); j = await r.json().catch(() => ({})); }
    catch (e) { why = model + ' timeout'; console.error('gemini', why); break; }
    if (r.status === 429) fail(429, 'Gemini ถูกใช้เกินโควตาของบัญชี ลองใหม่ภายหลัง', model + ' 429 ' + str((j.error || {}).message).slice(0, 120));
    why = model + ' ' + r.status + ' ' + str(((j.error || {}).status || '') + ' ' + ((j.error || {}).message || '')).slice(0, 160);
    if (r.status === 404 || r.status === 503 || r.status === 500) { console.error('gemini', why); continue; }
    if (!r.ok) { console.error('gemini', why); fail(502, 'เรียก Gemini ไม่สำเร็จ ลองใหม่อีกครั้ง', why); }
    const c = (j.candidates || [])[0] || {};
    return { model, text: ((c.content || {}).parts || []).map(x => x.text || '').join(''), finish: c.finishReason || '', usage: j.usageMetadata || null };
  }
  fail(503, 'Gemini ไม่พร้อมใช้ขณะนี้', why);
}
function writeParse(text) {
  const t = String(text || ''), a = t.indexOf('{'), b = t.lastIndexOf('}');
  let o; try { o = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
  return { draft: cut(o.draft, 6000), items: (Array.isArray(o.items) ? o.items : []).slice(0, 12).map(i => ({ item: cut(i && i.item, 200), status: ['covered', 'partial', 'missing'].includes(i && i.status) ? i.status : 'partial', note: cut(i && i.note, 300) })).filter(i => i.item),
    tips: (Array.isArray(o.tips) ? o.tips : []).slice(0, 3).map(x => cut(x, 300)).filter(Boolean) };
}
async function aiWrite(req, env, fy) {
  sameOrigin(req);
  const u = await me(req, env), b = await req.json().catch(() => ({}));
  if (!env.GEMINI_API_KEY && !env.AI) fail(501, 'ยังไม่ได้ตั้งค่า AI สำหรับผู้ช่วยเขียน');
  const k = str(b.k), mode = str(b.mode);
  if (!AI_KEY.test(k) || !WRITE_MODES[mode]) fail(400, 'คำขอไม่ถูกต้อง');
  if (!own(u, k)) fail(403, 'ใช้ผู้ช่วยเขียนได้เฉพาะตัวชี้วัดของตน');
  const x = { label: cut(b.label, 120), crit: cut(b.crit, 3000), narr: cut(b.narr, 5000), prev: cut(b.prev, 5000), ev: (Array.isArray(b.ev) ? b.ev : []).slice(0, 10).map(e => cut(e, 200)).filter(Boolean) };
  if (mode === 'draft' && !x.narr) fail(400, 'เขียนข้อเท็จจริงสั้น ๆ ก่อน แล้วให้ผู้ช่วยเรียบเรียง');
  if (mode === 'guide' && !x.prev) fail(400, 'ไม่มีผลปีก่อนของระดับนี้');
  // daily caps: whole system and per person (kept in the ai store, which reporters cannot read or write)
  const day = todayIso(), key = 'gem|' + day, cap = +env.GEMINI_DAILY_CALLS || 800, { st, at } = await loadState(env, fy), c = st.ai[key] || { n: 0, by: {} };
  if ((c.by[u.id] || 0) >= 40) fail(429, 'วันนี้ท่านใช้ผู้ช่วยเขียนครบ 40 ครั้งแล้ว ใช้ได้อีกครั้งพรุ่งนี้');
  const p = writePrompt(mode, x, fy), ops = [];
  let parsed = null, engine = '', model = '', err = null, why = '';
  // Gemini first; no key, its daily cap reached, or any failure → Workers AI does the same job
  if (env.GEMINI_API_KEY && c.n < cap) {
    try {
      const out = await gemCall(env, p); model = out.model; parsed = writeParse(out.text);
      if (!parsed) throw Object.assign(new Error(out.finish === 'MAX_TOKENS' ? 'ข้อความยาวเกินไป ลองแบ่งให้สั้นลง' : 'Gemini ตอบในรูปแบบที่อ่านไม่ได้ ลองใหม่อีกครั้ง'), { status: 502 });
      engine = 'gemini'; c.n++;
    } catch (e) { err = e; parsed = null; why = e.why || ((e.status || '') + ' ' + e.message); console.error('gemini → workers ai', why); }
  } else if (env.GEMINI_API_KEY) err = Object.assign(new Error('ผู้ช่วยเขียนถูกใช้ครบโควตาของวันนี้แล้ว ใช้ได้อีกครั้งพรุ่งนี้'), { status: 429 });
  if (!parsed && env.AI) {
    const ukey = 'usage|' + new Date().toISOString().slice(0, 10), limit = +env.AI_DAILY_NEURONS || 8000, before = (st.ai[ukey] || {}).n || 0;
    if (before >= limit) fail(429, 'โควตา AI ของวันนี้หมดแล้ว ใช้ได้อีกครั้ง 07:00 น.');
    model = env.AI_MODEL || AI_DEFAULT;
    let r;
    try { r = await aiCall(env, model, [{ role: 'system', content: p.system }, { role: 'user', content: p.user }], 2400); }
    catch (e) { console.error('workers ai write', e.stack || e); fail(502, 'ผู้ช่วยเขียนไม่ตอบ ลองใหม่อีกครั้ง'); }
    ops.push({ s: 'ai', k: ukey, v: { n: before + aiNeurons(model, r.usage, x), limit } });
    parsed = writeParse(r.text); engine = 'workers';
    if (!parsed) { console.error('workers ai write parse', String(r.text).slice(0, 300)); await writeState(env, fy, at, ops, u); fail(502, 'ผู้ช่วยเขียนตอบในรูปแบบที่อ่านไม่ได้ ลองใหม่อีกครั้ง'); }
  }
  if (!parsed) throw err;
  c.by[u.id] = (c.by[u.id] || 0) + 1; ops.push({ s: 'ai', k: key, v: c });
  await writeState(env, fy, at, ops, u);
  return Object.assign(parsed, { mode, model, engine, left: 40 - c.by[u.id] }, why ? { fallback: why } : {}); // why Gemini was skipped (status + Google's message, never the key)
}
const extOf = name => (String(name).split('.').pop() || '').toLowerCase();
async function upload(req, env, fy) {
  sameOrigin(req);
  const u = await me(req, env), q = new URL(req.url).searchParams, key = q.get('key') || '', name = str(q.get('name')).slice(0, 200), ext = extOf(name);
  if (!env.FILES_FOLDER_ID) fail(501, 'ยังไม่ได้ตั้งค่าโฟลเดอร์เก็บไฟล์หลักฐาน');
  if (!own(u, key)) fail(403, 'แนบไฟล์ได้เฉพาะส่วนที่รับผิดชอบ');
  if (!FILE_TYPES[ext]) fail(415, 'ไม่รองรับไฟล์ .' + ext);
  if (!editable((await loadState(env, fy)).st, u, fy)) fail(409, 'รายงานนี้ส่งตรวจแล้ว แก้ไขได้เมื่อ กปม. ส่งกลับ');
  const data = await req.arrayBuffer();
  if (data.byteLength > MAX_FILE) fail(413, 'ไฟล์ใหญ่กว่า 10 MB');
  const b = 'cbe' + crypto.randomUUID(), meta = { name, parents: [await levelFolder(env, fy, key)], mimeType: FILE_TYPES[ext], description: key + ' · ' + u.id };
  const r = await g(env, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id', { method: 'POST', drive: true,
    headers: { 'content-type': 'multipart/related; boundary=' + b },
    body: new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${FILE_TYPES[ext]}\r\n\r\n`, data, `\r\n--${b}--`]) })
    .catch(e => { if (/storageQuota/.test(e.message)) fail(507, 'Drive ไม่มีพื้นที่ให้บัญชีระบบ ต้องตั้งค่า DRIVE_OAUTH ของเจ้าของโฟลเดอร์'); throw e; });
  const { id } = await r.json();
  return { id, url: '/api/file/' + id };
}
// Files are served only to people who can see the indicator that references them
// Excel export: the form sheet itself (same layout, formatting and formulas as the database sheet), after writing
// every level saved in the system back into it, so the file matches what the app shows
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
async function exportForm(req, env, fy) {
  const u = await me(req, env), part = str(new URL(req.url).searchParams.get('part')).toUpperCase();
  const ind = Object.keys(IND_PARTS).find(k => IND_PARTS[k].includes(part));
  if (!ind) fail(400, 'ไม่รู้จักแบบฟอร์ม ' + part);
  if (u.role === 'reporter' && ind !== u.ind) fail(403, 'ส่งออกได้เฉพาะตัวชี้วัดของตน');
  const f = (await system(env)).forms.find(x => x.fy === fy && x.code === part);
  if (!f) fail(404, 'ยังไม่ได้ผูกแบบฟอร์ม ' + part + ' ปีบัญชี ' + fy);
  const { st } = await loadState(env, fy), pre = ind + '|' + part + '|';
  const ops = Object.keys(st.patch).filter(k => k.startsWith(pre) && !k.endsWith('|self') && st.patch[k]).map(k => ({ s: 'patch', k, v: st.patch[k] }));
  try { await mirror(env, fy, ops); await writeSelf(env, fy, st.patch, ind, part); } catch (e) { console.error('export mirror', e.stack || e); } // still export what the sheet holds
  try { await writeReport(env, fy, st, ind, part, u); } catch (e) { console.error('export report tab', e.stack || e); }
  const r = await g(env, `${DRIVE}${encodeURIComponent(f.id)}/export?mimeType=${encodeURIComponent(XLSX_MIME)}`);
  const d = bkk(), name = `CBE ${fy} ${part} รายงานผล ${d.getUTCDate()} ${MONTHS[fyMonth(d)]} ${d.getUTCFullYear() + 543}.xlsx`;
  await appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', [[stamp(), u.id, label(u), 'ส่งออก Excel ' + part]]);
  return new Response(r.body, { headers: { 'content-type': XLSX_MIME, 'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}
// Tab '3.รายงานผลรวมขั้นตอน' (system-owned, rebuilt on every export; parseForm never reads it): the SE-AM report layout
// (แบบฟอร์มรายงานผลการดำเนินงาน SEAM, columns A–AL) with every step of every level under its criteria: form steps, steps the
// unit added and GAP steps, each as a plan row and a result row, next to the narrative, evidence and กปม. remarks.
const REPORT_TAB = '3.รายงานผลรวมขั้นตอน', OLD_STEP_TAB = '3.ขั้นตอนรายระดับ', RCOLS = 40; // A..AN: AM/AN = กปม. feedback on the action plan / GAP plan (sent ones only) // A..AL
const colA1 = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
function reportGrid(fy, st, ind, part, subs, m) {
  const rows = [], merges = [], kinds = [], formulas = [], n12 = a => Array.from({ length: 12 }, (_, i) => +((a || [])[i]) || 0), tot = a => a.reduce((x, y) => x + y, 0);
  const cell = v => v ? Math.round(v * 100) / 100 : '', pct = (a, b) => b ? Math.round(a / b * 10000) / 10000 : '', blank = () => Array(RCOLS).fill('');
  const W = subs.reduce((a, s) => a + s.weight, 0) || 1;
  const merge = (r1, r2, c1, c2) => { if (r2 > r1 || c2 > c1) merges.push([r1, r2 + 1, c1, c2 + 1]); };
  subs.forEach(s => {
    const self = selfOf(fy, st.patch, ind, part, s.code), h = blank();
    h[0] = s.code; h[1] = s.name; h[9] = s.weight; h[10] = self != null ? self : ''; h[11] = self != null ? self * s.weight / W : ''; h[12] = 'คะแนน';
    if (s.hRow) formulas.push([rows.length, 30, `='${FORM_TAB.slice(1, -1)}'!V${s.hRow}`], [rows.length, 31, `=AE${rows.length + 9}*J${rows.length + 9}/${W}`]);
    rows.push(h); kinds.push('sub');
    s.levels.forEach(L => {
      const p = st.patch[[ind, part, s.code, L.level].join('|')] || {}, steps = [];
      L.steps.forEach((x, i) => steps.push({ n: (p.sn || [])[i] || x.name, u: x.unit, t: x.target, pl: (p.plan || [])[i] || x.plan, r: (p.res || [])[i] || x.result }));
      (p.cs || []).forEach(c => steps.push({ n: c.n, u: c.u, mo: c.mo, t: c.t, pl: c.p, r: c.r }));
      (p.gs || []).forEach(c => steps.push({ n: '[GAP] ' + str(c.n), u: c.u, mo: c.mo, t: c.t, pl: c.p, r: c.r }));
      const mr = (L.mr || []).map((x, i) => ({ req: x.req, has: (p.mr || [])[i] ? p.mr[i][0] : x.has, ev: (p.mr || [])[i] ? str(p.mr[i][1]) + ((p.mr[i][2] || []).length ? '\n' + p.mr[i][2].map(f => '- ' + f.name).join('\n') : '') : x.evidence }));
      const n = Math.max(2, steps.length * 2, mr.length), r0 = rows.length;
      for (let k = 0; k < n; k++) { rows.push(blank()); kinds.push(k % 2 ? 'res' : 'plan'); }
      const R = k => rows[r0 + k];
      R(0)[1] = 'ระดับ ' + L.level; R(0)[2] = L.criteria; R(0)[7] = typeof p.gapNote === 'string' && p.gapNote ? L.gap + '\n' + p.gapNote : L.gap;
      R(0)[32] = typeof p.narrative === 'string' ? p.narrative : L.narrative; R(0)[36] = str(p.remark); R(0)[37] = str(p.note);
      const fb = (st.pfb || {})[[ind, part, s.code, L.level].join('|')], fbSent = (st.pfsent || {})[ind + '|' + part]; if (fb && fbSent && fb.at <= fbSent.at) { R(0)[38] = str(fb.p); R(0)[39] = str(fb.g); }
      steps.forEach((x, i) => {
        const pl = n12(x.pl), r = n12(x.r), isPct = x.mo === 'pct', tg = isPct ? 100 : (+x.t || tot(pl)), cp = isPct ? Math.max(0, ...pl.slice(0, m + 1)) : tot(pl.slice(0, m + 1)), cr = isPct ? Math.max(0, ...r.slice(0, m + 1)) : tot(r.slice(0, m + 1)), all = isPct ? Math.max(...r) : tot(r);
        const a = R(2 * i), b = R(2 * i + 1);
        a[8] = str(x.n) || '(ไม่ระบุชื่อ)'; a[10] = tg || ''; a[12] = isPct ? '%' : str(x.u); a[13] = 'แผน'; b[13] = 'ผล';
        pl.forEach((v, j) => { a[14 + j] = cell(v); }); r.forEach((v, j) => { b[14 + j] = cell(v); });
        a[26] = cell(cp); b[26] = cell(cr); a[27] = pct(cr, cp); a[28] = cell(tg); b[28] = cell(all); a[29] = pct(Math.min(all, tg), tg);
        [8, 9, 10, 11, 12, 27, 29].forEach(c => merge(r0 + 2 * i, r0 + 2 * i + 1, c, c));
      });
      mr.forEach((x, i) => { R(i)[33] = x.req; R(i)[34] = x.has ? '✓' : ''; R(i)[35] = x.ev; });
      merge(r0, r0 + n - 1, 1, 1); merge(r0, r0 + n - 1, 2, 6); merge(r0, r0 + n - 1, 7, 7); merge(r0, r0 + n - 1, 32, 32); merge(r0, r0 + n - 1, 38, 38); merge(r0, r0 + n - 1, 39, 39); merge(r0, r0 + n - 1, 36, 36); merge(r0, r0 + n - 1, 37, 37);
    });
  });
  return { rows, merges, kinds, formulas, W };
}
async function writeReport(env, fy, st, ind, part, u) {
  const f = await form(env, fy, part); if (!f) return;
  const meta = await (await g(env, `${SHEETS}${f.id}?fields=sheets.properties(sheetId,title)`)).json(), sheetOf = t => ((meta.sheets || []).find(x => x.properties.title === t) || { properties: {} }).properties.sheetId;
  const m = fyMonth(bkk()), { rows, merges, kinds, formulas } = reportGrid(fy, st, ind, part, f.data.subs, m), N = 8 + rows.length;
  const total = f.data.subs.reduce((a, s) => { const v = selfOf(fy, st.patch, ind, part, s.code); return a + (v != null ? v * s.weight : 0); }, 0) / (f.data.subs.reduce((a, s) => a + s.weight, 0) || 1);
  // rebuilt from scratch: drop the old tab (and the earlier steps-only tab), then add a fresh one after the summary
  const drop = [sheetOf(REPORT_TAB), sheetOf(OLD_STEP_TAB)].filter(x => x != null).map(sheetId => ({ deleteSheet: { sheetId } }));
  const sid = (await (await g(env, `${SHEETS}${f.id}:batchUpdate`, { method: 'POST', json: { requests: drop.concat([{ addSheet: { properties: { title: REPORT_TAB, index: 1, gridProperties: { rowCount: N + 10, columnCount: RCOLS, frozenRowCount: 8, frozenColumnCount: 2, hideGridlines: true } } } }]) } })).json()).replies.slice(-1)[0].addSheet.properties.sheetId;
  const q = `'${REPORT_TAB}'`, head = [
    [`รายงานผลการดำเนินงานตามตัวชี้วัด ${part} ประจำปีบัญชี ${fy}`],
    ['แบบฟอร์ม', '', part, '', '', '', '', '', '', 'คะแนนเป้าหมาย', '', '', total ? Math.round(total * 10000) / 10000 : ''],
    ['ข้อมูล ณ', '', stamp() + ' · ส่งออกโดย ' + label(u)],
    ['ติดตามถึงเดือน', '', MONTHS[m]],
    ['หากมีข้อสงสัยให้ติดต่อ กองประเมินผล 343'], [],
    ['ลำดับ', 'ระดับ', 'ค่าเกณฑ์วัด', '', '', '', '', 'วิเคราะห์ GAP', 'ขั้นตอนการดำเนินงาน', 'น้ำหนัก', 'เป้าหมาย', 'คะแนนถ่วง', 'หน่วยนับ', 'แผนผล', 'กำหนดระยะเวลาการดำเนินงานแต่ละขั้นตอน/กิจกรรม', '', '', '', '', '', '', '', '', '', '', '',
      'ความก้าวหน้าเทียบ\nแผนสะสมถึง ' + MONTHS[m], '', 'ความก้าวหน้าเทียบ\nแผนทั้งปี', '', 'คะแนน\nปัจจุบัน', 'คะแนนถ่วงน้ำหนัก', 'รายละเอียดผลการดำเนินงานตามแผนการดำเนินงาน', 'Minimum Requirement ตามที่ สคร.', 'มีเอกสาร', 'ชื่อหลักฐานประกอบผลการดำเนินงาน', 'ข้อสังเกตของ กปม.', 'คำอธิบายเพิ่มเติม', 'ข้อเสนอแนะต่อแผนการดำเนินงาน (กปม.)', 'ข้อเสนอแนะต่อแผนปรับปรุง GAP (กปม.)'],
    Array(14).fill('').concat(MONTHS, ['สะสม', '%', 'ทั้งปี', '%'])];
  await putRanges(env, f.id, [{ range: `${q}!A1:AN${N}`, values: head.concat(rows) }]);
  if (formulas.length) await g(env, `${SHEETS}${f.id}/values:batchUpdate`, { method: 'POST', json: { valueInputOption: 'USER_ENTERED', data: formulas.map(([r, c, v]) => ({ range: `${q}!${colA1(c)}${r + 9}`, values: [[v]] })) } });
  const rng = (r1, r2, c1, c2) => ({ sheetId: sid, startRowIndex: r1, endRowIndex: r2, startColumnIndex: c1, endColumnIndex: c2 });
  const hex = h => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });
  const fmt = (r, f, fields) => ({ repeatCell: { range: r, cell: { userEnteredFormat: f }, fields: 'userEnteredFormat(' + fields + ')' } });
  const widths = [57, 63, 90, 90, 90, 90, 90, 300, 300, 60, 70, 70, 70, 50].concat(Array(12).fill(58), [70, 66, 70, 66, 66, 80, 480, 300, 60, 300, 260, 160, 320, 320]);
  const line = { style: 'SOLID', color: hex('#BFBFBF') }, reqs = [
    fmt(rng(0, N, 0, RCOLS), { verticalAlignment: 'TOP', wrapStrategy: 'WRAP', textFormat: { fontSize: 10 } }, 'verticalAlignment,wrapStrategy,textFormat'),
    fmt(rng(0, 5, 0, RCOLS), { wrapStrategy: 'OVERFLOW_CELL' }, 'wrapStrategy'), // no merge here: a merge may not cross the frozen columns
    fmt(rng(0, 1, 0, RCOLS), { textFormat: { bold: true, fontSize: 14 } }, 'textFormat'),
    fmt(rng(1, 5, 0, 2), { backgroundColor: hex('#F2F2F2'), textFormat: { bold: true } }, 'backgroundColor,textFormat'),
    fmt(rng(1, 2, 9, 12), { backgroundColor: hex('#ECECEC'), textFormat: { bold: true }, horizontalAlignment: 'CENTER' }, 'backgroundColor,textFormat,horizontalAlignment'),
    fmt(rng(1, 2, 12, 13), { textFormat: { bold: true }, horizontalAlignment: 'CENTER', numberFormat: { type: 'NUMBER', pattern: '0.0000' } }, 'textFormat,horizontalAlignment,numberFormat'),
    fmt(rng(4, 5, 0, RCOLS), { textFormat: { foregroundColor: hex('#0070C0') } }, 'textFormat'),
    fmt(rng(6, 8, 0, RCOLS), { backgroundColor: hex('#F2F2F2'), horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', textFormat: { bold: true } }, 'backgroundColor,horizontalAlignment,verticalAlignment,textFormat'),
    fmt(rng(6, 8, 14, 26), { backgroundColor: hex('#FFFF66') }, 'backgroundColor'),
    fmt(rng(8, N, 8, 32), { horizontalAlignment: 'CENTER' }, 'horizontalAlignment'), fmt(rng(8, N, 8, 9), { horizontalAlignment: 'LEFT' }, 'horizontalAlignment'),
    fmt(rng(8, N, 27, 28), { numberFormat: { type: 'PERCENT', pattern: '0.00%' } }, 'numberFormat'), fmt(rng(8, N, 29, 30), { numberFormat: { type: 'PERCENT', pattern: '0.00%' } }, 'numberFormat'),
    fmt(rng(8, N, 30, 32), { numberFormat: { type: 'NUMBER', pattern: '0.0000' } }, 'numberFormat'), fmt(rng(8, N, 34, 35), { horizontalAlignment: 'CENTER', textFormat: { bold: true, foregroundColor: hex('#0B8A60') } }, 'horizontalAlignment,textFormat'),
    { updateBorders: { range: rng(6, N, 0, RCOLS), top: line, bottom: line, left: line, right: line, innerHorizontal: line, innerVertical: line } },
{ mergeCells: { range: rng(6, 8, 2, 7), mergeType: 'MERGE_ALL' } }, { mergeCells: { range: rng(6, 7, 14, 26), mergeType: 'MERGE_ALL' } },
    { mergeCells: { range: rng(6, 7, 26, 28), mergeType: 'MERGE_ALL' } }, { mergeCells: { range: rng(6, 7, 28, 30), mergeType: 'MERGE_ALL' } }
  ].concat([0, 1, 7, 8, 9, 10, 11, 12, 13, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39].map(c => ({ mergeCells: { range: rng(6, 8, c, c + 1), mergeType: 'MERGE_ALL' } })),
    widths.map((px, c) => ({ updateDimensionProperties: { range: { sheetId: sid, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } })));
  kinds.forEach((k, i) => {
    if (k === 'sub') reqs.push(fmt(rng(8 + i, 9 + i, 0, RCOLS), { backgroundColor: hex('#E2EFD9'), textFormat: { bold: true }, verticalAlignment: 'MIDDLE' }, 'backgroundColor,textFormat,verticalAlignment'),
      fmt(rng(8 + i, 9 + i, 10, 12), { numberFormat: { type: 'NUMBER', pattern: '0.0000' } }, 'numberFormat'));
    else if (k === 'plan') reqs.push(fmt(rng(8 + i, 9 + i, 13, 26), { backgroundColor: hex('#FEF2CB') }, 'backgroundColor'));
  });
  merges.forEach(([r1, r2, c1, c2]) => reqs.push({ mergeCells: { range: rng(8 + r1, 8 + r2, c1, c2), mergeType: 'MERGE_ALL' } }));
  await g(env, `${SHEETS}${f.id}:batchUpdate`, { method: 'POST', json: { requests: reqs } });
}
async function download(req, env, fy, id) {
  const u = await me(req, env), { st } = await loadState(env, fy);
  let file = null, key = null;
  Object.keys(st.patch).some(k => (st.patch[k].mr || []).some(m => (m[2] || []).some(f => { if (f && f.id === id) { file = f; key = k; } return file; })));
  if (!file || (u.role === 'reporter' && key.split('|')[0] !== u.ind)) fail(404, 'ไม่พบไฟล์');
  const r = await g(env, `${DRIVE}${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { drive: true }).catch(e => { if (e.google === 404) fail(404, 'ไฟล์ถูกลบออกจาก Drive แล้ว'); throw e; });
  const ext = extOf(file.name);
  return new Response(r.body, { headers: { 'content-type': INLINE.includes(ext) ? FILE_TYPES[ext] : 'application/octet-stream', 'x-content-type-options': 'nosniff',
    'content-disposition': (INLINE.includes(ext) ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(file.name), 'cache-control': 'private, no-store' } });
}

/* ---------- problem reports / suggestions from users ----------
   Tab "issue": A id | B at | C user | D who | E type | F page | G text | H image (Drive file ID) | I done (who · when).
   Each report is kept first, then pushed to LINE. Receivers: employees ticked in the app (tab "line", column F = "issue");
   nobody ticked → every กปม. account linked to LINE. */
const ISSUE_TYPES = ['แจ้งปัญหา', 'ข้อเสนอแนะ', 'สอบถามการใช้งาน'], ISSUE_IMG_MAX = 4 * 1024 * 1024, ISSUE_SEEN = {};
async function issueRows(env) {
  let rows;
  try { [rows] = await getRanges(env, env.SYSTEM_SHEET_ID, ['issue!A2:I']); }
  catch (e) { // first use: create the tab (a passing Google error must not try to)
    if (e.google && e.google !== 400) throw e;
    await g(env, `${SHEETS}${env.SYSTEM_SHEET_ID}:batchUpdate`, { method: 'POST', json: { requests: [{ addSheet: { properties: { title: 'issue' } } }] } });
    await putRanges(env, env.SYSTEM_SHEET_ID, [{ range: 'issue!A1:I1', values: [['id', 'at', 'user', 'who', 'type', 'page', 'text', 'image', 'done']] }]);
    rows = [];
  }
  return rows.map((r, i) => ({ row: i + 2, id: str(r[0]), at: str(r[1]), user: str(r[2]), who: str(r[3]), type: str(r[4]), page: str(r[5]), text: str(r[6]), img: str(r[7]), done: str(r[8]) })).filter(r => r.id);
}
async function issueLinks(env) { // linked employees and who receives the reports
  const [sys, [rows]] = [await system(env), await getRanges(env, env.SYSTEM_SHEET_ID, ['line!A2:F'])];
  const all = rows.map((r, i) => ({ row: i + 2, id: str(r[0]), user: str(r[1]), on: str(r[5]) === 'issue' })).filter(r => r.id && r.user && sys.users[r.id]);
  const u = r => sys.users[r.id], picked = all.some(r => r.on);
  return all.map(r => ({ ...r, name: str(u(r).name) || r.id, audit: rolesOf(u(r)).some(x => x.role === 'audit') })).map(r => ({ ...r, on: picked ? r.on : r.audit }));
}
// The picture link works without signing in (the LINE app loads it), so it is signed and expires
async function issueSig(env, id, exp) { return b64url(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode('issue-img|' + id + '|' + exp))); }
async function issueUrl(env, origin, id, days) { const e = Date.now() + days * 864e5; return `${origin}/api/issue/img?id=${encodeURIComponent(id)}&e=${e}&s=${await issueSig(env, id, e)}`; }
async function issueImg(req, env) {
  const q = new URL(req.url).searchParams, id = str(q.get('id')), e = +q.get('e') || 0; let ok = false;
  try { ok = await crypto.subtle.verify('HMAC', await hmacKey(env), unb64url(str(q.get('s'))), enc.encode('issue-img|' + id + '|' + e)); } catch (x) { /* malformed signature */ }
  if (!ok || e < Date.now()) fail(403, 'ลิงก์ภาพหมดอายุ เปิดดูได้ในระบบ เมนู แจ้งปัญหา');
  const r = await g(env, `${DRIVE}${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { drive: true }).catch(x => { if (x.google === 404) fail(404, 'ไม่พบภาพ'); throw x; });
  return new Response(r.body, { headers: { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });
}
async function issueSave(env, id, u, bytes) {
  if (!env.FILES_FOLDER_ID) return '';
  const b = 'cbe' + crypto.randomUUID(), meta = { name: `${id}.jpg`, parents: [await childFolder(env, env.FILES_FOLDER_ID, 'แจ้งปัญหาระบบ', 'แจ้งปัญหาระบบ')], mimeType: 'image/jpeg', description: 'issue · ' + u.id };
  const r = await g(env, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id', { method: 'POST', drive: true, headers: { 'content-type': 'multipart/related; boundary=' + b },
    body: new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: image/jpeg\r\n\r\n`, bytes, `\r\n--${b}--`]) });
  return (await r.json()).id;
}
async function issueNew(req, env) {
  sameOrigin(req);
  const u = await me(req, env);
  if (+req.headers.get('content-length') > ISSUE_IMG_MAX * 1.4) fail(413, 'ภาพใหญ่เกินไป เลือกเฉพาะส่วนที่มีปัญหา');
  const b = await req.json().catch(() => ({})), text = str(b.text), type = ISSUE_TYPES.includes(b.type) ? b.type : ISSUE_TYPES[0], page = str(b.page).slice(0, 200), dev = str(b.dev).slice(0, 80);
  if (!text) fail(400, 'กรุณาพิมพ์รายละเอียด');
  if (text.length > 1500) fail(400, 'ข้อความยาวเกิน 1,500 ตัวอักษร');
  let bytes = null;
  if (b.img) {
    try { bytes = Uint8Array.from(atob(String(b.img)), c => c.charCodeAt(0)); } catch (e) { /* not base64 */ }
    if (!bytes || bytes[0] !== 0xFF || bytes[1] !== 0xD8) fail(415, 'ไฟล์ภาพไม่ถูกต้อง');
    if (bytes.length > ISSUE_IMG_MAX) fail(413, 'ภาพใหญ่เกินไป เลือกเฉพาะส่วนที่มีปัญหา');
  }
  const seen = ISSUE_SEEN[u.id] = (ISSUE_SEEN[u.id] || []).filter(t => Date.now() - t < 600e3); // per isolate: keeps one person from using up the LINE quota
  if (seen.length >= 5) fail(429, 'แจ้งได้ไม่เกิน 5 เรื่องใน 10 นาที กรุณารอสักครู่');
  seen.push(Date.now());
  const origin = new URL(req.url).origin, at = stamp(), id = 'P' + Date.now().toString(36).toUpperCase(), who = label(u), full = page + (dev ? ' · ' + dev : '');
  let img = ''; if (bytes) try { img = await issueSave(env, id, u, bytes); } catch (e) { console.error('issue image', e.stack || e); } // the report matters more than its picture
  await issueRows(env); // makes sure the tab exists
  await appendRows(env, env.SYSTEM_SHEET_ID, 'issue!A:I', [[id, at, u.id, who, type, full, text, img, '']]);
  let sent = 0;
  if (env.LINE_CHANNEL_TOKEN) try {
    const to = (await issueLinks(env)).filter(r => r.on), side = n => Math.max(1, Math.min(4000, Math.round(+n) || 0)), w = side(b.w), h = Math.min(side(b.h), w * 3);
    const flx = bubble({ tone: type === ISSUE_TYPES[0] ? C.warn : C.blue, tag: type, eyebrow: at, title: who, sub: u.ind ? 'ผู้รายงาน ' + (u.part || u.ind) : roleLabel(u),
      body: [txt(text, { wrap: true, color: C.ink, size: 'md' }), sep(), row('หน้า', page || '-'), ...(dev ? [row('อุปกรณ์', dev)] : []), row('เลขที่', id)], url: origin + '/?go=issues', button: 'เปิดรายการแจ้งปัญหา' });
    if (img) { const url = await issueUrl(env, origin, img, 30); flx.hero = { type: 'image', url, size: 'full', aspectRatio: `${w}:${h}`, aspectMode: 'fit', backgroundColor: '#EEF3FC', action: { type: 'uri', label: 'ดูภาพ', uri: url } }; }
    const res = await Promise.all(to.map(r => linePush(env, r.user, [flex(`${type} จาก ${who}: ${text.replace(/\s+/g, ' ')}`, flx)], 'issue|' + id + '|' + r.id).then(() => 1, e => { console.error('issue line', r.id, e.message); return 0; })));
    sent = res.reduce((x, y) => x + y, 0);
  } catch (e) { console.error('issue line', e.stack || e); }
  await logLine(env, u, `${type} ${id}: ${text.replace(/\s+/g, ' ').slice(0, 100)}`).catch(e => console.error('issue log', e.message));
  return { id, sent, img: !!img };
}
async function issueAdmin(req, env) { const u = await me(req, env); if (u.role !== 'audit') fail(403, 'เฉพาะ กปม.'); return u; }
async function issueList(req, env) {
  await issueAdmin(req, env);
  const origin = new URL(req.url).origin, rows = (await issueRows(env)).slice(-100).reverse(), line = !!env.LINE_CHANNEL_TOKEN;
  return { rows: await Promise.all(rows.map(async r => ({ id: r.id, at: r.at, who: r.who, type: r.type, page: r.page, text: r.text, done: r.done, img: r.img ? await issueUrl(env, origin, r.img, 1) : '' }))),
    line, links: line ? (await issueLinks(env)).map(r => ({ id: r.id, name: r.name, audit: r.audit, on: r.on })) : [] };
}
async function issueDone(req, env) {
  sameOrigin(req);
  const u = await issueAdmin(req, env), b = await req.json().catch(() => ({})), r = (await issueRows(env)).find(x => x.id === str(b.id));
  if (!r) fail(404, 'ไม่พบเรื่องนี้');
  const done = b.done === true ? stamp() + ' · ' + label(u) : '';
  await putRanges(env, env.SYSTEM_SHEET_ID, [{ range: `issue!I${r.row}`, values: [[done]] }]);
  await logLine(env, u, (done ? 'ปิดเรื่อง ' : 'เปิดเรื่องอีกครั้ง ') + r.id);
  return { done };
}
async function issueTo(req, env) {
  sameOrigin(req);
  const u = await issueAdmin(req, env), b = await req.json().catch(() => ({})), ids = Array.isArray(b.ids) ? b.ids.map(str) : [], links = await issueLinks(env), on = links.filter(r => ids.includes(r.id));
  if (!on.length) fail(400, 'เลือกผู้รับอย่างน้อย 1 คน');
  await putRanges(env, env.SYSTEM_SHEET_ID, [{ range: 'line!F1', values: [['receives']] }].concat(links.map(r => ({ range: `line!F${r.row}`, values: [[on.includes(r) ? 'issue' : '']] }))));
  await logLine(env, u, 'ตั้งผู้รับแจ้งปัญหาทาง LINE: ' + on.map(r => r.name).join(', '));
  return { links: links.map(r => ({ id: r.id, name: r.name, audit: r.audit, on: on.includes(r) })) };
}

/* ---------- LINE notifications (Messaging API) ----------
   Linking: a signed-in user asks for a 6-digit code (10 minutes, single use), adds the OA as a friend and sends the code
   in the chat; the webhook stores the LINE user ID. Tab "line": A id | B line_user | C linked_at | D code | E code_exp (ms).
   Jobs (POST /api/notify, header x-cron-key = CRON_KEY), run daily at 08:00 by .github/workflows/line-notify.yml:
     day 1  reporters: levels planned for last month (due on the 5th) + levels behind plan
     day 6  กปม.: monthly summary of every indicator + overdue levels
     daily  reporters: plan-entry window closes in 3 days
   Event: กปม. opens/closes a plan-entry window → reporters are told at once. */
const LINE_API = 'https://api.line.me/v2/bot/message/', CODE_MIN = 10, THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const WIN_NAME = { plan: 'แผนการดำเนินงาน', gap: 'แผนปรับปรุง GAP' };
const C = { navy: '#0B2E9E', blue: '#1F5BFF', ink: '#0E1A3A', mute: '#5E6B88', line: '#E3E8F3', ok: '#0B8A60', bad: '#C4253F', warn: '#B86E00', gap: '#D9730D', soft: '#F3F6FC' };
const thDay = iso => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${THAI_MONTHS[m - 1]} ${y + 543}`; };
const todayIso = (plus = 0) => new Date(Date.now() + 7 * 3600e3 + plus * 864e5).toISOString().slice(0, 10);

async function lineRows(env) {
  const [rows] = await getRanges(env, env.SYSTEM_SHEET_ID, ['line!A2:E']);
  return rows.map((r, i) => ({ row: i + 2, id: str(r[0]), user: str(r[1]), at: str(r[2]), code: str(r[3]), exp: +r[4] || 0 })).filter(r => r.id);
}
const lineSet = (env, r) => putRanges(env, env.SYSTEM_SHEET_ID, [{ range: `line!A${r.row}:E${r.row}`, values: [[r.id, r.user, r.at, r.code, r.exp ? String(r.exp) : '']] }]);
async function lineUpsert(env, rows, id, patch) {
  const r = rows.find(x => x.id === id);
  if (r) return lineSet(env, Object.assign(r, patch));
  const n = Object.assign({ id, user: '', at: '', code: '', exp: 0 }, patch);
  return appendRows(env, env.SYSTEM_SHEET_ID, 'line!A:E', [[n.id, n.user, n.at, n.code, n.exp ? String(n.exp) : '']]);
}
async function lineStatus(env, id) {
  if (!env.LINE_CHANNEL_TOKEN) return { enabled: false };
  let r; try { r = (await lineRows(env)).find(x => x.id === id); } catch (e) { console.error('line tab', e.message); return { enabled: false }; }
  return { enabled: true, linked: !!(r && r.user), at: r && r.user ? r.at : '', addUrl: env.LINE_ADD_URL || '' };
}
async function lineApi(req, env, path) {
  sameOrigin(req);
  const u = await me(req, env);
  if (!env.LINE_CHANNEL_TOKEN) fail(503, 'ยังไม่ได้ตั้งค่า LINE ในระบบ ติดต่อ กปม.');
  if (path === 'status') return lineStatus(env, u.id);
  if (path === 'announce') return announce(req, env, u);
  const rows = await lineRows(env);
  if (path === 'code') {
    const live = new Set(rows.filter(r => r.exp > Date.now()).map(r => r.code));
    let code; do { code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000); } while (live.has(code));
    const exp = Date.now() + CODE_MIN * 60e3;
    await lineUpsert(env, rows, u.id, { code, exp });
    return { code, expiresAt: exp, addUrl: env.LINE_ADD_URL || '' };
  }
  if (path === 'unlink') { await lineUpsert(env, rows, u.id, { user: '', at: '', code: '', exp: 0 }); await logLine(env, u, 'ยกเลิกการเชื่อมต่อ LINE'); return { ok: true }; }
  if (path === 'test') {
    const r = rows.find(x => x.id === u.id);
    if (!r || !r.user) fail(409, 'ยังไม่ได้เชื่อมต่อ LINE');
    await linePush(env, r.user, [flex('ทดสอบการแจ้งเตือน CBE', bubble({ tag: 'ทดสอบ', eyebrow: label(u), title: 'ทดสอบการแจ้งเตือน',
      body: [txt('การแจ้งเตือนผ่าน LINE ใช้งานได้แล้ว คุณจะได้รับสรุปงานทุกวันที่ 1 ของเดือน', { wrap: true, color: C.ink })], url: new URL(req.url).origin }))], 'test|' + u.id + '|' + Date.now());
    return { ok: true };
  }
  fail(404, 'Not found');
}
// กปม. announcement to every linked reporter. Without send:true it only says who would get it.
async function announce(req, env, u) {
  if (u.role !== 'audit') fail(403, 'เฉพาะ กปม.');
  const b = await req.json().catch(() => ({})), text = str(b.text), isRep = x => x.role === 'reporter', name = id => str(sys.users[id].name) || id;
  const sys = await system(env), reps = Object.keys(sys.users).filter(id => rolesOf(sys.users[id]).some(isRep));
  const links = (await lineRows(env)).filter(r => r.user && reps.includes(r.id));
  if (b.send !== true) return { to: links.length, total: reps.length, names: links.map(r => name(r.id)) };
  if (!text) fail(400, 'ยังไม่ได้พิมพ์ข้อความ');
  if (text.length > 2000) fail(400, 'ข้อความยาวเกิน 2,000 ตัวอักษร');
  if (!links.length) fail(409, 'ยังไม่มีผู้รายงานที่เชื่อมต่อ LINE');
  // the text is part of the retry key: pressing send again the same day reaches only those who missed it
  const res = await Promise.all(links.map(r => linePush(env, r.user, [plain('📢 ประกาศจาก กองประเมินผล\n\n' + text + '\n\n' + new URL(req.url).origin)], 'ann|' + todayIso() + '|' + text + '|' + r.id)
    .then(() => '', e => { console.error('announce', r.id, e.message); return name(r.id); })));
  const failed = res.filter(Boolean), sent = links.length - failed.length;
  await logLine(env, u, `ส่งประกาศทาง LINE ถึงผู้รายงาน ${sent} คน${failed.length ? ' ไม่สำเร็จ ' + failed.length + ' คน' : ''}: ${text.replace(/\s+/g, ' ').slice(0, 120)}`);
  if (!sent) fail(502, 'ส่ง LINE ไม่สำเร็จ ลองใหม่อีกครั้ง หรือตรวจโควตาข้อความของ LINE OA');
  return { sent, failed };
}
const logLine = (env, u, what) => appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', [[stamp(), u.id, label(u), what]]);

// Webhook: signature check, then link by code / greet / help
async function lineWebhook(req, env, fy) {
  const raw = await req.text(), sig = req.headers.get('x-line-signature') || '';
  if (!env.LINE_CHANNEL_SECRET) fail(503, 'LINE not configured');
  const key = await crypto.subtle.importKey('raw', enc.encode(env.LINE_CHANNEL_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(raw)))));
  if (!sig || sig !== want) fail(401, 'bad signature');
  const events = (JSON.parse(raw || '{}').events || []), origin = new URL(req.url).origin;
  for (const ev of events) {
    const uid = ev.source && ev.source.userId; if (!uid || !ev.replyToken) continue;
    try { await lineEvent(env, fy, origin, ev, uid); } catch (e) {
      console.error('line webhook', e.stack || e);
      try { await lineReply(env, ev.replyToken, [plain('ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง หรือติดต่อ กองประเมินผล 343')]); } catch (e2) { console.error('line reply', e2.message); }
    }
  }
  return json({ ok: true });
}
// Rich menu sends these words; anything else that is not a 6-digit code gets the help card
const KEYWORDS = [[/^(สถานะ|สถานะของฉัน|status)$/i, 'status'], [/^(กำหนดส่ง|ปฏิทิน|deadline)$/i, 'deadline'], [/^(ช่วยเหลือ|help|เมนู|menu)$/i, 'help']];
async function lineEvent(env, fy, origin, ev, uid) {
  if (ev.type === 'follow') return lineReply(env, ev.replyToken, [helpMsg('ยินดีต้อนรับสู่การแจ้งเตือน CBE Reporting System', origin)]);
  if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text') return;
  const text = ev.message.text.replace(/\s/g, ''), kw = (KEYWORDS.find(k => k[0].test(text)) || [])[1];
  if (kw === 'help') return lineReply(env, ev.replyToken, [helpMsg('ช่วยเหลือ', origin)]);
  if (kw === 'deadline') return lineReply(env, ev.replyToken, [await deadlineMsg(env, fy, origin)]);
  if (kw === 'status') {
    const sys = await system(env), r = (await lineRows(env)).find(x => x.user === uid && sys.users[x.id]);
    if (!r) return lineReply(env, ev.replyToken, [helpMsg('ยังไม่ได้เชื่อมต่อบัญชี', origin)]);
    const u = sys.users[r.id], { st } = await loadState(env, fy), m = openFrom(st, true);
    const rs = rolesOf(u), msgs = [];
    for (const x of rs.filter(x => x.role === 'reporter')) msgs.push(await reporterMsg(env, fy, st, Object.assign({}, u, x), m, origin, 'status')); // every indicator the person reports
    if (!msgs.length || rs.some(x => x.role !== 'reporter')) msgs.push(await summaryMsg(env, fy, st, m, origin, 'status'));
    return lineReply(env, ev.replyToken, msgs.slice(0, 5));
  }
  if (!/^\d{6}$/.test(text)) return lineReply(env, ev.replyToken, [helpMsg('พิมพ์รหัส 6 หลักเพื่อเชื่อมต่อบัญชี', origin)]);
  const rows = await lineRows(env), r = rows.find(x => x.code === text);
  if (!r || r.exp < Date.now()) return lineReply(env, ev.replyToken, [plain(r ? 'รหัสนี้หมดอายุแล้ว กรุณาขอรหัสใหม่จากเมนูบัญชีในระบบ' : 'ไม่พบรหัสนี้ ตรวจสอบตัวเลขอีกครั้ง หรือขอรหัสใหม่จากเมนูบัญชีในระบบ')]);
  for (const o of rows) if (o.user === uid && o.id !== r.id) await lineSet(env, Object.assign(o, { user: '', at: '' })); // one LINE account ↔ one employee
  await lineSet(env, Object.assign(r, { user: uid, at: stamp(), code: '', exp: 0 }));
  const u = (await system(env)).users[r.id] || { id: r.id, role: '' };
  await logLine(env, u, 'เชื่อมต่อ LINE');
  return lineReply(env, ev.replyToken, [flex('เชื่อมต่อ LINE สำเร็จ', bubble({ tag: 'เชื่อมต่อสำเร็จ', eyebrow: 'รหัสพนักงาน ' + r.id, title: label(u), url: origin + '/?tab=dash', button: 'เปิดงานของฉัน',
    body: [txt('คุณจะได้รับการแจ้งเตือนจาก CBE Reporting System ทาง LINE นี้', { wrap: true, color: C.ink }), txt('กดเมนูด้านล่างเพื่อดูสถานะงานหรือกำหนดส่งได้ทุกเมื่อ', { size: 'xs', color: C.mute, margin: 'md', wrap: true }), txt('ยกเลิกได้ที่เมนูบัญชีในระบบ', { size: 'xs', color: C.mute, margin: 'sm' })] }))]);
}
const helpMsg = (title, url) => flex(title, bubble({ tag: 'ช่วยเหลือ', eyebrow: 'CBE Reporting System', title, panels: [[
  txt('วิธีเชื่อมต่อ', { weight: 'bold', color: C.ink }),
  txt('1. เข้าระบบ CBE แล้วกดชื่อของคุณที่มุมขวาบน', { wrap: true, size: 'sm', color: C.ink, margin: 'sm' }),
  txt('2. เลือก "เชื่อมต่อ LINE" แล้วกด "รับรหัส"', { wrap: true, size: 'sm', color: C.ink }),
  txt('3. ส่งรหัส 6 หลักในแชทนี้ (ใช้ได้ภายใน 10 นาที)', { wrap: true, size: 'sm', color: C.ink })], [
  txt('คำสั่งในแชท', { weight: 'bold', color: C.ink }),
  row('สถานะ', 'สรุปงานที่ต้องรายงานและงานล่าช้า'), row('กำหนดส่ง', 'วันส่งรายงานและช่วงกรอกแผน')]],
  body: [txt('ติดต่อสอบถาม กองประเมินผล โทร 343', { wrap: true, size: 'sm', color: C.ink, align: 'center' })], url }));
const plain = text => ({ type: 'text', text });

async function lineCall(env, path, body, retryKey) {
  const r = await fetch(LINE_API + path, { method: 'POST', headers: { authorization: 'Bearer ' + env.LINE_CHANNEL_TOKEN, 'content-type': 'application/json', ...(retryKey ? { 'x-line-retry-key': await uuidFrom(retryKey) } : {}) }, body: JSON.stringify(body) });
  if (!r.ok && r.status !== 409) throw new Error('LINE ' + r.status + ': ' + (await r.text()).slice(0, 300)); // 409 = already sent with this retry key
}
const lineReply = (env, token, messages) => lineCall(env, 'reply', { replyToken: token, messages });
const linePush = (env, to, messages, key) => lineCall(env, 'push', { to, messages }, key);
// Same job + day + person → same retry key, so a repeated cron run does not send twice
async function uuidFrom(s) {
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/* Flex building blocks: blue→white gradient, logo header, frosted-glass panels (translucent white + white edge) */
const flex = (altText, contents) => ({ type: 'flex', altText: altText.slice(0, 400), contents });
const txt = (text, o = {}) => ({ type: 'text', text: String(text).slice(0, 2000) || ' ', size: 'sm', ...o });
const box = (layout, contents, o = {}) => ({ type: 'box', layout, contents: contents.length ? contents : [{ type: 'filler' }], ...o });
const row = (left, right, o = {}) => box('horizontal', [txt(left, { flex: 0, color: o.lc || C.blue, weight: 'bold', size: 'xs' }), txt(right, { flex: 1, wrap: true, color: C.ink, size: 'sm' })], { spacing: 'md', margin: 'sm' });
const glass = (contents, o = {}) => box('vertical', contents, { backgroundColor: '#FFFFFFA6', borderWidth: '1px', borderColor: '#FFFFFF', cornerRadius: '14px', paddingAll: '12px', ...o });
const stat = (n, label, color) => glass([txt(String(n), { size: 'xxl', weight: 'bold', color, align: 'center' }), txt(label, { size: 'xxs', color: C.mute, align: 'center', wrap: true })], { flex: 1, paddingAll: '10px' });
const sep = () => ({ type: 'separator', margin: 'lg', color: '#D6E4FA' });
const chip = (text, color) => box('vertical', [txt(text, { size: 'xxs', weight: 'bold', color, align: 'center' })], { flex: 0, backgroundColor: color + '1F', cornerRadius: '10px', paddingStart: '8px', paddingEnd: '8px', paddingTop: '1px', paddingBottom: '1px' });
const pct = x => Math.max(0, Math.min(100, Math.round(x)));
// Progress / bar track: width in %, gradient or solid fill
function bar(p, color, h = '9px') {
  const fill = p > 0 ? [box('vertical', [], { width: Math.max(4, pct(p)) + '%', height: h, cornerRadius: '6px', ...(color ? { backgroundColor: color } : { background: { type: 'linearGradient', angle: '90deg', startColor: '#3F8CFF', endColor: C.blue } }) })] : [];
  return box('horizontal', fill, { height: h, cornerRadius: '6px', backgroundColor: '#D6E4FA' });
}
// 12 small columns (fiscal months), the current one highlighted
function columns(vals, cur) {
  const max = Math.max(1, ...vals);
  return [box('horizontal', vals.map((v, i) => box('vertical', [box('vertical', [], { height: Math.max(3, Math.round(v / max * 46)) + 'px', cornerRadius: '3px', backgroundColor: i === cur ? C.blue : i < cur ? '#1F5BFF66' : '#BFD6FB' })], { flex: 1, justifyContent: 'flex-end' })), { height: '48px', spacing: '4px', margin: 'md' }),
    box('horizontal', MONTHS.map((m, i) => txt(m.replace(/\./g, ''), { size: 'xxs', color: i === cur ? C.blue : C.mute, align: 'center', flex: 1, weight: i === cur ? 'bold' : 'regular' })), { spacing: '4px', margin: 'xs' })];
}
const TONES = { [C.blue]: ['#1F5BFF', '#3F8CFF', '#7CC0FF'], [C.navy]: ['#0B2E9E', '#1F5BFF', '#5FA8FF'], [C.ok]: ['#0B6E50', '#0B8A60', '#4CC79A'], [C.warn]: ['#B05A00', '#E07F00', '#FFC266'], [C.mute]: ['#36405A', '#5E6B88', '#9AA6C0'], [C.bad]: ['#8C1028', '#C4253F', '#F06C80'] };
function bubble({ tone = C.blue, tag, eyebrow, title, sub, stats, panels = [], body = [], url, button = 'เปิดระบบรายงานผล' }) {
  const g = TONES[tone] || TONES[C.blue], origin = url ? new URL(url).origin : '';
  const top = box('horizontal', [].concat(origin ? [{ type: 'image', url: origin + '/assets/line-logo.png', size: '86px', aspectRatio: '900:314', aspectMode: 'fit', flex: 0, align: 'start' }] : [txt('CBE', { weight: 'bold', color: '#FFFFFF', size: 'md', flex: 0 })], [{ type: 'filler' }],
    tag ? [box('vertical', [txt(tag, { size: 'xxs', weight: 'bold', color: '#FFFFFF', align: 'center' })], { flex: 0, backgroundColor: '#FFFFFF33', borderWidth: '1px', borderColor: '#FFFFFF99', cornerRadius: '12px', paddingStart: '10px', paddingEnd: '10px', paddingTop: '3px', paddingBottom: '3px' })] : []), { alignItems: 'center' });
  const b = { type: 'bubble', size: 'mega',
    header: box('vertical', [top].concat(eyebrow ? [txt(eyebrow, { size: 'xs', color: '#FFFFFFD9', margin: 'lg' })] : [], [txt(title, { size: 'lg', color: '#FFFFFF', weight: 'bold', wrap: true, margin: eyebrow ? 'none' : 'lg' })], sub ? [txt(sub, { size: 'xs', color: '#FFFFFFD9', wrap: true })] : []),
      { paddingAll: '16px', paddingBottom: '18px', background: { type: 'linearGradient', angle: '135deg', startColor: g[0], centerColor: g[1], endColor: g[2] } }),
    body: box('vertical', [].concat(stats ? [box('horizontal', stats, { spacing: 'sm' })] : [], panels.map(x => glass(x)), body.length ? [glass(body)] : []),
      { paddingAll: '14px', spacing: 'md', background: { type: 'linearGradient', angle: '180deg', startColor: '#D3E5FF', centerColor: '#EAF3FF', endColor: '#F5F9FF' } }),
    styles: { footer: { backgroundColor: '#F5F9FF' } } };
  if (url) b.footer = box('vertical', [box('vertical', [txt(button, { color: '#FFFFFF', weight: 'bold', align: 'center', size: 'md' })], { paddingAll: '11px', cornerRadius: '12px', background: { type: 'linearGradient', angle: '90deg', startColor: C.blue, endColor: '#3F8CFF' }, action: { type: 'uri', label: button.slice(0, 20), uri: url } })], { paddingAll: '14px', paddingTop: '0px' });
  return b;
}
function listBlock(head, color, items, max = 8, first) {
  if (!items.length) return [];
  return [txt(head, { weight: 'bold', color, margin: first ? 'none' : 'lg' })].concat(items.slice(0, max).map(x => row(x[0], x[1], { lc: color })))
    .concat(items.length > max ? [txt(`และอีก ${items.length - max} รายการ`, { size: 'xs', color: C.mute, margin: 'sm' })] : []);
}

/* What each level holds after the users' edits (same rules as the app) */
const sum12 = a => (a || []).reduce((x, y) => x + (+y || 0), 0);
const cum = (a, m) => { let s = 0; for (let i = 0; i <= m; i++) s += +((a || [])[i]) || 0; return s; };
const stTarget = st => st.mode === 'pct' ? 100 : (+st.target || sum12(st.plan) || 1);
const hasPlan = st => sum12(st.plan) > 0 || (!st.custom && +st.target > 0);
async function levelsOf(env, fy, st, ind, onlyPart) {
  const out = [];
  for (const part of IND_PARTS[ind]) {
    if (onlyPart && part !== onlyPart) continue;
    const f = await form(env, fy, part); if (!f) continue;
    for (const s of f.data.subs) for (const L of s.levels) {
      const key = [ind, part, s.code, L.level].join('|'), p = st.patch[key] || {};
      const steps = L.steps.map((x, i) => ({ plan: (p.plan || [])[i] || x.plan, result: (p.res || [])[i] || x.result, target: x.target }))
        .concat((p.cs || []).map(x => ({ custom: true, plan: x.p, result: x.r, target: x.t, mode: x.mo })));
      const gsteps = (p.gs || []).map(x => ({ custom: true, plan: x.p, result: x.r, target: x.t, mode: x.mo }));
      out.push({ part, code: s.code, name: s.name, level: L.level, label: (IND_PARTS[ind].length > 1 ? part + ' ' : '') + s.code + ' ระดับ ' + L.level, steps, gsteps,
        mrMissing: L.mr.filter((r, i) => !/^เอกสารประกอบอื่น/.test(r.req) && !((p.mr || [])[i] ? p.mr[i][0] : r.has)).length });
    }
  }
  return out;
}
const dueIn = (list, m) => list.some(st => hasPlan(st) && (+((st.plan || [])[m]) || 0) > 0);
const behind = (list, m) => m >= 0 && list.some(st => hasPlan(st) && cum(st.result, m) < Math.min(cum(st.plan, m), stTarget(st)));

/* ---------- monthly backup: every sheet the system uses, copied into the evidence owner's Drive ----------
   POST /api/backup (header x-cron-key), called daily by .github/workflows/line-notify.yml: does nothing once this month's copy is complete,
   so a missed or failed day is made up the next day. ?force=1 makes an extra copy now. Older copies are never touched.
   CBE สำรองข้อมูล/2570-01/ : each sheet as .xlsx, the system sheet also as .json (exact cell text; a cell in .xlsx holds 32,767 characters), index.json last */
const BACKUP_DIR = 'CBE สำรองข้อมูล';
async function backup(req, env) {
  const key = req.headers.get('x-cron-key') || '';
  if (!env.CRON_KEY || key !== env.CRON_KEY) fail(401, 'unauthorized');
  if (!env.DRIVE_OAUTH) fail(501, 'DRIVE_OAUTH not configured'); // a service account has no Drive space of its own
  try { return await runBackup(env, new URL(req.url).searchParams.get('force') === '1'); }
  catch (e) {
    console.error('backup', e.stack || e);
    try {
      const to = (await issueLinks(env)).filter(r => r.on), msg = flex('สำรองข้อมูล CBE ไม่สำเร็จ', bubble({ tone: C.warn, tag: 'สำรองข้อมูล', eyebrow: thDay(todayIso()), title: 'สำรองข้อมูลไม่สำเร็จ', sub: 'ระบบจะลองใหม่พรุ่งนี้',
        body: [txt('ข้อมูลในระบบยังใช้งานได้ตามปกติ ถ้าได้รับข้อความนี้ติดกันหลายวัน ให้แจ้งผู้ดูแลระบบ', { wrap: true, color: C.ink })] }));
      for (const r of to) await linePush(env, r.user, [msg], 'backup|' + todayIso() + '|' + r.id);
    } catch (x) { console.error('backup line', x.message); }
    fail(502, 'backup failed' + (e.google ? ' (Google ' + e.google + ')' : '') + ', see the site log'); // no sheet ids in the job's log
  }
}
async function runBackup(env, force) {
  const d = bkk(), ym = `${d.getUTCFullYear() + 543}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  const name = force ? `${ym}-${String(d.getUTCDate()).padStart(2, '0')} ${d.toISOString().slice(11, 16).replace(':', '')}` : ym;
  const dir = await childFolder(env, env.BACKUP_FOLDER_ID || await childFolder(env, 'root', BACKUP_DIR, BACKUP_DIR), name, name);
  const have = {}, ls = (await (await g(env, `${DRIVE_LIST}?q=${encodeURIComponent(`'${dir}' in parents and trashed=false`)}&fields=files(name,size)&pageSize=200`, { drive: true })).json()).files || [];
  ls.forEach(f => { have[f.name] = +f.size; });
  if (have['index.json']) return { ok: true, done: true, folder: name };
  const files = [];
  const put = async (file, type, data) => {
    if (!data.byteLength) throw new Error(file + ' is empty');
    const b = 'cbe' + crypto.randomUUID();
    const r = await (await g(env, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size', { method: 'POST', drive: true, headers: { 'content-type': 'multipart/related; boundary=' + b },
      body: new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: file, parents: [dir], mimeType: type })}\r\n--${b}\r\nContent-Type: ${type}\r\n\r\n`, data, `\r\n--${b}--`]) })).json();
    if (+r.size !== data.byteLength) { // cut short: bin it so the next run stores it again
      await g(env, DRIVE + r.id, { method: 'PATCH', drive: true, json: { trashed: true } });
      throw new Error(`${file}: stored ${r.size} of ${data.byteLength} bytes`);
    }
    files.push({ name: file, size: data.byteLength });
  };
  const once = async (file, type, read) => { if (have[file]) files.push({ name: file, size: have[file] }); else await put(file, type, await read()); };
  const xlsx = id => async () => (await g(env, `${DRIVE}${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(XLSX_MIME)}`)).arrayBuffer();
  await once('CBE System.json', 'application/json', async () => {
    const tabs = (await (await g(env, `${SHEETS}${env.SYSTEM_SHEET_ID}?fields=sheets.properties(title)`)).json()).sheets.map(x => x.properties.title);
    const vals = await getRanges(env, env.SYSTEM_SHEET_ID, tabs.map(t => `'${t.replace(/'/g, "''")}'`)), o = {};
    tabs.forEach((t, i) => { o[t] = vals[i]; });
    if (!(o.state || []).length || !(o.users || []).length) throw new Error('system sheet reads empty');
    return enc.encode(JSON.stringify({ at: stamp(), tabs: o })).buffer;
  });
  await once('CBE System.xlsx', XLSX_MIME, xlsx(env.SYSTEM_SHEET_ID));
  for (const f of (await system(env)).forms) {
    if (PART_DIR[f.code]) await once(`${f.fy} ${f.code}.xlsx`, XLSX_MIME, xlsx(f.id));
    else await once(`${f.fy || ''} ${f.code}.js`.trim(), 'text/javascript', async () => (await g(env, `${DRIVE}${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`)).arrayBuffer());
  }
  const n = files.length, bytes = files.reduce((t, f) => t + f.size, 0);
  await put('index.json', 'application/json', enc.encode(JSON.stringify({ at: stamp(), files }, null, 1)).buffer);
  await appendRows(env, env.SYSTEM_SHEET_ID, 'log!A:D', [[stamp(), 'system', 'ระบบ', `สำรองข้อมูล ${name} แล้ว ${n} ไฟล์`]]);
  return { ok: true, folder: name, files: n, bytes };
}

/* Jobs */
async function notify(req, env, fy) {
  const key = req.headers.get('x-cron-key') || '';
  if (!env.CRON_KEY || key !== env.CRON_KEY) fail(401, 'unauthorized');
  if (!env.LINE_CHANNEL_TOKEN) fail(503, 'LINE not configured');
  const q = new URL(req.url).searchParams, dry = q.get('dry') === '1', day = +(q.get('day') || bkk().getUTCDate()), jobs = q.get('job') ? [q.get('job')] : ['daily'];
  const origin = new URL(req.url).origin, sys = await system(env), links = (await lineRows(env)).filter(r => r.user && sys.users[r.id]);
  const { st } = await loadState(env, fy), out = [];
  const send = async (r, msg, tag) => { out.push({ id: r.id, alt: msg.altText, contents: msg.contents }); if (!dry) await linePush(env, r.user, [msg], tag + '|' + todayIso() + '|' + r.id); };
  const want = j => jobs.includes(j) || (jobs.includes('daily') && ((j === 'monthly' && day === 1) || (j === 'summary' && day === afterDue) || j === 'closing'));
  const rm = (fyMonth(bkk()) + 11) % 12, afterDue = +dueDay(bkk().getUTCFullYear(), bkk().getUTCMonth(), st.cfg.hol).slice(8) + 1; // กปม.'s summary goes out the day after the deadline
  if (want('monthly')) for (const r of links) {
    for (const x of rolesOf(sys.users[r.id]).filter(x => x.role === 'reporter')) { // one card per indicator the person reports
      const u = Object.assign({}, sys.users[r.id], x);
      await send(r, await reporterMsg(env, fy, st, u, rm, origin, 'monthly'), 'monthly-' + u.ind);
    }
  }
  if (want('summary')) {
    const msg = await summaryMsg(env, fy, st, rm, origin, 'monthly');
    for (const r of links) if (rolesOf(sys.users[r.id]).some(x => x.role === 'audit')) await send(r, msg, 'summary');
  }
  if (want('closing')) for (const k of Object.keys(WIN_NAME)) {
    const c = st.cfg[k] || {}; if (c.open === false || c.to !== todayIso(3)) continue;
    await broadcastWindow(env, sys, links, k, c, 'closing', origin, send);
  }
  return { ok: true, dry, sent: out.length, messages: dry ? out : undefined };
}
// Report for fiscal month m is due in the following calendar month, see dueDay
function dueOf(fy, m, st) { const iso = dueDay(fy - 543 - (m < 3 ? 1 : 0), (m + 9) % 12 + 1, st.cfg.hol), [y, mo, d] = iso.split('-').map(Number); return { iso, th: `${d} ${THAI_MONTHS[mo - 1]} ${y + 543}` }; }
const daysTo = iso => Math.round((Date.parse(iso) - Date.parse(todayIso())) / 864e5);
const WFT = { draft: ['ยังไม่ส่ง', C.mute], submitted: ['รอ กปม. ตรวจ', C.blue], approved: ['อนุมัติแล้ว', C.ok], returned: ['ส่งกลับให้แก้ไข', C.bad] };
const allPlanned = L => L.steps.concat(L.gsteps).filter(hasPlan);
const levelDone = L => { const a = allPlanned(L); return a.length > 0 && a.every(st => cum(st.result, 11) >= stTarget(st)); };
// One reporter's month: levels planned this month + late ones, year progress and a 12-month plan chart.
// mode 'monthly' (day-1 push) or 'status' (rich menu)
async function reporterMsg(env, fy, st, u, rm, origin, mode) {
  const lv = await levelsOf(env, fy, st, u.ind, u.part), due = dueOf(fy, rm, st), status = mode === 'status';
  const now = lv.filter(L => dueIn(L.steps, rm) || dueIn(L.gsteps, rm)).map(L => [L.label, (dueIn(L.gsteps, rm) && !dueIn(L.steps, rm) ? '[GAP] ' : '') + L.name]);
  const late = lv.filter(L => behind(L.steps, rm - 1) || behind(L.gsteps, rm - 1)).map(L => [L.label, L.name + (behind(L.gsteps, rm - 1) ? ' · แผน GAP' : '')]);
  const planned = lv.filter(L => allPlanned(L).length), done = planned.filter(levelDone).length;
  const perMonth = MONTHS.map((_, m) => lv.filter(L => dueIn(L.steps, m) || dueIn(L.gsteps, m)).length);
  const wf = wfOf(st, u.ind, u.part, rk(fy, rm)), left = daysTo(due.iso), overdue = left < 0 && wf !== 'approved' && wf !== 'submitted';
  const progress = [box('horizontal', [txt('ความคืบหน้าทั้งปี', { weight: 'bold', color: C.ink, flex: 1 }), txt(`${done} / ${planned.length} ระดับ`, { weight: 'bold', color: C.blue, flex: 0, size: 'sm' })]),
    box('vertical', [bar(planned.length ? done / planned.length * 100 : 0)], { margin: 'md' })].concat(columns(perMonth, rm), [txt('จำนวนระดับที่มีแผนแต่ละเดือน', { size: 'xxs', color: C.mute, margin: 'sm' })]);
  const lists = listBlock('มีแผนเดือน ' + MONTHS[rm], C.ink, now, 8, true).concat(listBlock('ล่าช้า / เลยกำหนด', C.bad, late, 8, !now.length));
  return flex(`${status ? 'สถานะ' : ''}รายงานผลเดือน ${MONTHS[rm]} ครบกำหนด ${due.th}`, bubble({ tag: status ? 'สถานะของฉัน' : 'แจ้งเตือนรายเดือน',
    eyebrow: label(u) + ' · ' + thDay(todayIso()), title: `รายงานผลเดือน ${MONTHS[rm]}`,
    sub: `ครบกำหนด ${due.th} · ` + (status ? WFT[wf][0] + (overdue ? ` · เลยกำหนด ${-left} วัน` : left >= 0 && wf !== 'approved' && wf !== 'submitted' ? ` · เหลือ ${left} วัน` : '') : wf === 'returned' ? 'กปม. ส่งกลับให้แก้ไข' : 'ส่งผลภายในวันที่ 5'),
    panels: [progress], stats: [stat(now.length, 'ต้องรายงานเดือนนี้', C.blue), stat(late.length, 'ล่าช้า', late.length ? C.bad : C.ok)],
    body: lists.length ? lists : [txt('ไม่มีแผนที่ต้องรายงานในเดือนนี้', { color: C.ok, align: 'center' })],
    url: origin + '/?tab=' + (status ? 'dash' : 'report'), button: status ? 'เปิดงานของฉัน' : 'เปิดหน้ารายงานผล' }));
}
// All indicators for กปม./ผู้บริหาร: share of levels on plan (not behind) as horizontal bars, coloured by report status
async function summaryMsg(env, fy, st, rm, origin, mode) {
  const rowsI = [];
  for (const ind of Object.keys(IND_PARTS)) {
    const lv = await levelsOf(env, fy, st, ind), due = lv.filter(L => allPlanned(L).some(x => cum(x.plan, rm) > 0)), late = due.filter(L => behind(L.steps, rm) || behind(L.gsteps, rm)).length;
    rowsI.push({ ind, wf: wfInd(st, ind, rk(fy, rm)), late, p: due.length ? (due.length - late) / due.length * 100 : null });
  }
  const n = rowsI.length, sent = rowsI.filter(x => x.wf === 'submitted' || x.wf === 'approved').length, lateTotal = rowsI.reduce((a, x) => a + x.late, 0), status = mode === 'status';
  const CHIP = { draft: ['ยังไม่ส่ง', C.mute], submitted: ['รอตรวจ', C.blue], approved: ['อนุมัติ', C.ok], returned: ['ส่งกลับ', C.bad] };
  const table = [box('horizontal', [txt('ระดับที่เป็นไปตามแผน', { weight: 'bold', color: C.ink, flex: 1 }), txt('%', { size: 'xs', color: C.mute, flex: 0 })])].concat(rowsI.map(x =>
    box('horizontal', [box('vertical', [txt(x.ind, { weight: 'bold', color: C.ink, size: 'xs' })], { width: '44px', flex: 0 }),
      box('vertical', [bar(x.p || 0, CHIP[x.wf][1] === C.mute ? '#8D99B3' : CHIP[x.wf][1], '8px')], { flex: 1, justifyContent: 'center' }),
      box('vertical', [txt(x.p == null ? '–' : String(pct(x.p)), { size: 'xxs', color: C.mute, align: 'end' })], { width: '26px', flex: 0 }), chip(CHIP[x.wf][0], CHIP[x.wf][1])],
      { spacing: 'sm', margin: 'md', alignItems: 'center' })));
  return flex(`สรุปผลรายเดือน ${MONTHS[rm]}: ส่งแล้ว ${sent}/${n} · เลยกำหนด ${lateTotal} ระดับ`, bubble({ tone: C.navy, tag: status ? 'ภาพรวม' : 'สรุปสำหรับ กปม.',
    eyebrow: (status ? 'กำหนดส่ง ' : 'หลังครบกำหนด ') + dueOf(fy, rm, st).th, title: `ภาพรวมรายงานเดือน ${MONTHS[rm]}`,
    stats: [stat(sent + '/' + n, 'ตัวชี้วัดที่ส่งแล้ว', C.blue), stat(lateTotal, 'ระดับเลยกำหนด', lateTotal ? C.bad : C.ok)], body: table, url: origin + '/?tab=score', button: 'เปิดภาพรวม CBE' }));
}
// Rich menu "กำหนดส่ง": countdown, where today sits in the reporting cycle, and the plan-entry windows
async function deadlineMsg(env, fy, origin) {
  const { st } = await loadState(env, fy), m = openFrom(st, true), due = dueOf(fy, m, st), left = daysTo(due.iso), t = todayIso(), day = +t.slice(8);
  const end = +due.iso.slice(8), seg = t.slice(0, 7) === due.iso.slice(0, 7) ? 3 : day <= 10 ? 0 : day <= 20 ? 1 : 2, nextM = THAI_MONTHS[(+due.iso.slice(5, 7)) - 1];
  const tl = box('horizontal', ['1–10', '11–20', '21–สิ้นเดือน', `1–${end} ` + nextM].map((lb, i) => box('vertical', [box('vertical', [], { height: '8px', cornerRadius: '3px', backgroundColor: i === 3 ? (seg === 3 ? '#F06A1D' : '#FFB27A') : i === seg ? C.blue : i < seg ? '#1F5BFF66' : '#D6E4FA' }),
    txt(lb, { size: 'xxs', align: 'center', color: i === 3 ? '#E2600F' : i === seg ? C.blue : C.mute, weight: i === 3 || i === seg ? 'bold' : 'regular', margin: 'xs' })], { flex: 1 })), { spacing: '3px', margin: 'lg' });
  const winRow = k => {
    const c = st.cfg[k] || {}, open = c.open !== false && (!c.from || t >= c.from) && (!c.to || t <= c.to), soon = c.open !== false && c.from && t < c.from;
    const when = c.open === false ? 'ปิดรับการแก้ไข' : soon ? 'เปิด ' + thDay(c.from) + (c.to ? ' – ' + thDay(c.to) : '') : c.to && t > c.to ? 'ปิดแล้วเมื่อ ' + thDay(c.to) : c.to ? 'ถึง ' + thDay(c.to) : 'ไม่กำหนดวันปิด';
    return box('horizontal', [box('vertical', [txt(WIN_NAME[k], { color: C.ink, weight: 'bold' }), txt(when, { size: 'xxs', color: C.mute, wrap: true })], { flex: 1 }),
      chip(open ? 'เปิดอยู่' : soon ? 'ยังไม่เปิด' : 'ปิดแล้ว', open ? C.ok : C.mute)], { margin: 'md', alignItems: 'center', spacing: 'md' });
  };
  return flex(`กำหนดส่งรายงานเดือน ${MONTHS[m]}: ${due.th}`, bubble({ tag: 'กำหนดส่ง', eyebrow: thDay(t), title: `ส่งรายงานเดือน ${MONTHS[m]}`, sub: 'ภายใน ' + due.th,
    panels: [[box('horizontal', [txt(String(Math.max(0, left)), { size: '3xl', weight: 'bold', color: left <= 2 ? '#E2600F' : C.blue, flex: 0 }), txt(left > 0 ? 'วันก่อนครบกำหนด' : 'ครบกำหนดวันนี้', { size: 'sm', color: C.ink, weight: 'bold', flex: 0, gravity: 'bottom', margin: 'md' })], { justifyContent: 'center' }),
      tl, txt('รายงานผลภายในวันที่ 5 ของเดือนถัดไป ติดวันหยุดเลื่อนเป็นวันทำงานแรก', { size: 'xxs', color: C.mute, align: 'center', margin: 'md' })]],
    body: [txt('ช่วงกรอกแผน', { weight: 'bold', color: C.ink })].concat(Object.keys(WIN_NAME).map(winRow)), url: origin + '/?tab=report', button: 'เปิดหน้ารายงานผล' }));
}
// กปม. sent plan feedback for one form: the form's linked reporters get one card listing the new items
async function pfNotice(env, origin, key, pfb, from, to) {
  if (!env.LINE_CHANNEL_TOKEN) return;
  const [ind, part] = key.split('|'), items = Object.keys(pfb).filter(k => k.startsWith(key + '|') && pfb[k].at > from && pfb[k].at <= to).sort()
    .map(k => { const [, , code, lv] = k.split('|'), x = pfb[k]; return [code + ' ระดับ ' + lv, [x.p ? 'แผน: ' + x.p : '', x.g ? 'GAP: ' + x.g : ''].filter(Boolean).join('\n').slice(0, 300)]; });
  if (!items.length) return;
  const sys = await system(env), links = (await lineRows(env)).filter(r => r.user && sys.users[r.id] && sys.users[r.id].roles.some(x => x.role === 'reporter' && x.ind === ind && (!x.part || x.part === part)));
  const msg = flex(`กปม. ส่งข้อเสนอแนะต่อแผน ${part} ${items.length} ระดับ`, bubble({ tone: C.blue, tag: 'ข้อเสนอแนะต่อแผน', eyebrow: 'กองประเมินผล · ' + thDay(todayIso()), title: `ข้อเสนอแนะต่อแผน ${part}`, sub: `${items.length} ระดับ · ดูรายละเอียดและปรับแผนในระบบ`,
    body: listBlock('รายการ', C.ink, items, 8, true), url: origin + '/?tab=plan', button: 'เปิดหน้าแผน' }));
  for (const r of links) await linePush(env, r.user, [msg], 'pf|' + key + '|' + to + '|' + r.id);
}
// Plan-entry window message to every linked reporter: kind = open | close | closing
async function broadcastWindow(env, sys, links, k, c, kind, origin, send) {
  const range = c.from || c.to ? (c.from ? thDay(c.from) : '') + (c.to ? ' – ' + thDay(c.to) : '') : 'ไม่กำหนดวันปิด';
  const T = { open: [C.ok, 'เปิดให้กรอก' + WIN_NAME[k], 'ช่วงเวลา: ' + range], close: [C.mute, 'ปิดรับการกรอก' + WIN_NAME[k], 'ดูแผนได้อย่างเดียว · ลงผลรายเดือนได้ตามปกติ'], closing: [C.warn, 'อีก 3 วันปิดรับ' + WIN_NAME[k], 'ปิดรับวันที่ ' + (c.to ? thDay(c.to) : '')] }[kind];
  const msg = flex(T[1], bubble({ tone: T[0], tag: 'ช่วงกรอกแผน', eyebrow: 'กองประเมินผล', title: T[1], sub: T[2], body: [txt(kind === 'close' ? 'หากต้องแก้ไขแผนหลังปิดรับ ติดต่อ กองประเมินผล 343' : 'กรอกหรือแก้ไขแผนได้ที่หน้า ' + WIN_NAME[k] + ' ในระบบ', { wrap: true, color: C.ink })], url: origin }));
  for (const r of links) if (rolesOf(sys.users[r.id]).some(x => x.role === 'reporter')) await send(r, msg, 'win-' + k + '-' + kind + '-' + (c.from || '') + (c.to || ''));
}
// Called after กปม. saves a Config change: tell reporters when a window opens/closes or its dates change
async function onCfgChange(env, origin, before, ops) {
  if (!env.LINE_CHANNEL_TOKEN) return;
  const changed = ops.filter(op => op.s === 'cfg' && WIN_NAME[op.k] && op.v);
  if (!changed.length) return;
  const sys = await system(env), links = (await lineRows(env)).filter(r => r.user && sys.users[r.id]);
  const send = (r, msg, tag) => linePush(env, r.user, [msg], tag + '|' + r.id);
  for (const op of changed) {
    const a = before[op.k] || {}, b = op.v, wasOpen = a.open !== false, isOpen = b.open !== false;
    if (wasOpen !== isOpen || a.from !== b.from || a.to !== b.to) await broadcastWindow(env, sys, links, op.k, b, isOpen ? 'open' : 'close', origin, send);
  }
}
