// Results follow the written report: booked in the planned months, undone when the text says the work is not finished, manual steps left alone
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const grab = name => { const i = html.indexOf('function ' + name + '('); let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); };
const NOW = { day: 22, cur: 2, open: 0 };
const c = vm.createContext({ S: { month: 2 }, UNLOCK: {}, MONTHS: 'ต.ค. พ.ย. ธ.ค. ม.ค. ก.พ. มี.ค. เม.ย. พ.ค. มิ.ย. ก.ค. ส.ค. ก.ย.'.split(' '), Date: function () { return { getDate: () => NOW.day }; },
  curMonth: () => NOW.cur, openM: () => NOW.open, canEdit: () => true, repLive: m => m >= NOW.open && m <= NOW.cur, lvKey: () => 'k', savePatch() {}, logIt() {}, refreshSteps() {}, toast() {}, document: { getElementById: () => null },
  spArr: (L, k) => k === 'gs' ? L.gsteps : L.steps, checklist: (s, L, st) => st.unit === 'ขั้นตอน' ? Array(st.target).fill('x') : null, abHint: () => '', txMulti: L => L.nx != null });
vm.runInContext(html.match(/^var AB_NOT = .*$/m)[0] + '\n' + ['cum', 'arr12', 'placeRes', 'resDiff', 'stepChecks', 'itemMonths', 'bookItems', 'abText', 'abWhy', 'autoEnd', 'abMan', 'itemPlanM', 'abApply', 'abUndo', 'abItems', 'autoBook'].map(grab).join('\n'), c);
const step = (plan, unit, result, ab) => ({ plan: c.arr12(plan), result: c.arr12(result), unit: unit || 'ครั้ง', target: plan.reduce((a, b) => a + b, 0), ab });
const run = (L, text) => { L.narrative = text; c.autoBook({ I: {}, s: { label: 'x' }, L }, 'st'); return L.steps.map(s => s.result.slice(0, 5).join('')).join(' '); };
const DONE = 'ออกคำสั่งและจัดประชุมครบทุกเดือนแล้ว';
let L = { steps: [step([1]), step([1, 1, 1, 1]), step([0, 1, 1, 0, 1], 'ขั้นตอน')] };
assert.strictEqual(run(L, DONE), '10000 11100 01100'); assert.strictEqual(run(L, DONE), '10000 11100 01100');
console.log('✓ each step is booked in its planned months, up to the report month, once');
for (const t of ['', 'ออกคำสั่งแล้ว แต่ยังไม่ได้จัดประชุมตามแผน', 'ออกคำสั่งแล้ว วันที่ 【ระบุ】 เรียบร้อย']) { assert.strictEqual(run(L, t), '00000 00000 00000', t); assert.strictEqual(run(L, DONE), '10000 11100 01100'); }
console.log('✓ empty / not finished / unfilled text takes the automatic results back');
L = { steps: [step([1, 1, 1], '', [1, 0, 0], 'man'), step([1, 1, 1], '', [0, 2, 0]), step([1], '', [0, 0, 1]), step([1], '', [1], 'ok')] };
assert.strictEqual(run(L, DONE), '10000 02000 10000 10000'); assert.strictEqual(run(L, ''), '10000 02000 00100 10000');
console.log('✓ figures the reporter typed or confirmed stay; a result booked in the wrong month moves to its planned month');
Object.assign(NOW, { day: 3, cur: 3 }); c.S.month = 3; L = { steps: [step([1, 1, 1, 1])] }; assert.strictEqual(run(L, DONE), '11100');
Object.assign(NOW, { day: 20, cur: 1, open: 1 }); c.S.month = 1; L = { steps: [step([1, 1])] }; assert.strictEqual(run(L, DONE), '02000');
console.log('✓ day 1–5 does not book the new month; work planned in a closed month lands in the open one');
// a level with several steps: each step's own text books that step; the joined text feeds the report
Object.assign(NOW, { day: 22, cur: 2, open: 0 }); c.S.month = 2; delete c.txMulti; c.sum = a => a.reduce((x, y) => x + (+y || 0), 0);
vm.runInContext(['txFree', 'txMulti', 'txSetFree', 'txInit', 'txJoin', 'notDue', 'txMiss', 'txReplace', 'txUndo'].map(grab).join('\n'), c);
L = { narrative: '', gapNote: '', steps: [step([1]), step([0, 0, 0, 1])] };
assert.strictEqual(run(L, DONE), '00000 00000'); assert.strictEqual(c.txMiss(L, 'st', 2).length, 0); // one old text for the whole level is accepted
L.narrative = ''; c.txInit(L, 'st'); assert.strictEqual(c.txMiss(L, 'st', 2).join(), '1'); assert.strictEqual(c.txMiss(L, 'st', 3).join(), '1,2');
const one = (i, t) => { L.steps[i].tx = t; L.steps[i].tw = false; c.autoBook({ I: {}, s: { label: 'x' }, L }, 'st', i); L.narrative = c.txJoin(L, 'st'); return L.steps.map(s => s.result.slice(0, 5).join('')).join(' '); };
assert.strictEqual(one(0, 'ออกคำสั่งแล้ว'), '10000 00000'); assert.strictEqual(one(1, 'เตรียมข้อมูลเรียบร้อยแล้ว'), '10000 00000');
c.S.month = NOW.cur = 3; assert.strictEqual(one(1, 'ประชุมทบทวนเรียบร้อยแล้ว'), '10000 00010'); assert.strictEqual(L.narrative, 'ขั้นตอนที่ 1: ออกคำสั่งแล้ว\n\nขั้นตอนที่ 2: ประชุมทบทวนเรียบร้อยแล้ว');
const b4 = c.txReplace(L, 'ร่างรวม'); assert.strictEqual(c.txJoin(L, 'st'), 'ร่างรวม'); c.txUndo(L, b4); assert.match(c.txJoin(L, 'st'), /^ขั้นตอนที่ 1: /);
assert.ok(c.notDue([step([0, 0, 0, 1])], 2)); assert.ok(!c.notDue([step([0, 0, 0, 1])], 3)); assert.ok(!c.notDue([step([])], 3));
console.log('✓ several steps: only steps whose month has come need a text, and each text books its own step');
console.log('ALL PASS');
