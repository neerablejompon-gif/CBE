// New Year card: season, year shown, how each account is addressed, once per person
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const src = html.slice(html.indexOf('function nyOn('), html.indexOf('function nyPara('));
const run = (iso, id, store, search = '', cfg = {}) => {
  const shown = [], D = class extends Date { constructor() { super(iso); } };
  const c = vm.createContext({ Date: D, CFG: cfg, U: { role: 'reporter' }, API: { me: { id, name: 'สมชาย  ใจดี' } }, location: { search }, localStorage: store, nyOpen: (n, y) => shown.push([n, y]) });
  vm.runInContext(src + ';nyAsk();nyAsk();', c); c.shown = shown; return c;
};
const mk = () => { const m = {}; return { getItem: k => m[k] || null, setItem: (k, v) => { m[k] = v; } }; };
const st = mk(), first = run('2026-12-24T12:00:00', '3002', st);
assert.deepStrictEqual(first.shown, [['คุณสมชาย ใจดี', 2570]]);
assert.deepStrictEqual(run('2027-01-02T12:00:00', '3002', st).shown, [], 'same person, same device, same season: once');
assert.deepStrictEqual(run('2027-01-02T12:00:00', '3003', st).shown, [['คุณสมชาย ใจดี', 2570]], 'someone else on the same device still gets theirs');
assert.strictEqual(run('2027-01-08T12:00:00', '1', mk()).shown.length, 0); assert.strictEqual(run('2026-12-14T12:00:00', '1', mk()).shown.length, 0);
assert.strictEqual(run('2027-01-02T12:00:00', '3002', st, '?greet=1').shown.length, 1);
assert.strictEqual(run('2026-12-24T12:00:00', '1', { getItem() { throw 0; } }).shown.length, 0);
assert.deepStrictEqual([' ', 'TEST', 'ผู้ดูแลระบบ (กปม.)', 'คุณเอ'].map(first.nyName), ['ชาว CBE ทุกท่าน', 'ชาว CBE ทุกท่าน', 'ผู้ดูแลระบบ (กปม.)', 'คุณเอ']);
assert.strictEqual(run('2026-12-24T12:00:00', '1', mk(), '', { fest: { off: true } }).shown.length, 0, 'switched off by กปม.');
console.log('ALL PASS');
