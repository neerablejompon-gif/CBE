// LINE pop-up after sign-in: reporters without LINE get the dialog once; กปม./ผู้บริหาร and linked reporters do not
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const grab = name => { const i = html.indexOf('function ' + name + '('); let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); };
const run = (role, line, flag) => {
  const ss = {}; if (flag) ss['cbe:lineAsk'] = '1';
  const c = vm.createContext({ S: {}, U: role && { role }, API: { line }, sessionStorage: { getItem: k => ss[k] || null, removeItem: k => { delete ss[k]; } } });
  vm.runInContext(grab('lineSt') + grab('lineAsk') + ';lineAsk();', c);
  return { open: !!c.S.lineDlg, left: 'cbe:lineAsk' in ss };
};
const off = { enabled: true, linked: false }, on = { enabled: true, linked: true };
assert.deepStrictEqual(run('reporter', off, true), { open: true, left: false });
console.log('✓ reporter without LINE gets the dialog right after sign-in');
assert.strictEqual(run('audit', off, true).open, false); assert.strictEqual(run('exec', off, true).open, false);
console.log('✓ กปม. and ผู้บริหาร never get the pop-up');
assert.strictEqual(run('reporter', on, true).open, false); assert.strictEqual(run('reporter', off, false).open, false);
assert.strictEqual(run('reporter', { enabled: false }, true).open, false);
console.log('✓ no pop-up when already linked, on reload, or when LINE is off');
assert.ok(html.includes("sessionStorage.setItem('cbe:lineAsk', '1'); sessionStorage.setItem('cbe:hi'"));
console.log('ALL PASS');
