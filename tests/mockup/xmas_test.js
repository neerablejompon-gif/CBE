// Christmas decoration on the sign-in page: shown 15 ธ.ค.–7 ม.ค. only, never inside the date logic of the reports
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const on = vm.runInNewContext(html.match(/function nyOn\(d\) \{.*\}/)[0] + ';' + html.match(/function xmasOn\(d\) \{.*?\}/)[0] + ';xmasOn');
const at = (y, m, d) => on(new Date(y, m - 1, d, 12));
assert.deepStrictEqual([at(2026, 12, 14), at(2026, 12, 15), at(2026, 12, 31), at(2027, 1, 1), at(2027, 1, 7), at(2027, 1, 8), at(2027, 11, 20), at(2027, 12, 25)], [false, true, true, true, true, false, false, true]);
assert.ok(html.includes("(xm ? xmasSnow() : '')") && html.includes("(xm ? xmasCard() : '')"));
console.log('ALL PASS');
