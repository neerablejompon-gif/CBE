// A plan opened from the กปม. suggestions list closes back to the same row of that list, not to the plan page
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const fn = n => { const a = src.indexOf('function ' + n + '('); assert.ok(a > 0, n); return src.slice(a, src.indexOf('\n}', a) + 2); };
let y = null, shown = 0; const cls = [], rows = ['A|1', 'B|2'].map(k => ({ dataset: { pick: k }, getBoundingClientRect: () => ({ top: k === 'B|2' ? 900 : 200, bottom: k === 'B|2' ? 950 : 250 }), scrollIntoView() { shown++; }, classList: { add: c => cls.push(k + c) }, focus() {} }));
const ctx = vm.createContext({ S: { tab: 'gap', pl: { uid: 'B', lv: '2' }, pfBack: { y: 700, k: 'B|2' } }, window: { innerHeight: 768, scrollTo: (a, b) => { y = b; } }, document: { querySelectorAll: () => rows }, render() {} });
vm.runInContext(fn('pfReturn'), ctx); vm.runInContext('pfReturn()', ctx);
assert.deepStrictEqual([ctx.S.tab, ctx.S.pl, ctx.S.pfBack, y, shown, cls.join()], ['dash', null, null, 700, 1, 'B|2back']);
vm.runInContext("S.pfBack = { y: 5, k: 'gone' }; pfReturn()", ctx); assert.strictEqual(y, 5);
assert.ok(/if \(!pk && S\.pfBack\) return pfReturn\(\)/.test(src) && /'Escape'[^\n]*S\.pfBack\) return pfReturn\(\)/.test(src), 'close button and Esc both return');
console.log('ALL PASS');
