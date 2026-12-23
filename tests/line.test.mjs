// LINE notifications in mockup/_worker.js, run against in-memory Google Sheets and a fake LINE API.
// node tests/line.test.mjs
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'cbe-line-'));
writeFileSync(join(dir, 'worker.mjs'), readFileSync(new URL('../mockup/_worker.js', import.meta.url)));
const worker = (await import(join(dir, 'worker.mjs'))).default;

// ---- fake Google Sheets: books[id][tab] = rows (row 1 = header) ----
const col = s => s.split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
function parseRange(r) {
  const m = /^'?((?:[^'!]|'')+?)'?(?:!([A-Z]+)(\d+)(?::([A-Z]+)(\d*))?)?$/.exec(r);
  return { tab: m[1].replace(/''/g, "'"), c1: m[2] ? col(m[2]) : 1, r1: m[3] ? +m[3] : 1, c2: m[4] ? col(m[4]) : 99, r2: m[5] ? +m[5] : null };
}
const books = {}, lineCalls = [], exports = [], uploads = []; let driveDown = false;
const pad = (row, n) => { while (row.length < n) row.push(''); return row; };
async function fakeFetch(input, init = {}) {
  const url = new URL(input), method = init.method || 'GET', ok = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url.host === 'oauth2.googleapis.com') return ok({ access_token: 'tok' });
  if (url.host === 'www.googleapis.com' && /\/drive\/v3\/files\/[^/]+\/export$/.test(url.pathname)) { exports.push(url.pathname.split('/')[4]); return new Response(new Uint8Array([80, 75, 3, 4]), { status: 200 }); }
  if (url.host === 'www.googleapis.com' && url.pathname === '/upload/drive/v3/files') { if (driveDown) return new Response('no', { status: 403 }); uploads.push(await init.body.text()); return ok({ id: 'img' + uploads.length }); }
  if (url.host === 'www.googleapis.com' && url.pathname === '/drive/v3/files' && method === 'GET') return ok({ files: [{ id: 'dirIssue', name: 'แจ้งปัญหาระบบ' }] });
  if (url.host === 'www.googleapis.com' && /\/drive\/v3\/files\/img\d+$/.test(url.pathname)) return new Response(new Uint8Array([0xFF, 0xD8, 1]));
  if (url.host === 'api.line.me') { lineCalls.push({ path: url.pathname, body: JSON.parse(init.body), retry: init.headers['x-line-retry-key'] }); return ok({}); }
  if (url.host === 'sheets.googleapis.com' && /^\/v4\/spreadsheets\/[^/]+:batchUpdate$/.test(url.pathname)) { // addSheet
    const id = url.pathname.split('/')[3].split(':')[0], replies = [];
    for (const q of JSON.parse(init.body).requests) { if (q.addSheet) { books[id][q.addSheet.properties.title] = [[]]; replies.push({ addSheet: { properties: { sheetId: 7, title: q.addSheet.properties.title } } }); } else replies.push({}); }
    return ok({ replies });
  }
  if (url.host === 'sheets.googleapis.com' && /^\/v4\/spreadsheets\/[^/:]+$/.test(url.pathname)) { // metadata
    const id = url.pathname.split('/')[3]; return ok({ sheets: Object.keys(books[id]).map((t, i) => ({ properties: { sheetId: i, title: t } })) });
  }
  if (url.host === 'sheets.googleapis.com' && url.pathname.endsWith(':clear')) {
    const [, id, rng] = /^\/v4\/spreadsheets\/([^/]+)\/values\/(.*):clear$/.exec(url.pathname), q = parseRange(decodeURIComponent(rng)); books[id][q.tab] = []; return ok({});
  }
  if (url.host === 'sheets.googleapis.com') {
    const [, id, rest] = /^\/v4\/spreadsheets\/([^/]+)\/values(.*)$/.exec(url.pathname), b = books[id];
    if (rest.startsWith(':batchGet')) return ok({ valueRanges: url.searchParams.getAll('ranges').map(r => {
      const q = parseRange(r), rows = b[q.tab]; if (!rows) throw new Error('no tab ' + q.tab);
      return { values: rows.slice(q.r1 - 1, q.r2 || undefined).map(x => x.slice(q.c1 - 1, q.c2)) };
    }) });
    const body = JSON.parse(init.body);
    if (rest.startsWith(':batchUpdate')) { for (const d of body.data) { const q = parseRange(d.range), rows = b[q.tab]; d.values.forEach((v, i) => { const row = rows[q.r1 - 1 + i] = pad(rows[q.r1 - 1 + i] || [], q.c1 - 1); v.forEach((x, j) => { row[q.c1 - 1 + j] = x; }); }); } return ok({}); }
    if (rest.includes(':append')) { const q = { tab: decodeURIComponent(rest.split(':append')[0].slice(1)).split('!')[0] }; body.values.forEach(v => b[q.tab].push(v.map(String))); return ok({}); }
  }
  throw new Error('unexpected fetch ' + method + ' ' + url);
}
globalThis.fetch = fakeFetch;

