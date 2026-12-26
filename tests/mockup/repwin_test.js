// Report-results window (cfg "rep"): กปม. reopens earlier months until a day; booking an earlier month keeps later running totals
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const ctx = vm.createContext({ console, Response, Request, Headers, URL, URLSearchParams, crypto, TextEncoder, TextDecoder, atob, btoa });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', '_worker.js'), 'utf8').replace('export default {', 'var __default = {'), ctx);
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const grab = name => { const i = html.indexOf('function ' + name + '('); let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); };

const openFrom = vm.runInContext('openFrom', ctx), base = openFrom();
assert.strictEqual(openFrom({ cfg: { rep: { m: 0, to: '2999-12-31' } } }), 0);
assert.strictEqual(openFrom({ cfg: { rep: { m: 0, to: '2000-01-01' } } }), base);
assert.strictEqual(openFrom({ cfg: { rep: { m: 11, to: '2999-12-31' } } }), base); // never later than the normal cycle
assert.strictEqual(openFrom({ cfg: {} }), base);
console.log('✓ server: rep window opens from the chosen month until its end day, then the normal cycle');

// bookStep with today = ธ.ค. (month 2) and ต.ค.–ธ.ค. open
const c = vm.createContext({ S: { month: 0 }, UNLOCK: {}, MONTHS: ['ต.ค.', 'พ.ย.', 'ธ.ค.', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.'], Math,
  curMonth: () => 2, canEdit: () => true, repLive: m => m >= 0 && m <= 2, lvKey: () => 'k', savePatch() {}, logIt() {}, render() {}, refreshSteps() {}, toast() {}, stTarget: () => 100 });
c.openM = () => 0; c.monthShut = () => false;
vm.runInContext(grab('cum') + grab('placeRes') + grab('resDiff') + grab('bookStep'), c);
const book = (m, total, res) => { c.S.month = m; const st = { result: res.slice(), mode: 'n' }; c.bookStep({ I: {}, s: {}, L: {} }, st, total, 'x'); return st.result.slice(0, 4); };
assert.deepStrictEqual(book(2, 30, [0, 0, 0, 0]).join(), '0,0,30,0');            // current month: as before
assert.deepStrictEqual(book(0, 10, [0, 0, 30, 0]).join(), '10,0,20,0');          // ต.ค. 10 → ธ.ค. total stays 30
assert.deepStrictEqual(book(1, 40, [10, 0, 20, 0]).join(), '10,30,0,0');         // พ.ย. 40 beats ธ.ค. 30 → ธ.ค. total becomes 40
assert.deepStrictEqual(book(0, 5, [10, 30, 0, 5]).join(), '5,35,0,0');           // months after now are cleared, as before
console.log('✓ page: booking an earlier open month keeps later running totals');
console.log('ALL PASS');
