// Each month is sent and reviewed on its own; FY 2570 ต.ค.–ธ.ค. stay one round under the old key
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', f), 'utf8'), html = read('index.html');
const ctx = vm.createContext({ console, Response, Request, Headers, URL, URLSearchParams, crypto, TextEncoder, TextDecoder, atob, btoa });
vm.runInContext(read('_worker.js').replace('export default {', 'var __default = {'), ctx);
const day = d => vm.runInContext(`bkk = () => new Date('${d}T03:00:00Z');`, ctx);
const rm = { id: '1', role: 'reporter', ind: 'RM', part: '' }, sm = { id: '2', role: 'reporter', ind: 'SCM', part: 'SM' }, aud = { id: '9', role: 'audit', self: ['SCM|SM'] };
const r12 = o => { const a = Array(12).fill(0); Object.keys(o || {}).forEach(k => { a[k] = o[k]; }); return a; };
const st = (wf, unlock) => ({ patch: { 'RM|RM|1.1|1': { cs: [{ r: r12({ 2: 1 }), p: r12({ 2: 1, 3: 1 }) }] } }, wf: wf || {}, wfnote: {}, tri: {}, trinote: {}, unlock: unlock ? { 'RM|RM|1.1|1': 1 } : {}, cfg: {}, ai: {} });
const check = (u, s, op) => vm.runInContext('check', ctx)({}, 2570, u, s, op);
const book = o => ({ s: 'patch', k: 'RM|RM|1.1|1', v: { cs: [{ r: r12(o), p: r12({ 2: 1, 3: 1 }) }] } }), send = k => ({ s: 'wf', k, v: 'submitted' });
const no = (p, status, re) => assert.rejects(p, e => e.status === status && (!re || re.test(e.message)));
(async () => {
  day('2027-01-12');
  await check(rm, st({ RM: 'submitted' }), book({ 2: 1, 3: 1 })); await check(rm, st({ RM: 'approved' }), book({ 2: 1, 3: 1 }));
  await no(check(rm, st({ RM: 'submitted' }), book({ 2: 3 })), 409, /ธ\.ค\. ส่งตรวจแล้ว/); await no(check(rm, st(), book({ 2: 3 })), 409, /ธ\.ค\. ปิดรอบแล้ว/);
  console.log('✓ quarter 1 sent or approved: ม.ค. can be reported, quarter-1 results stay as sent');
  await check(rm, st({ RM: 'returned' }), book({ 2: 3 })); await check(rm, st({ RM: 'returned', 'RM@3': 'submitted' }), book({ 2: 3 }));
  await no(check(rm, st({ RM: 'returned', 'RM@3': 'submitted' }), book({ 2: 1, 3: 1 })), 409, /ม\.ค\. ส่งตรวจแล้ว/);
  await check(rm, st({ RM: 'submitted' }, true), book({ 2: 3 }));
  console.log('✓ a returned round opens again after its deadline, the other round stays closed; a level unlock still works');
  await check(rm, st({ RM: 'approved' }), send('RM@3')); await check(rm, st({ RM: 'approved' }), { s: 'wfnote', k: 'RM@3:sent', v: 'x' });
  await check(rm, st(), send('RM')); // late quarter 1
  for (const k of ['RM@4', 'RM@2', 'RM@0', 'RM@x', 'RM@', 'DT@3']) await no(check(rm, st(), send(k)), 403);
  await no(check(rm, st({ 'RM@3': 'submitted' }), send('RM@3')), 403); await no(check(rm, st(), { s: 'wfnote', k: 'RM@3', v: 'x' }), 403); await no(check(rm, st(), { s: 'wf', k: 'RM@3', v: 'approved' }), 403);
  await no(check(rm, st({ RM: 'approved', 'RM@3': 'submitted' }), { s: 'patch', k: 'RM|RM|1.1|1', v: { narrative: 'x' } }), 409);
  console.log('✓ a reporter sends only own rounds that have begun, once; all rounds sent = locked');
  await check(sm, st(), send('SCM|SM@3')); await no(check(sm, st(), send('SCM|CM@3')), 403); await no(check(sm, st(), send('SCM@3')), 403);
  await check(aud, st(), { s: 'wf', k: 'SCM|CM@3', v: 'approved' });
  for (const op of [{ s: 'wf', k: 'SCM|SM@3', v: 'approved' }, { s: 'wfnote', k: 'SCM|SM@3', v: 'x' }, { s: 'wf', k: 'SCM@3', v: 'approved' }]) await no(check(aud, st(), op), 403);
  console.log('✓ parts and the self-review block follow the month keys');
  const wfOf = vm.runInContext('wfOf', ctx), wfInd = vm.runInContext('wfInd', ctx), rk = vm.runInContext('rk', ctx);
  assert.strictEqual(wfOf(st({ RM: 'approved' }), 'RM', '', rk(2570, 3)), 'draft'); assert.strictEqual(wfOf(st({ RM: 'approved' }), 'RM', '', rk(2570, 1)), 'approved');
  assert.strictEqual(wfInd(st({ 'KMIM|KM@3': 'approved', 'KMIM|IM@3': 'approved' }), 'KMIM', '@3'), 'approved');
  day('2027-02-03'); // ม.ค. still open until 5 ก.พ.
  await check(rm, st({ RM: 'approved' }), book({ 2: 1, 3: 1, 4: 1 })); await no(check(rm, st({ RM: 'approved', 'RM@3': 'submitted' }), book({ 2: 1, 3: 1 })), 409); await check(rm, st({ RM: 'approved', 'RM@3': 'submitted' }), book({ 2: 1, 4: 1 }));
  console.log('✓ day 1–5: last month sent, the new month goes on');

  // page: same keys, same open months
  const grab = name => { const i = html.indexOf('function ' + name + '('); let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); };
  const c = vm.createContext({ FY: 2570, CUR_FY: 2570, WFS: {}, S: { month: 3 }, U: { role: 'reporter', ind: 'RM', part: null }, NOW: { cur: 3, open: 3, last: false }, MONTHS: 'ต.ค. พ.ย. ธ.ค. ม.ค. ก.พ. มี.ค.'.split(' ') });
  vm.runInContext('var IND = { code: "RM", fy: 2570, parts: [{}] }; function indBy() { return IND; } function curMonth() { return NOW.cur; } function winM() { return NOW.open; } function lastOpen() { return NOW.last; }' +
    ['rk', 'roundEnd', 'roundM', 'rounds', 'wfKey', 'partWf', 'wfOf', 'openM', 'monthShut', 'startMonth', 'cum', 'placeRes'].map(grab).join('\n'), c);
  for (let fy = 2570; fy < 2573; fy++) for (let m = 0; m < 12; m++) assert.strictEqual(c.rk(fy, m), rk(fy, m));
  assert.strictEqual(c.rounds().join(), '2,3'); assert.strictEqual(c.openM(), 3);
  const at = (wf, month, now) => { c.WFS = wf; c.S.month = month; Object.assign(c.NOW, now); return [c.openM(), [0, 1, 2, 3, 4].map(i => +c.monthShut(i)).join('')].join(' '); };
  assert.strictEqual(at({ RM: 'submitted' }, 3, {}), '3 11100'); assert.strictEqual(at({ RM: 'returned' }, 2, {}), '0 00000');
  assert.strictEqual(at({ RM: 'returned', 'RM@3': 'submitted' }, 2, {}), '0 00010');
  assert.strictEqual(at({ RM: 'submitted' }, 3, { open: 0 }), '3 11100'); // 1–5 ม.ค., quarter 1 already sent
  const res = { plan: r12({ 2: 1 }), result: r12({ 2: 1, 3: 2 }) }; at({ RM: 'returned', 'RM@3': 'submitted' }, 2, { open: 3 }); c.placeRes(res, 4, 2, false, false);
  assert.strictEqual(res.result.slice(0, 5).join(), '0,0,4,2,0'); // correcting ธ.ค. leaves the sent ม.ค. result alone
  Object.assign(c.NOW, { cur: 4, open: 3, last: true }); c.WFS = {}; assert.strictEqual(c.startMonth(), 3); c.WFS = { 'RM@3': 'submitted' }; assert.strictEqual(c.startMonth(), 4); c.NOW.last = false; c.WFS = {}; assert.strictEqual(c.startMonth(), 4);
  Object.assign(c.NOW, { cur: 2, last: true }); assert.strictEqual(c.startMonth(), 2); assert.strictEqual(c.rounds().join(), '2');
  console.log('✓ page and server agree on keys and open months; reporters start on the round that is due');
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