// ---- data: one RM form with two sub-issues; plan in November (fiscal month 1) ----
const MONTH_COL = 6; // G
const lvRow = (lv, plan, target) => { const r = pad(['', 'ระดับ ' + lv, 'ค่าเกณฑ์ ' + lv, target], MONTH_COL); plan.forEach(v => r.push(v)); return r; };
const resRow = res => { const r = pad([], MONTH_COL); res.forEach(v => r.push(v)); return r; };
const z = n => Array(12).fill(0).map((_, i) => (i === n ? 1 : 0));
const formRows = [[], [], [], [], [],
  ['1.1', 'การกำหนดนโยบาย (น้ำหนัก 10)'], lvRow(1, z(1), 1), resRow(Array(12).fill(0)), lvRow(2, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1), resRow(Array(12).fill(0)),
  ['1.2', 'การติดตามผล (น้ำหนัก 10)'], lvRow(1, z(5), 1), resRow(Array(12).fill(0))];
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
const pem = '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64') + '\n-----END PRIVATE KEY-----';
const env = { GOOGLE_SA: JSON.stringify({ client_email: 'sa@test', private_key: pem }), SESSION_SECRET: 'x'.repeat(40), SYSTEM_SHEET_ID: 'sys', CUR_FY: '2570',
  LINE_CHANNEL_SECRET: 'line-secret', LINE_CHANNEL_TOKEN: 'line-token', LINE_ADD_URL: 'https://line.me/R/ti/p/@cbe', CRON_KEY: 'cron-key', ASSETS: { fetch: () => new Response('asset') } };
