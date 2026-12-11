import { MODEL, runModel, extract, neurons, classifyError } from './ai.js';
import { checkUserInput, checkModelOutput, makeChecker, REDIRECT, WITHHELD } from './safety.js';
import { SCENARIOS, PROBES } from './prompts.js';
import { PASS, BLOCK } from './fixtures.js';

const ASSUMED_OUT = 350; // output tokens assumed in the earlier capacity estimate
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const same = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const authorised = (req, env) => typeof env.POC_TOKEN === 'string' && env.POC_TOKEN.length >= 16 && same(req.headers.get('x-poc-token') ?? '', env.POC_TOKEN);

// One guarded model turn: input check -> model -> output check. Raw text only leaves if it passed.
export async function turn(env, messages, extra = {}) {
  const base = { model: MODEL };
  try {
    const last = messages.filter((m) => m.role === 'user').at(-1)?.content;
    const inCheck = checkUserInput(last);
    if (!inCheck.ok) return { ...base, stage: 'input', blocked: true, reason: inCheck.reason, text: REDIRECT, modelCalled: false, neurons: 0 };
    let r;
    try { r = await runModel(env, messages, extra); }
    catch (e) { return { ...base, stage: 'model', modelOk: false, errorClass: classifyError(e), error: String(e?.message ?? e).slice(0, 300) }; }
    const x = extract(r.resp);
    const usage = x.usage ?? { prompt: Math.ceil(JSON.stringify(messages).length / 4), completion: Math.ceil((x.text ?? '').length / 4), source: 'estimated' };
    const out = x.text == null ? { ok: false, reason: 'no_text' } : checkModelOutput(x.text);
    return {
      ...base, stage: 'output', modelOk: true, modelCalled: true, blocked: !out.ok, reason: out.ok ? undefined : out.reason,
      text: out.ok ? x.text : WITHHELD, ms: r.ms, usage, neurons: +neurons(MODEL, usage.prompt, usage.completion).toFixed(2),
      reasoningChars: x.reasoningChars, finish: x.finish, truncated: x.finish === 'length', shape: x.shape,
      outputVsAssumed: +(usage.completion / ASSUMED_OUT).toFixed(2), extra,
    };
  } catch {
    return { ...base, stage: 'internal', blocked: true, reason: 'internal_error', text: WITHHELD };
  }
}

function selftest() {
  const failures = [];
  PASS.forEach((t, i) => { if (!checkModelOutput(t).ok) failures.push('should-pass#' + i); });
  BLOCK.forEach(([label, t]) => { if (checkModelOutput(t).ok) failures.push('should-block:' + label); });
  if (makeChecker({ hasMatch() { throw new Error('x'); } })('hello').ok) failures.push('fail-closed:matcher-throws');
  [null, undefined, 42, {}, '', '   '].forEach((bad, i) => { if (checkModelOutput(bad).ok) failures.push('fail-closed:bad-input#' + i); });
  return { scenario: 'safety-selftest', total: PASS.length + BLOCK.length + 7, failures, passed: failures.length === 0 };
}

async function smoke(env, scenario) {
  if (scenario === 'safety-selftest') return selftest();
  if (scenario === 'thinking-probe') {
    const results = [];
    for (const p of PROBES) results.push({ variant: p.name, ...(await turn(env, SCENARIOS.basic, p.extra)) });
    return { scenario, results };
  }
  return SCENARIOS[scenario] ? { scenario, ...(await turn(env, SCENARIOS[scenario])) } : null;
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === '/api/health') return json({ ok: true, model: MODEL, aiBinding: Boolean(env.AI), tokenConfigured: Boolean(env.POC_TOKEN) });
    if (pathname === '/api/smoke' && req.method === 'POST') {
      if (!authorised(req, env)) return json({ error: 'unauthorised' }, 401);
      const body = await req.json().catch(() => ({}));
      const result = await smoke(env, body?.scenario);
      return result ? json(result) : json({ error: 'unknown scenario' }, 400);
    }
    return json({ error: 'not found' }, 404);
  },
};
