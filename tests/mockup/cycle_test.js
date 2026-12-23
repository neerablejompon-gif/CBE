// Monthly reporting deadline: the 5th of the next month, moved to the first working day; same rule on the page and the server
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', f), 'utf8'), html = read('index.html'), wk = read('_worker.js');
const cut = s => s.slice(s.indexOf('var TH_HOL'), s.indexOf('\n}\n', s.indexOf('function dueDay(')) + 2);
assert.ok(cut(wk).length > 300); assert.strictEqual(cut(html), cut(wk), 'page and server share one rule');
let NOW = '2027-01-01T05:00:00Z';
class D extends Date { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return Date.parse(NOW); } }
const ctx = vm.createContext({ console, Date: D, Response, Request, Headers, URL, URLSearchParams, crypto, TextEncoder, TextDecoder, atob, btoa });
vm.runInContext(wk.replace('export default {', 'var __default = {'), ctx);
const st = { cfg: {} }, dueOf = vm.runInContext('dueOf', ctx), openFrom = vm.runInContext('openFrom', ctx);
assert.deepStrictEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(m => dueOf(2570, m, st).iso),
  ['2027-01-05', '2027-02-05', '2027-03-05', '2027-04-05', '2027-05-05', '2027-06-07', '2027-07-05', '2027-08-05', '2027-09-06', '2027-10-05']);
assert.strictEqual(dueOf(2571, 1, st).iso, '2027-12-07'); assert.strictEqual(dueOf(2571, 1, st).th.split(' ')[0], '7'); // 5 ธ.ค. on Sunday, made up on Monday
const add = { cfg: { hol: { '2027-02-05': 'x', '2027-06-07': 'y' } } };
assert.deepStrictEqual([3, 7].map(m => dueOf(2570, m, add).iso), ['2027-02-08', '2027-06-08']);
// what is open, minute by minute around the deadline (Bangkok time); ม.ค. = 3, พ.ค. = 7
const at = (iso, s = st) => { NOW = new Date(iso + ':00+07:00').toISOString(); return openFrom(s); };
assert.deepStrictEqual([at('2027-02-05T23:59'), at('2027-02-06T00:00'), at('2027-06-05T12:00'), at('2027-06-07T23:59'), at('2027-06-08T00:00')], [3, 4, 7, 7, 8]);
assert.strictEqual(at('2027-02-08T12:00', add), 3);
// the quarter-1 window ends with 5 ม.ค.; from the 6th only ม.ค. takes results
const q1 = { cfg: { rep: { m: 0, to: '2027-01-05' } } };
assert.deepStrictEqual([at('2027-01-05T23:59', q1), at('2027-01-06T00:00', q1)], [0, 3]);
console.log('ALL PASS');