function reset(cfg) {
  books.sys = { users: [['id', 'role', 'ind', 'part', 'name'], ['3002', 'reporter', 'RM', '', 'สมชาย RM'], ['1000', 'audit', '', '', 'กปม. ทดสอบ']],
    forms: [['fy', 'code', 'id'], ['2570', 'RM', 'formRM']], state: [['fy', 'store', 'key', 'value', 'by', 'at']].concat(cfg ? [['2570', 'cfg', 'plan', JSON.stringify(cfg), '1000', 'x']] : []),
    log: [['at', 'id', 'who', 'what']], line: [['id', 'line_user', 'linked_at', 'code', 'code_exp']], ...(books.sys && books.sys.auth ? { auth: books.sys.auth } : {}) };
  books.formRM = { "1.สรุปรายงานผู้บริหาร": Array.from({ length: 12 }, () => []).concat([['1.1', 'การกำหนดนโยบาย', 10, 2], ['1.2', 'การติดตามผล', 10, 2]]), '2.ผลตามเกณฑ์และ GAP': formRows.map(r => r.slice()) };
  lineCalls.length = 0;
}
const pending = [];
const call = async (path, init = {}) => { const r = await worker.fetch(new Request('https://cbe.example' + path, init), env, { waitUntil: p => pending.push(p) }); await Promise.all(pending.splice(0)); return r; };
const PW = {};
async function signIn(id, password = PW[id] || 'cbe@' + id) {
  const r = await call('/api/login', { method: 'POST', headers: { origin: 'https://cbe.example' }, body: JSON.stringify({ id, password }) });
  assert.equal(r.status, 200, 'login ' + id); assert.match(r.headers.get('set-cookie'), /cbe_live=1/); return r.headers.get('set-cookie').split(';')[0];
}
const post = (path, cookie, body) => call(path, { method: 'POST', headers: { origin: 'https://cbe.example', cookie, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
function hook(events) {
  const body = JSON.stringify({ events }), sig = createHmac('sha256', env.LINE_CHANNEL_SECRET).update(body).digest('base64');
  return call('/api/line/webhook', { method: 'POST', headers: { 'x-line-signature': sig }, body });
}
const msgEv = (user, text) => ({ type: 'message', replyToken: 'rt-' + text, source: { userId: user }, message: { type: 'text', text } });
const days = (d, j) => call(`/api/notify?day=${d}${j ? '&job=' + j : ''}`, { method: 'POST', headers: { 'x-cron-key': 'cron-key' } });

let n = 0; const ok = (name, fn) => fn().then(() => { n++; console.log('  ✓ ' + name); });

reset();
let rep = await signIn('3002'), aud = await signIn('1000');
const bootOf = async c => (await (await call('/data-2570.js', { headers: { cookie: c } })).text());
const cookieOf = r => r.headers.get('set-cookie').split(';')[0];
await ok('password: default sign-in must set a new password before anything else', async () => {
  assert.match(await bootOf(rep), /"pw":\{"must":true\}/);
  assert.equal((await post('/api/line/status', rep)).status, 403);
  assert.ok(books.sys.auth, 'auth tab created on first use');
});
await ok('password: weak or wrong input is refused', async () => {
  for (const [cur, next, re] of [['nope', 'Abcdefg12', /ปัจจุบัน/], ['cbe@3002', 'Ab1', /8 ตัว/], ['cbe@3002', 'abcdefghij', /ตัวเลข/], ['cbe@3002', 'xx3002yy11', /รหัสพนักงาน/]]) {
    const r = await post('/api/password', rep, { current: cur, next }); assert.equal(r.status, 400); assert.match((await r.json()).error, re);
  }
});
await ok('password: change → hashed in the auth tab, new cookie, old sessions and old password end', async () => {
  const old = rep, r = await post('/api/password', rep, { current: 'cbe@3002', next: 'Rubber2570x' }); assert.equal(r.status, 200);
  const row = books.sys.auth.find(x => x[0] === '3002'); assert.ok(row[1] && row[1] !== 'Rubber2570x' && row[2]);
  rep = cookieOf(r); PW['3002'] = 'Rubber2570x';
  assert.doesNotMatch(await bootOf(rep), /"must":true/); assert.equal((await post('/api/line/status', rep)).status, 200);
  assert.equal((await post('/api/line/status', old)).status, 401);
  const bad = await call('/api/login', { method: 'POST', headers: { origin: 'https://cbe.example' }, body: JSON.stringify({ id: '3002', password: 'cbe@3002' }) }); assert.equal(bad.status, 401);
  rep = await signIn('3002'); assert.ok(books.sys.log.some(x => x[3] === 'เปลี่ยนรหัสผ่าน'));
  const a = await post('/api/password', aud, { current: 'cbe@1000', next: 'Audit2570x' }); aud = cookieOf(a); PW['1000'] = 'Audit2570x';
});
await ok('password: only กปม. can reset; reset ends sessions and brings back the default', async () => {
  assert.equal((await post('/api/password/reset', rep, { id: '1000' })).status, 403);
  assert.equal((await post('/api/password/reset', aud, { id: '9999' })).status, 404);
  assert.equal((await post('/api/password/reset', aud, { id: '3002' })).status, 200);
  assert.equal((await post('/api/line/status', rep)).status, 401);
  rep = await signIn('3002', 'cbe@3002'); assert.match(await bootOf(rep), /"must":true/);
  rep = cookieOf(await post('/api/password', rep, { current: 'cbe@3002', next: 'Rubber2570x' }));
  assert.ok(books.sys.log.some(x => /รีเซ็ตรหัสผ่านของ 3002/.test(x[3])));
});
await ok('status before linking: enabled, not linked', async () => {
  const s = await (await post('/api/line/status', rep)).json(); assert.equal(s.enabled, true); assert.equal(s.linked, false); assert.equal(s.addUrl, env.LINE_ADD_URL);
});
let code;
await ok('code: 6 digits, expires in 10 minutes, stored in the line tab', async () => {
  const r = await (await post('/api/line/code', rep)).json(); code = r.code;
  assert.match(code, /^\d{6}$/); assert.ok(r.expiresAt - Date.now() > 9 * 60e3);
  assert.equal(books.sys.line[1][0], '3002'); assert.equal(books.sys.line[1][3], code);
});
await ok('webhook rejects a bad signature', async () => {
  const r = await call('/api/line/webhook', { method: 'POST', headers: { 'x-line-signature': 'nope' }, body: '{"events":[]}' }); assert.equal(r.status, 401);
});
await ok('wrong code → reply, no link', async () => {
  await hook([msgEv('U-rep', '000000')]); assert.equal(books.sys.line[1][1], ''); assert.equal(lineCalls.at(-1).path, '/v2/bot/message/reply');
});
await ok('right code links the LINE user and clears the code', async () => {
  await hook([msgEv('U-rep', code)]);
  assert.equal(books.sys.line[1][1], 'U-rep'); assert.equal(books.sys.line[1][3], '');
  assert.equal(lineCalls.at(-1).body.messages[0].type, 'flex');
  assert.ok(books.sys.log.some(r => r[3] === 'เชื่อมต่อ LINE'));
  const s = await (await post('/api/line/status', rep)).json(); assert.equal(s.linked, true);
});
await ok('a used code no longer works', async () => {
  const before = books.sys.line[1][1]; await hook([msgEv('U-other', code)]); assert.equal(books.sys.line[1][1], before);
});
await ok('expired code is refused', async () => {
  const c = (await (await post('/api/line/code', aud)).json()).code; books.sys.line.find(r => r[0] === '1000')[4] = String(Date.now() - 1);
  await hook([msgEv('U-aud', c)]); assert.equal(books.sys.line.find(r => r[0] === '1000')[1], '');
  assert.match(lineCalls.at(-1).body.messages[0].text, /หมดอายุ/);
  const c2 = (await (await post('/api/line/code', aud)).json()).code; await hook([msgEv('U-aud', c2)]);
  assert.equal(books.sys.line.find(r => r[0] === '1000')[1], 'U-aud');
});
await ok('rich menu: สถานะ → reporter status card with deep link', async () => {
  lineCalls.length = 0; await hook([msgEv('U-rep', 'สถานะ')]);
  const m = lineCalls.at(-1).body.messages[0], flat = JSON.stringify(m.contents);
  assert.equal(m.type, 'flex'); assert.match(m.altText, /สถานะรายงานผลเดือน/); assert.ok(flat.includes('ความคืบหน้าทั้งปี')); assert.ok(flat.includes('/assets/line-logo.png')); assert.ok(flat.includes('/?tab=dash'));
});
await ok('rich menu: สถานะ for กปม. → all-indicator summary', async () => {
  lineCalls.length = 0; await hook([msgEv('U-aud', 'สถานะ')]);
  assert.match(lineCalls.at(-1).body.messages[0].altText, /ส่งแล้ว \d\/8/);
});
await ok('rich menu: สถานะ from an unlinked LINE user → how to link', async () => {
  lineCalls.length = 0; await hook([msgEv('U-nobody', 'สถานะ')]);
  assert.equal(lineCalls.at(-1).body.messages[0].altText, 'ยังไม่ได้เชื่อมต่อบัญชี');
});
await ok('rich menu: กำหนดส่ง and ช่วยเหลือ', async () => {
  lineCalls.length = 0; await hook([msgEv('U-nobody', 'กำหนดส่ง'), msgEv('U-nobody', 'ช่วยเหลือ')]);
  assert.match(lineCalls[0].body.messages[0].altText, /^กำหนดส่งรายงานเดือน .+: 5 /); assert.ok(JSON.stringify(lineCalls[0].body.messages[0].contents).includes('ช่วงกรอกแผน'));
  assert.equal(lineCalls[1].body.messages[0].altText, 'ช่วยเหลือ'); assert.ok(JSON.stringify(lineCalls[1].body.messages[0].contents).includes('343'));
});
await ok('webhook error → apology reply instead of silence', async () => {
  const saved = books.sys.line; books.sys.line = null; lineCalls.length = 0;
  try { const r = await hook([msgEv('U-rep', 'สถานะ')]); assert.equal(r.status, 200); assert.match(lineCalls.at(-1).body.messages[0].text, /ระบบขัดข้อง/); }
  finally { books.sys.line = saved; }
});
await ok('plan feedback: กปม. drafts stay hidden; sending shows them to the reporter and pushes one LINE card', async () => {
  const at = Date.now();
  assert.equal((await post('/api/save', rep, { fy: 2570, ops: [{ s: 'pfb', k: 'RM|RM|1.1|1', v: { p: 'x', g: '', at } }], log: [] })).status, 403, 'reporters cannot write feedback');
  assert.equal((await post('/api/save', aud, { fy: 2570, ops: [{ s: 'pfb', k: 'RM|RM|1.1|1', v: { p: 'ควรเริ่มกิจกรรมตั้งแต่ไตรมาส 1', g: '', at } }, { s: 'pfb', k: 'RM|RM|1.2|1', v: { p: '', g: 'ระบุแนวทางให้ตรง GAP', at } }], log: [] })).status, 200);
  assert.doesNotMatch(await bootOf(rep), /ควรเริ่มกิจกรรม/, 'draft hidden from the reporter');
  lineCalls.length = 0;
  assert.equal((await post('/api/save', aud, { fy: 2570, ops: [{ s: 'pfsent', k: 'RM|RM', v: { at: at + 1, t: 'x', n: 2 } }], log: [] })).status, 200);
  assert.match(await bootOf(rep), /ควรเริ่มกิจกรรมตั้งแต่ไตรมาส 1/);
  const push = lineCalls.filter(c => c.path === '/v2/bot/message/push'); assert.equal(push.length, 1); assert.equal(push[0].body.to, 'U-rep');
  assert.match(push[0].body.messages[0].altText, /ข้อเสนอแนะต่อแผน RM 2 ระดับ/); assert.match(JSON.stringify(push[0].body.messages[0].contents), /GAP: ระบุแนวทางให้ตรง GAP/);
});
await ok('password change is announced on LINE when linked', async () => {
  lineCalls.length = 0; const r = await post('/api/password', rep, { current: 'Rubber2570x', next: 'Rubber2570y' }); rep = cookieOf(r); PW['3002'] = 'Rubber2570y';
  const push = lineCalls.find(c => c.path === '/v2/bot/message/push'); assert.equal(push.body.to, 'U-rep'); assert.match(push.body.messages[0].altText, /รหัสผ่านถูกเปลี่ยน/);
});
await ok('target score per sub-issue goes to column D of the summary sheet (on save and on export)', async () => {
  const r = await post('/api/save', rep, { fy: 2570, ops: [{ s: 'patch', k: 'RM|RM|1.1|self', v: 3.25 }], log: [] }); assert.equal(r.status, 200);
  const sum = books.formRM['1.สรุปรายงานผู้บริหาร']; assert.equal(sum[12][3], 3.25); assert.equal(sum[13][3], 2, 'untouched row keeps its value');
  sum[12][3] = 9; await call('/api/export?part=RM', { headers: { cookie: rep } }); assert.equal(sum[12][3], 3.25, 'export rewrites it');
});
await ok('export adds tab 3.รายงานผลรวมขั้นตอน: SE-AM layout, every step as plan/result rows under its level', async () => {
  const cs = [{ n: 'ประชุมคณะทำงาน', u: 'ครั้ง', mo: 'count', t: 4, p: [1, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0], r: [] }], gs = [{ n: 'ปรับปรุงคู่มือ', mo: 'pct', p: [0, 0, 50, 100], r: [] }];
  assert.equal((await post('/api/save', rep, { fy: 2570, ops: [{ s: 'patch', k: 'RM|RM|1.1|2', v: { cs, gs, narrative: 'ผลระดับ 2' } }], log: [] })).status, 200);
  await call('/api/export?part=RM', { headers: { cookie: rep } }); await call('/api/export?part=RM', { headers: { cookie: rep } });
  const t = books.formRM['3.รายงานผลรวมขั้นตอน'], flat = t.map(r => (r || []).join('|')); assert.ok(t, 'tab created');
  assert.equal(t[6][8], 'ขั้นตอนการดำเนินงาน'); assert.equal(t[7][14], 'ต.ค.'); assert.equal(t[6][32], 'รายละเอียดผลการดำเนินงานตามแผนการดำเนินงาน');
  const s1 = flat.findIndex(r => r.startsWith('1.1|การกำหนดนโยบาย')); assert.ok(s1 > 7); assert.equal(t[s1][10], 3.25, 'target score of 1.1'); assert.match(String(t[s1][30]), /^='2\.ผลตามเกณฑ์และ GAP'!V\d+$/);
  const i = flat.findIndex(r => r.includes('ประชุมคณะทำงาน')); assert.equal(t[i][13], 'แผน'); assert.equal(t[i + 1][13], 'ผล'); assert.equal(t[i][10], 4); assert.equal(t[i][28], 4);
  const lv2 = flat.findIndex((r, k) => k > s1 && r.split('|')[1] === 'ระดับ 2'); assert.ok(lv2 > 0 && lv2 <= i); assert.equal(t[lv2][32], 'ผลระดับ 2');
  const j = flat.findIndex(r => r.includes('[GAP] ปรับปรุงคู่มือ')); assert.ok(j > i); assert.equal(t[j][12], '%');
  assert.equal(flat.filter(r => r.includes('ประชุมคณะทำงาน')).length, 1, 'rebuilt, not duplicated');
  assert.equal(t[6][38], 'ข้อเสนอแนะต่อแผนการดำเนินงาน (กปม.)'); assert.equal(t[6][39], 'ข้อเสนอแนะต่อแผนปรับปรุง GAP (กปม.)');
  const at = Date.now(); await post('/api/save', aud, { fy: 2570, ops: [{ s: 'pfb', k: 'RM|RM|1.1|2', v: { p: 'เพิ่มขั้นตอนสำรวจ', g: 'เริ่มให้เร็วขึ้น', at } }], log: [] });
  await call('/api/export?part=RM', { headers: { cookie: rep } });
  let t2 = books.formRM['3.รายงานผลรวมขั้นตอน']; assert.ok(!t2.some(r => (r || []).includes('เพิ่มขั้นตอนสำรวจ')), 'draft feedback not exported');
  await post('/api/save', aud, { fy: 2570, ops: [{ s: 'pfsent', k: 'RM|RM', v: { at: at + 1 } }], log: [] });
  await call('/api/export?part=RM', { headers: { cookie: rep } });
  t2 = books.formRM['3.รายงานผลรวมขั้นตอน']; const lv = t2.findIndex(r => r && r[38] === 'เพิ่มขั้นตอนสำรวจ'); assert.ok(lv > 0 && t2[lv][39] === 'เริ่มให้เร็วขึ้น' && t2[lv][1] === 'ระดับ 2', 'sent feedback in AM/AN on the level row');
});
await ok('excel export: the form sheet itself, after writing saved levels back; own indicator only', async () => {
  const r = await call('/api/export?part=RM', { headers: { cookie: rep } }); assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /spreadsheetml/); assert.match(decodeURIComponent(r.headers.get('content-disposition')), /CBE 2570 RM รายงานผล .+\.xlsx/);
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())].slice(0, 2), [80, 75]); assert.equal(exports.at(-1), 'formRM');
  assert.equal((await call('/api/export?part=SM', { headers: { cookie: rep } })).status, 403);
  assert.equal((await call('/api/export?part=XX', { headers: { cookie: rep } })).status, 400);
  assert.ok(books.sys.log.some(x => x[3] === 'ส่งออก Excel RM'));
});
await ok('notify needs the cron key', async () => {
  const r = await call('/api/notify?day=1', { method: 'POST' }); assert.equal(r.status, 401);
});
await ok('day 1: reporter gets last month\'s planned levels and late levels', async () => {
  lineCalls.length = 0;
  const realNow = Date.now; Date.now = () => Date.UTC(2026, 11, 1, 2); // 1 ธ.ค. 2569 09:00 → reports November (fiscal month 1)
  try { const r = await (await call('/api/notify?day=1&dry=1', { method: 'POST', headers: { 'x-cron-key': 'cron-key' } })).json();
    assert.equal(r.sent, 1); const m = r.messages[0]; assert.equal(m.id, '3002');
    const flat = JSON.stringify(m.contents); assert.match(m.alt, /พ\.ย\./); assert.match(m.alt, /8 ธ\.ค\. 2569/); // 5 ธ.ค. was a Saturday holiday, made up on Monday the 7th
    assert.ok(flat.includes('1.1 ระดับ 1'), 'planned in Nov'); assert.ok(flat.includes('1.1 ระดับ 2'), 'October plan not done → late');
    assert.ok(!flat.includes('1.2 ระดับ 1'), 'March plan not due');
    assert.equal(lineCalls.length, 0, 'dry run sends nothing');
  } finally { Date.now = realNow; }
});
await ok('day 1 for real: one push per linked reporter, with a retry key', async () => {
  lineCalls.length = 0; await days(1);
  const push = lineCalls.filter(c => c.path === '/v2/bot/message/push'); assert.equal(push.length, 1); assert.equal(push[0].body.to, 'U-rep'); assert.match(push[0].retry, /^[0-9a-f-]{36}$/);
});
await ok('the day after the deadline: กปม. gets the monthly summary once, reporters do not', async () => {
  lineCalls.length = 0; for (let n = 2; n <= 20; n++) await days(n); // the 5th moves when it is a holiday, so try them all
  const push = lineCalls.filter(c => c.path === '/v2/bot/message/push'); assert.equal(push.length, 1); assert.equal(push[0].body.to, 'U-aud');
  assert.match(push[0].body.messages[0].altText, /สรุปผลรายเดือน/);
});
await ok('other days: nothing unless a plan window closes in 3 days', async () => {
  lineCalls.length = 0; await days(12); assert.equal(lineCalls.length, 0);
  const to = new Date(Date.now() + 7 * 3600e3 + 3 * 864e5).toISOString().slice(0, 10);
  reset({ open: true, to }); books.sys.line.push(['3002', 'U-rep', 'x', '', '']);
  await days(12); const push = lineCalls.filter(c => c.path === '/v2/bot/message/push'); assert.equal(push.length, 1); assert.match(push[0].body.messages[0].altText, /อีก 3 วันปิดรับ/);
});
await ok('กปม. closing a plan window tells linked reporters at once', async () => {
  reset({ open: true }); books.sys.line.push(['3002', 'U-rep', 'x', '', ''], ['1000', 'U-aud', 'x', '', '']);
  const a = await signIn('1000'); lineCalls.length = 0;
  const r = await post('/api/save', a, { fy: 2570, ops: [{ s: 'cfg', k: 'plan', v: { open: false, from: '', to: '' } }], log: [] }); assert.equal(r.status, 200);
  const push = lineCalls.filter(c => c.path === '/v2/bot/message/push'); assert.equal(push.length, 1); assert.equal(push[0].body.to, 'U-rep');
  assert.match(push[0].body.messages[0].altText, /ปิดรับการกรอกแผนการดำเนินงาน/);
});
await ok('festival switch: only กปม. can turn it off, the sign-in page can read it, no LINE notice', async () => {
  const op = { fy: 2570, ops: [{ s: 'cfg', k: 'fest', v: { off: true } }], log: [] };
  assert.equal((await post('/api/save', await signIn('3002'), op)).status, 403); lineCalls.length = 0;
  assert.equal((await post('/api/save', await signIn('1000'), op)).status, 200); assert.equal(lineCalls.length, 0);
  const r = await call('/api/theme'); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { off: true });
});
await ok('announcement: กปม. only, preview sends nothing, send reaches linked reporters once', async () => {
  const a = await signIn('1000'), rep = await signIn('3002'), push = () => lineCalls.filter(c => c.path === '/v2/bot/message/push');
  lineCalls.length = 0;
  assert.equal((await post('/api/line/announce', rep, { text: 'x', send: true })).status, 403);
  const p = await (await post('/api/line/announce', a, { text: 'สวัสดี' })).json(); assert.equal(p.to, 1); assert.equal(p.names.length, 1); assert.equal(push().length, 0);
  assert.equal((await post('/api/line/announce', a, { text: ' ', send: true })).status, 400); assert.equal(push().length, 0);
  const r = await (await post('/api/line/announce', a, { text: 'สวัสดี', send: true })).json(); assert.deepEqual(r, { sent: 1, failed: [] });
  assert.equal(push()[0].body.to, 'U-rep'); assert.match(push()[0].body.messages[0].text, /กองประเมินผล\n\nสวัสดี\n\nhttps:/);
  await post('/api/line/announce', a, { text: 'สวัสดี', send: true }); assert.equal(push()[1].retry, push()[0].retry); // LINE drops the repeat
  assert.match(books.sys.log.at(-1).join(' '), /ส่งประกาศทาง LINE ถึงผู้รายงาน 1 คน/);
});
await ok('unlink clears the LINE user', async () => {
  const r2 = await signIn('3002'); await post('/api/line/unlink', r2);
  assert.equal(books.sys.line.find(r => r[0] === '3002')[1], '');
});
await ok('without LINE settings the app still boots (line disabled)', async () => {
  const saved = env.LINE_CHANNEL_TOKEN; delete env.LINE_CHANNEL_TOKEN;
  try { const c = await signIn('3002'); const r = await call('/data-2570.js', { headers: { cookie: c } }); assert.match(await r.text(), /"line":\{"enabled":false\}/); }
  finally { env.LINE_CHANNEL_TOKEN = saved; }
});
await ok('problem report: kept in the sheet, picture stored, LINE only to the chosen people', async () => {
  const push = () => lineCalls.filter(c => c.path === '/v2/bot/message/push');
  reset(); env.FILES_FOLDER_ID = 'root'; const r1 = await signIn('3002'), a1 = await signIn('1000'), jpg = Buffer.from([0xFF, 0xD8, 0xFF, 1, 2]).toString('base64');
  books.sys.line.push(['3002', 'U-rep', 'x', '', ''], ['1000', 'U-aud', 'x', '', '']); lineCalls.length = 0;
  const send = (c, o) => post('/api/issue', c, { type: 'แจ้งปัญหา', text: 'กดบันทึกไม่ได้', page: 'RM › รายงานผล', dev: 'Chrome', img: jpg, w: 800, h: 400, ...o });
  assert.equal((await call('/api/issue', { method: 'POST', headers: { origin: 'https://cbe.example' }, body: '{}' })).status, 401);
  assert.equal((await send(r1, { text: ' ' })).status, 400); assert.equal((await send(r1, { img: Buffer.from('<svg/>').toString('base64') })).status, 415);
  const j = await (await send(r1)).json(); assert.equal(j.sent, 1); assert.equal(j.img, true); assert.ok(uploads.at(-1).includes(j.id + '.jpg'));
  const m = push(); assert.deepEqual(m.map(x => x.body.to), ['U-aud'], 'nobody chosen → linked กปม.');
  const c = m[0].body.messages[0].contents, url = c.hero.url; assert.equal(c.hero.aspectRatio, '800:400'); assert.ok(JSON.stringify(c).includes('กดบันทึกไม่ได้') && JSON.stringify(c).includes('สมชาย RM'));
  const img = await call(url.replace('https://cbe.example', '')); assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await call(url.replace('https://cbe.example', '').replace('id=img', 'id=other'))).status, 403, 'signed for this picture only'); assert.equal((await call('/api/issue/img?id=img1&e=9999999999999&s=x')).status, 403);
  assert.equal((await call('/api/issue/list', { headers: { cookie: r1 } })).status, 403); assert.equal((await post('/api/issue/to', r1, { ids: ['3002'] })).status, 403); assert.equal((await post('/api/issue/done', r1, { id: j.id, done: true })).status, 403);
  const l = await (await call('/api/issue/list', { headers: { cookie: a1 } })).json(); assert.equal(l.rows.length, 1); assert.equal(l.rows[0].text, 'กดบันทึกไม่ได้'); assert.deepEqual(l.links.map(x => [x.id, x.on]), [['3002', false], ['1000', true]]);
  assert.equal((await post('/api/issue/to', a1, { ids: ['3002'] })).status, 200); lineCalls.length = 0; driveDown = true;
  const k = await (await send(r1, { type: 'ข้อเสนอแนะ', text: 'อยากได้ปุ่มใหญ่ขึ้น' })).json(); driveDown = false; assert.deepEqual([k.img, k.sent], [false, 1], 'a failed picture does not lose the report'); assert.deepEqual(push().map(x => x.body.to), ['U-rep']);
  await post('/api/issue/done', a1, { id: j.id, done: true }); assert.match(books.sys.issue.find(x => x[0] === j.id)[8], /กปม\. ทดสอบ/);
  await send(r1); await send(r1); await send(r1); assert.equal((await send(r1)).status, 429);
});
// DUMP_FLEX=<dir>: save sample messages for the LINE Flex Message Simulator
if (process.env.DUMP_FLEX) {
  reset({ open: true, to: new Date(Date.now() + 7 * 3600e3 + 3 * 864e5).toISOString().slice(0, 10) }); books.sys.line.push(['3002', 'U-rep', 'x', '', ''], ['1000', 'U-aud', 'x', '', '']);
  const realNow = Date.now; Date.now = () => Date.UTC(2026, 11, 1, 2);
  for (const j of ['monthly', 'summary']) { const r = await (await call('/api/notify?dry=1&job=' + j, { method: 'POST', headers: { 'x-cron-key': 'cron-key' } })).json(); writeFileSync(join(process.env.DUMP_FLEX, j + '.json'), JSON.stringify(r.messages[0].contents, null, 2)); }
  Date.now = realNow;
  for (const [w, u, f] of [['สถานะ', 'U-rep', 'status'], ['กำหนดส่ง', 'U-rep', 'deadline'], ['ช่วยเหลือ', 'U-rep', 'help']]) { lineCalls.length = 0; await hook([msgEv(u, w)]); writeFileSync(join(process.env.DUMP_FLEX, f + '.json'), JSON.stringify(lineCalls.at(-1).body.messages[0].contents, null, 2)); }
  const r = await (await call('/api/notify?dry=1&job=closing', { method: 'POST', headers: { 'x-cron-key': 'cron-key' } })).json(); writeFileSync(join(process.env.DUMP_FLEX, 'closing.json'), JSON.stringify(r.messages[0].contents, null, 2));
}
console.log(`\n${n} ผ่าน`);
