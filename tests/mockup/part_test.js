// SCM (SM/CM) and KMIM (KM/IM) are sent per part: one part's submission does not lock the other
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = vm.createContext({ console, Response, Request, URL, URLSearchParams, crypto, TextEncoder, TextDecoder, atob, btoa });
vm.runInContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'mockup', '_worker.js'), 'utf8').replace('export default {', 'var __default = {'), ctx);
vm.runInContext("bkk = () => new Date('2026-12-23T03:00:00Z');", ctx); // inside the FY 2570 quarter-1 round
const sm = { id: '1003', role: 'reporter', ind: 'SCM', part: 'SM' }, cm = { id: '1002', role: 'reporter', ind: 'SCM', part: 'CM' }, dt = { id: '1001', role: 'reporter', ind: 'DT', part: '' };
const aud = { id: '1010', role: 'audit', self: ['DT'] };
const st = wf => ({ patch: {}, wf, wfnote: {}, tri: {}, trinote: {}, unlock: {}, cfg: {}, ai: {} });
const check = (u, s, op) => vm.runInContext('check', ctx)({}, 2570, u, s, op);
const p = k => ({ s: 'patch', k, v: { narrative: 'x' } });
(async () => {
  await check(sm, st({}), { s: 'wf', k: 'SCM|SM', v: 'submitted' }); await check(sm, st({}), { s: 'wfnote', k: 'SCM|SM:sent', v: 'x' });
  await assert.rejects(check(sm, st({}), { s: 'wf', k: 'SCM', v: 'submitted' }), e => e.status === 403);
  await assert.rejects(check(sm, st({}), { s: 'wf', k: 'SCM|CM', v: 'submitted' }), e => e.status === 403);
  console.log('✓ SM reporter submits SCM|SM only (not SCM or SCM|CM)');
  const s1 = st({ 'SCM|SM': 'submitted' });
  await assert.rejects(check(sm, s1, p('SCM|SM|1.1|1')), e => e.status === 409); await check(cm, s1, p('SCM|CM|1.1|1'));
  console.log('✓ SM submitted: SM locked, CM still editable');
  await check(dt, st({}), { s: 'wf', k: 'DT', v: 'submitted' }); await assert.rejects(check(dt, st({ DT: 'submitted' }), p('DT|DT|1.1|1')), e => e.status === 409);
  console.log('✓ single-part indicators unchanged (key DT)');
  await check(aud, s1, { s: 'wf', k: 'SCM|SM', v: 'approved' }); await check(aud, s1, { s: 'wfnote', k: 'SCM|SM', v: 'x' });
  await assert.rejects(check({ ...aud, self: ['SCM'] }, s1, { s: 'wf', k: 'SCM|SM', v: 'approved' }), e => e.status === 403);
  console.log('✓ กปม. sets part status; self-review block still applies to part keys');
  const audSM = { ...aud, self: ['SCM|SM'] }, s2 = st({ 'SCM|SM': 'submitted', 'SCM|CM': 'submitted' });
  await check(audSM, s2, { s: 'wf', k: 'SCM|CM', v: 'approved' }); await check(audSM, s2, { s: 'tri', k: 'R1|SCM|CM|1.1|1', v: 'confirm' }); await check(audSM, s2, { s: 'pfb', k: 'SCM|CM|1.1|1', v: { p: 'x', at: 1 } });
  await assert.rejects(check(audSM, s2, { s: 'wf', k: 'SCM|SM', v: 'approved' }), e => e.status === 403);
  await assert.rejects(check(audSM, s2, { s: 'tri', k: 'R1|SCM|SM|1.1|1', v: 'confirm' }), e => e.status === 403);
  await assert.rejects(check(audSM, s2, { s: 'wfnote', k: 'SCM', v: 'x' }), e => e.status === 403);
  console.log('✓ reviewer who reports SM reviews CM (status, findings, plan feedback) but not SM; whole-SCM keys stay blocked');
  assert.strictEqual(vm.runInContext('wfInd', ctx)(st({ 'KMIM|KM': 'approved', 'KMIM|IM': 'submitted' }), 'KMIM'), 'submitted');
  assert.strictEqual(vm.runInContext('wfInd', ctx)(st({ 'KMIM|KM': 'approved', 'KMIM|IM': 'approved' }), 'KMIM'), 'approved');
  assert.strictEqual(vm.runInContext('wfOf', ctx)(st({ KMIM: 'draft' }), 'KMIM', 'KM'), 'draft');
  console.log('✓ indicator summary: any part waiting → submitted, all approved → approved');
  // SM sub-item target scores (SCM|SM|3.1|3.1.1|self) are stored like a sub-issue target score
  const kid = { s: 'patch', k: 'SCM|SM|3.1|3.1.1|self', v: 3 };
  await check(sm, st({}), kid); await assert.rejects(check(cm, st({}), kid), e => e.status === 403); await assert.rejects(check(sm, st({ 'SCM|SM': 'submitted' }), kid), e => e.status === 409);
  await assert.rejects(check(aud, st({}), kid), e => e.status === 403);
  console.log('✓ SM sub-item target score: SM reporter only, locked once SM is submitted');
  const selfOf = vm.runInContext('selfOf', ctx), P = { 'SCM|SM|3.1|3.1.1|self': 3, 'SCM|SM|3.1|3.1.2|self': 2, 'SCM|SM|3.1|3.1.3|self': 3, 'SCM|SM|3.1|self': 4, 'SCM|SM|1.1|self': 3 };
  assert.ok(Math.abs(selfOf(2570, P, 'SCM', 'SM', '3.1') - 8 / 3) < 1e-9); assert.strictEqual(selfOf(2570, P, 'SCM', 'SM', '1.1'), 3);
  assert.strictEqual(selfOf(2570, { 'SCM|SM|3.2|3.2.1|self': 2 }, 'SCM', 'SM', '3.2'), undefined); assert.strictEqual(selfOf(2570, { 'SCM|SM|3.2|self': 2.5 }, 'SCM', 'SM', '3.2'), 2.5);
  console.log('✓ summary-sheet score: sub-items weighted when all filled, partial left alone, earlier whole score kept');
  // plan windows closed for everyone, opened for CM only (cfg "parts")
  const closed = { patch: {}, wf: {}, wfnote: {}, tri: {}, trinote: {}, unlock: {}, ai: {}, cfg: { plan: { open: false }, gap: { open: false }, parts: { CM: { plan: true, gap: true } } } };
  const planOp = k => ({ s: 'patch', k, v: { cs: [{ n: 'x', p: [1] }], gs: [{ n: 'g', p: [0, 1] }] } }); // steps the unit added and GAP steps (no form read needed)
  await check(cm, closed, planOp('SCM|CM|1.1|1'));
  await assert.rejects(check(sm, closed, planOp('SCM|SM|1.1|1')), e => e.status === 409);
  console.log('✓ plan entry opened for CM only: CM saves plans and GAP plans, SM still refused');
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
