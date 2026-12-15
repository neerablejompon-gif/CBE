// AI plan review (POST /api/ai/plan) in mockup/_worker.js with fake Workers AI and a fake state sheet
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const W = path.join(__dirname, '..', '..', 'mockup', '_worker.js'), H = path.join(__dirname, '..', '..', 'mockup', 'index.html');
const ctx = vm.createContext({ console, Response, Request, URL, URLSearchParams, crypto, TextEncoder, TextDecoder, fetch: async () => { throw new Error('no network'); }, setTimeout });
vm.runInContext(fs.readFileSync(W, 'utf8').replace('export default {', 'var __default = {'), ctx);
vm.runInContext(`
  var STATE = { patch: {}, wf: {}, wfnote: {}, tri: {}, trinote: {}, unlock: {}, cfg: {}, ai: {}, pfb: {}, pfsent: {} }, WRITES = [], USER = { role: 'audit', id: '1010', self: [] };
  loadState = async () => ({ st: JSON.parse(JSON.stringify(STATE)), at: {} });
  writeState = async (env, fy, at, ops) => { ops.forEach(o => { WRITES.push(o); STATE[o.s][o.k] = o.v; }); return 'now'; };
  me = async () => USER;
`, ctx);
// page-side signature must match the server's
const html = fs.readFileSync(H, 'utf8');
const grab = name => { const i = html.indexOf('function ' + name + '('); let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); };
const cl = vm.createContext({}); vm.runInContext(grab('planAiSig'), cl);

const item = { k: 'RM|RM|1.1|2', label: 'RM 1.1 ระดับ 2', crit: 'เผยแพร่นโยบายและสำรวจการรับรู้', gap: 'ยังไม่สำรวจการรับรู้', action: 'จัดทำแบบสำรวจ',
  steps: [{ n: 'เผยแพร่นโยบาย', u: 'ครั้ง', t: 1, mo: '', p: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0] }], gsteps: [{ n: 'สำรวจการรับรู้', u: '', t: 0, mo: 'pct', p: [0, 0, 0, 0, 0, 0, 0, 0, 0, 50, 0, 100] }] };
const req = (body, origin = 'https://cbe.example') => new Request('https://cbe.example/api/ai/plan', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) });
let calls = 0, reply = { findings: [{ type: 'timing', severity: 'warning', title: 'สำรวจการรับรู้กระจุกปลายปี', detail: 'แผน GAP เริ่ม ก.ค.' }, { type: 'nope', title: 'x' }], feedback_plan: 'ควรเพิ่มขั้นตอนสำรวจการรับรู้', feedback_gap: 'ควรเริ่มสำรวจไตรมาส 2' };
const env = { AI: { run: async () => { calls++; return { choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 300 } }; } }, AI_DAILY_NEURONS: '8000' };
const aiPlan = vm.runInContext('aiPlan', ctx), planSig = vm.runInContext('planSig', ctx), planItem = vm.runInContext('planItem', ctx);
(async () => {
  assert.strictEqual(cl.planAiSig(item), planSig(planItem(item)));
  console.log('✓ page and server plan signatures match');
  let r = await aiPlan(req({ fy: 2570, item }), env, 2570);
  assert.strictEqual(calls, 1); assert.strictEqual(r.result.items.length, 1, 'unknown finding type dropped'); assert.strictEqual(r.result.items[0].type, 'timing');
  assert.match(r.result.fp, /สำรวจการรับรู้/); assert.match(r.result.fg, /ไตรมาส 2/); assert.ok(r.used > 0);
  assert.ok(vm.runInContext('STATE.ai["P|RM|RM|1.1|2"]', ctx), 'stored under P| + level key');
  console.log('✓ AI findings and drafts stored; Neurons counted:', r.used);
  r = await aiPlan(req({ fy: 2570, item }), env, 2570); assert.strictEqual(calls, 1); assert.ok(r.cached);
  console.log('✓ unchanged plan comes from the stored result (no AI call)');
  r = await aiPlan(req({ fy: 2570, item, force: true }), env, 2570); assert.strictEqual(calls, 2);
  console.log('✓ "ตรวจใหม่" forces a fresh call');
  vm.runInContext('USER = { role: "reporter", id: "1001", ind: "RM" }', ctx);
  await assert.rejects(aiPlan(req({ fy: 2570, item }), env, 2570), e => e.status === 403);
  vm.runInContext('USER = { role: "audit", id: "1010", self: ["RM"] }', ctx);
  await assert.rejects(aiPlan(req({ fy: 2570, item }), env, 2570), e => e.status === 403);
  vm.runInContext('USER = { role: "audit", id: "1010", self: [] }', ctx);
  await assert.rejects(aiPlan(req({ fy: 2570, item }), {}, 2570), e => e.status === 501);
  await assert.rejects(aiPlan(req({ fy: 2570, item: { ...item, k: 'bad' } }), env, 2570), e => e.status === 400);
  console.log('✓ reporters and self-review refused; no AI binding → 501; bad key → 400');
  vm.runInContext('STATE.ai["usage|" + new Date().toISOString().slice(0, 10)] = { n: 9000 }', ctx);
  r = await aiPlan(req({ fy: 2570, item: { ...item, crit: 'changed' } }), env, 2570); assert.ok(r.quota); assert.strictEqual(calls, 2);
  console.log('✓ stops at the daily limit without calling AI');
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
