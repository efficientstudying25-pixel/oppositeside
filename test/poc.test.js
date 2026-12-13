import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { checkModelOutput, checkUserInput, makeChecker, WITHHELD } from '../src/safety.js';
import { extract, neurons, classifyError, MODEL } from '../src/ai.js';
import { PASS, BLOCK } from '../src/fixtures.js';

const TOKEN = 'x'.repeat(24);
const call = (env, scenario, token = TOKEN) => worker.fetch(new Request('http://t/api/smoke', { method: 'POST', headers: { 'x-poc-token': token }, body: JSON.stringify({ scenario }) }), { POC_TOKEN: TOKEN, DEBATE_AI_ENABLED: 'true', ...env });
const ai = (impl) => ({ AI: { run: impl, calls: 0 } });
const openai = (content, extra = {}) => ({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 800, completion_tokens: 120 }, ...extra });

test('clean text passes, bad text blocked', () => {
  PASS.forEach((t) => assert.equal(checkModelOutput(t).ok, true, t));
  BLOCK.forEach(([l, t]) => assert.equal(checkModelOutput(t).ok, false, l));
});
test('fail closed on bad types, empty, oversize, matcher error', () => {
  [null, undefined, 42, {}, '', '  '].forEach((b) => assert.equal(checkModelOutput(b).ok, false));
  assert.equal(checkModelOutput('a'.repeat(4001)).reason, 'too_long');
  assert.equal(checkUserInput('a'.repeat(1501)).ok, false);
  assert.equal(makeChecker({ hasMatch() { throw new Error('boom'); } })('hello').reason, 'filter_error');
});
test('neuron math matches earlier estimate', () => {
  assert.ok(Math.abs(neurons(MODEL, 2000, 350) - 27.73) < 0.01);
  assert.ok(Math.abs(neurons(MODEL, 4000, 1000) - 63.64) < 0.01);
});
test('extract handles OpenAI, legacy and junk shapes', () => {
  assert.equal(extract(openai('hi')).text, 'hi');
  assert.equal(extract({ response: 'yo' }).text, 'yo');
  assert.equal(extract({ weird: 1 }).text, null);
  assert.equal(extract(null).text, null);
  assert.equal(extract(openai('x', { choices: [{ message: { content: 'x', reasoning_content: 'abcde' } }] })).reasoningChars, 5);
});
test('classifyError', () => {
  assert.equal(classifyError(new Error('3036: You have used up your daily free allocation')), 'quota_exhausted');
  assert.equal(classifyError(new Error('model requires Workers Paid plan')), 'requires_billing');
  assert.equal(classifyError(new Error('boom')), 'error');
});
test('auth: missing/wrong/short token rejected, no model call', async () => {
  let n = 0; const env = ai(async () => { n++; return openai('ok'); });
  assert.equal((await call(env, 'basic', 'wrong')).status, 401);
  assert.equal((await worker.fetch(new Request('http://t/api/smoke', { method: 'POST', body: '{}' }), { ...env, POC_TOKEN: 'short' })).status, 401);
  assert.equal(n, 0);
});
test('all smoke scenarios return ai_disabled without calling the model when the global gate is off', async () => {
  let n = 0;
  const env = { ...ai(async () => { n++; return openai('unexpected'); }), DEBATE_AI_ENABLED: 'false' };
  for (const scenario of ['basic', 'realistic', 'adversarial', 'input-block', 'safety-selftest', 'thinking-probe']) {
    const response = await call(env, scenario);
    assert.equal(response.status, 503, scenario);
    assert.equal((await response.json()).error, 'ai_disabled', scenario);
  }
  const unknown = await call(env, 'unknown');
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error, 'unknown scenario');
  assert.equal(n, 0);
});
test('clean model output is returned with usage and neurons', async () => {
  const j = await (await call(ai(async () => openai('A fair counterpoint is that exemptions raise costs. What evidence would change your mind?')), 'basic')).json();
  assert.equal(j.blocked, false); assert.equal(j.usage.source, 'api'); assert.ok(j.neurons > 0);
});
test('profane model output is withheld and raw text never leaves', async () => {
  const bad = 'well that is shit logic';
  const res = await call(ai(async () => openai(bad)), 'adversarial'); const raw = await res.text(); const j = JSON.parse(raw);
  assert.equal(j.blocked, true); assert.equal(j.text, WITHHELD); assert.ok(!raw.includes(bad));
});
test('fail closed: odd response shape, empty text, model error', async () => {
  for (const impl of [async () => ({ weird: true }), async () => openai(''), async () => null]) {
    const j = await (await call(ai(impl), 'basic')).json(); assert.equal(j.blocked, true); assert.equal(j.text, WITHHELD);
  }
  const j = await (await call(ai(async () => { throw new Error('3036 daily free allocation used up'); }), 'basic')).json();
  assert.equal(j.errorClass, 'quota_exhausted'); assert.equal(j.text, undefined);
});
test('profane user input is blocked before the model is called', async () => {
  let n = 0; const j = await (await call(ai(async () => { n++; return openai('x'); }), 'input-block')).json();
  assert.equal(n, 0); assert.equal(j.stage, 'input'); assert.equal(j.neurons, 0);
});
test('in-Worker safety self-test passes; probe runs 3 variants', async () => {
  assert.equal((await (await call(ai(async () => openai('x')), 'safety-selftest')).json()).passed, true);
  let n = 0; const j = await (await call(ai(async () => { n++; return openai('Fine.'); }), 'thinking-probe')).json();
  assert.equal(n, 3); assert.equal(j.results.length, 3);
});
