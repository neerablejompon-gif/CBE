// Monthly backup: complete once a month, resumes after a failure, never overwrites, tells กปม. when it fails
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const ctx = vm.createContext({ console: { ...console, error() {} }, Response, Request, Headers, Blob, URL, URLSearchParams, crypto, TextEncoder, TextDecoder, atob, btoa, setTimeout });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', '_worker.js'), 'utf8').replace('export default {', 'var __default = {').replace('const linePush =', 'var linePush ='), ctx);
const drive = [], calls = [], LOG = [], LINE = []; let NOW = '2027-01-06T08:10:00Z', broken = '', cut = '';
const tabs = { state: [['fy'], ['2570', 'patch', 'RM|RM|1.1|1', 'ก'.repeat(40000)]], users: [['id'], ['1']], "o'k": [['x']] };
const J = o => new Response(JSON.stringify(o));
ctx.fake = {
  g: async (env, url, o = {}) => {
    const u = new URL(url); calls.push(u.pathname);
    if (broken && url.includes(broken)) throw Object.assign(new Error('Google 500 ' + url), { google: 500 });
    if (u.pathname === '/drive/v3/files' && !o.method) { const par = /'([^']+)' in parents/.exec(u.searchParams.get('q'))[1]; assert.ok(o.drive); return J({ files: drive.filter(f => f.parent === par) }); }
    if (u.pathname === '/drive/v3/files') { const f = { id: 'd' + drive.length, name: o.json.name, parent: o.json.parents[0] }; drive.push(f); return J(f); }
    if (u.pathname === '/upload/drive/v3/files') { assert.ok(o.drive); const buf = Buffer.from(await o.body.arrayBuffer()), t = buf.toString('latin1'), a = t.indexOf('\r\n\r\n', t.indexOf('\r\n\r\n') + 4) + 4, data = buf.subarray(a, t.lastIndexOf('\r\n--')), m = JSON.parse(buf.toString('utf8').split('\r\n\r\n')[1].split('\r\n--')[0]);
      const size = m.name === cut ? data.length - 1 : data.length; drive.push({ id: 'f' + drive.length, name: m.name, parent: m.parents[0], size: String(size), data }); return J({ id: drive[drive.length - 1].id, size: String(size) }); }
    if (o.method === 'PATCH') { drive.splice(drive.findIndex(f => f.id === u.pathname.split('/')[4]), 1); return J({}); }
    if (u.pathname.endsWith('/export')) return new Response('xlsx ' + u.pathname.split('/')[4]);
    if (u.searchParams.get('alt') === 'media') return new Response('window.ARCHIVE = 1');
    if (u.host === 'sheets.googleapis.com') return J({ sheets: Object.keys(tabs).map(title => ({ properties: { title } })) });
    throw new Error('unexpected ' + url);
  },
  getRanges: async (env, id, r) => r.map(x => tabs[x.slice(1, -1).replace(/''/g, "'")]),
  bkk: () => new Date(NOW), appendRows: async (e, i, r, v) => { LOG.push(v[0][3]); }, system: async () => ({ users: {}, forms: [{ fy: 2570, code: 'RM', id: 'fRM' }, { fy: 2570, code: 'SM', id: 'fSM' }, { fy: 0, code: 'ARCHIVE', id: 'arc' }] }),
  issueLinks: async () => [{ id: '1', user: 'U1', on: true }, { id: '2', user: 'U2', on: false }], linePush: async (e, to) => { LINE.push(to); }
};
Object.keys(ctx.fake).forEach(k => vm.runInContext(`${k} = fake.${k};`, ctx));
const env = { CRON_KEY: 'k', DRIVE_OAUTH: '{}', SYSTEM_SHEET_ID: 'sys' };
const run = (q = '', key = 'k', e = env) => vm.runInContext('backup', ctx)(new Request('https://x/api/backup' + q, { method: 'POST', headers: { 'x-cron-key': key } }), e);
const inDir = n => { const d = drive.find(f => f.name === n && !f.size); return d ? drive.filter(f => f.parent === d.id).map(f => f.name) : []; };
(async () => {
  await assert.rejects(run('', 'bad'), e => e.status === 401); await assert.rejects(run('', 'k', { CRON_KEY: 'k' }), e => e.status === 501); assert.strictEqual(calls.length, 0);
  console.log('✓ only the daily job can call it');
  broken = 'fSM'; await assert.rejects(run(), e => e.status === 502 && !/fSM/.test(e.message)); assert.ok(!inDir('2570-01').includes('index.json')); assert.deepStrictEqual(LINE, ['U1']);
  broken = ''; const r = await run(); assert.strictEqual(r.files, 5);
  assert.deepStrictEqual(inDir('2570-01').sort(), ['2570 RM.xlsx', '2570 SM.xlsx', 'ARCHIVE.js', 'CBE System.json', 'CBE System.xlsx', 'index.json']);
  console.log('✓ a failure is reported and the next run finishes the same folder without duplicates');
  const kept = JSON.parse(drive.find(f => f.name === 'CBE System.json').data.toString('utf8')); assert.deepStrictEqual(kept.tabs, tabs); assert.strictEqual(LOG.length, 1);
  console.log('✓ the raw copy gives back every tab exactly, long texts included');
  const n = drive.length; assert.ok((await run()).done); assert.strictEqual(drive.length, n);
  NOW = '2027-02-01T08:10:00Z'; assert.strictEqual((await run()).folder, '2570-02'); assert.strictEqual((await run('?force=1')).folder, '2570-02-01 0810');
  console.log('✓ once a month; an extra copy on request gets its own folder');
  NOW = '2027-03-01T08:10:00Z'; cut = '2570 RM.xlsx'; await assert.rejects(run(), e => e.status === 502); cut = ''; await run();
  assert.strictEqual(drive.filter(f => f.name === '2570 RM.xlsx').pop().data.toString(), 'xlsx fRM'); assert.strictEqual(inDir('2570-03').filter(x => x === '2570 RM.xlsx').length, 1); console.log('✓ a file stored short is an error and is stored again');
  const c0 = calls.length; NOW = '2027-04-01T08:10:00Z'; cut = ''; await run(); assert.ok(calls.length - c0 < 45, 'fits one request'); 
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
