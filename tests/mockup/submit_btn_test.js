// "ส่งตรวจ" on the report page: same question and same handler as งานของฉัน
const fs = require('fs'), assert = require('assert'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const grab = name => { const i = html.indexOf('function ' + name + '('); let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); };
let todo = 3, edit = true;
const c = vm.createContext({ S: { month: 2, view: 'ind', ind: 'RM', confirmSubmit: false, subAck: false }, FY: 2570, curMonth: () => 2, roundM: () => 2, roundName: () => 'ไตรมาส 1', rk: () => '', MONTHS: ['ต.ค.', 'พ.ย.', 'ธ.ค.'], TODO_KIND: [['g', 'ยังขาดหลักฐาน', '', 'bad', 'edit']], ico: () => '', esc: x => x,
  myWork: () => ({ todo, subs: [1, 2, 3, 4], groups: todo ? { g: [{ s: { uid: 'a' } }] } : {} }), canEdit: () => edit, indBy: () => ({ code: 'RM' }), userLabel: () => 'ผู้รายงาน RM' });
vm.runInContext(['submitAsk', 'submitBtn', 'submitDialog'].map(grab).join('\n'), c);
assert.match(c.submitBtn({}), /ค้าง 3 ประเด็น/); assert.doesNotMatch(c.submitBtn({}), / ready/);
assert.strictEqual(c.submitDialog(), ''); c.S.confirmSubmit = true; assert.strictEqual(c.submitDialog(), '', 'งานของฉัน asks inline, not in a dialog');
c.S.confirmSubmit = 'dlg'; assert.match(c.submitDialog(), /ยังขาดหลักฐาน/); assert.match(c.submitDialog(), /data-confirm="1" disabled/);
c.S.subAck = true; assert.doesNotMatch(c.submitDialog(), /disabled/);
todo = 0; assert.match(c.submitBtn({}), / ready/); assert.match(c.submitDialog(), /ยืนยันส่งตรวจ/);
edit = false; assert.strictEqual(c.submitDialog(), '', 'nothing to send while กปม. is reviewing');
console.log('ALL PASS');
