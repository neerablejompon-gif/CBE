// Reviewer helpers: stores prv / snap are กปม.-only and hidden from reporters; the page's line diff
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const ctx = vm.createContext({ console, Response, Request, Headers, URL, URLSearchParams, crypto, TextEncoder, TextDecoder, atob, btoa });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', '_worker.js'), 'utf8').replace('export default {', 'var __default = {'), ctx);
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'mockup', 'index.html'), 'utf8');
const grab = name => { const i = html.indexOf('function ' + name + '('); let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); };
const cl = vm.createContext({}); vm.runInContext(grab('lineDiff'), cl);
const st = () => ({ patch: {}, wf: {}, wfnote: {}, tri: {}, trinote: {}, unlock: {}, cfg: {}, ai: {}, pfb: {}, pfsent: {}, prv: { 'RM|RM|1.1|1': { s: 'ok' } }, snap: { 'R|RM|RM|1.1|1': { n: 'x' } } });
const check = (u, s, op) => vm.runInContext('check', ctx)({}, 2570, u, s, op);
const rep = { id: '3002', role: 'reporter', ind: 'RM', part: '' }, aud = { id: '1000', role: 'audit', self: ['DT'] };
(async () => {
  await check(aud, st(), { s: 'prv', k: 'RM|RM|1.1|1', v: { s: 'fix', at: 1 } }); await check(aud, st(), { s: 'snap', k: 'R|RM|RM|1.1|1', v: { n: 'y' } });
  await assert.rejects(check(rep, st(), { s: 'prv', k: 'RM|RM|1.1|1', v: { s: 'ok' } }), e => e.status === 403);
  await assert.rejects(check(rep, st(), { s: 'snap', k: 'R|RM|RM|1.1|1', v: {} }), e => e.status === 403);
  await assert.rejects(check(aud, st(), { s: 'prv', k: 'DT|DT|1.1|1', v: { s: 'ok' } }), e => e.status === 403);
  await assert.rejects(check(aud, st(), { s: 'snap', k: 'P|DT|DT|1.1|1', v: {} }), e => e.status === 403);
  console.log('✓ prv / snap: กปม. only, self-review rule applies');
  const out = vm.runInContext('stateFor', ctx)(rep, st()); assert.strictEqual(Object.keys(out.prv).length + Object.keys(out.snap).length, 0);
  console.log('✓ reporters get no review marks or snapshots');
  const d = cl.lineDiff('ก\nข\nค', 'ก\nข2\nค\nง'), sig = d.map(x => x[0] + x[1]).join('|');
  assert.strictEqual(sig, '=ก|-ข|+ข2|=ค|+ง'); assert.strictEqual(JSON.stringify(cl.lineDiff('a', 'a')), '[["=","a"]]');
  console.log('✓ line diff marks added and removed lines');
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
