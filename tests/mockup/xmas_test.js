// Christmas decoration on the sign-in page: shown 15 ธ.ค.–7 ม.ค. only, never inside the date logic of the reports
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const on = vm.runInNewContext(html.match(/function nyOn\(d\) \{.*\}/)[0] + ';' + html.match(/function xmasOn\(d\) \{.*?\}/)[0] + ';xmasOn');
const at = (y, m, d) => on(new Date(y, m - 1, d, 12));
assert.deepStrictEqual([at(2026, 12, 14), at(2026, 12, 15), at(2026, 12, 31), at(2027, 1, 1), at(2027, 1, 7), at(2027, 1, 8), at(2027, 11, 20), at(2027, 12, 25)], [false, true, true, true, true, false, false, true]);
// which festival on which day; only one at a time, and nothing on ordinary days
const src = html.slice(html.indexOf('var CNY = '), html.indexOf('function festPick'));
const now = vm.runInNewContext(html.match(/function nyOn\(d\) \{.*\}/)[0] + ';' + html.match(/function xmasOn\(d\) \{.*?\}/)[0] + ';' + src + ';festNow');
const f = (y, m, d) => now(new Date(y, m - 1, d, 23, 50));
assert.deepStrictEqual([f(2026, 12, 25), f(2027, 1, 7), f(2027, 1, 8), f(2027, 1, 31), f(2027, 2, 1), f(2027, 2, 8), f(2027, 2, 9), f(2027, 4, 10), f(2027, 4, 11), f(2027, 4, 16), f(2027, 4, 17), f(2027, 7, 1), f(2028, 1, 21), f(2028, 1, 29), f(2040, 2, 5)],
  ['xmas', 'xmas', '', '', 'cny', 'cny', '', '', 'songkran', 'songkran', '', '', 'cny', '', '']);
console.log('ALL PASS');
