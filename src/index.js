import { MODEL, runModel, extract, neurons, classifyError } from './ai.js';
import { checkUserInput, checkModelOutput, makeChecker, REDIRECT, WITHHELD } from './safety.js';
import { SCENARIOS, PROBES, DEBATE_PERSONAS, DEBATE_INTENSITIES, buildDebateSystemPrompt } from './prompts.js';
import { PASS, BLOCK } from './fixtures.js';

const ASSUMED_OUT = 350; // output tokens assumed in the earlier capacity estimate
const DEBATE_TOPIC_MAX = 140;
const DEBATE_OPENING_MAX = 600;
const MAX_DEBATE_TURNS = 6;
const MAX_HISTORY_MESSAGES = (MAX_DEBATE_TURNS - 1) * 2;
const MAX_HISTORY_CHARS = 12000;
const MAX_REQUEST_BYTES = 32768;
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const same = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const authorised = (req, env) => typeof env.POC_TOKEN === 'string' && env.POC_TOKEN.length >= 16 && same(req.headers.get('x-poc-token') ?? '', env.POC_TOKEN);
const aiDisabled = () => json({ error: 'ai_disabled', message: 'AI is disabled until free access and model availability are verified.' }, 503);
const knownSmokeScenario = (scenario) => scenario === 'safety-selftest' || scenario === 'thinking-probe' || Object.hasOwn(SCENARIOS, scenario);

async function parseJsonRequest(req) {
  const declaredLength = Number(req.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) return { error: 'request_too_large' };
  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_REQUEST_BYTES) return { error: 'request_too_large' };
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return { error: 'invalid_json' };
  }
}

function validateDebatePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_request' };
  const allowed = new Set(['topic', 'persona', 'intensity', 'history', 'message']);
  if (Object.keys(body).some((key) => !allowed.has(key))) return { error: 'invalid_request' };

  if (typeof body.topic !== 'string' || !body.topic.trim()) return { error: 'invalid_topic' };
  const topic = body.topic.trim();
  if (topic.length > DEBATE_TOPIC_MAX) return { error: 'topic_too_long' };
  const topicCheck = checkUserInput(topic);
  if (!topicCheck.ok) return { error: 'input_blocked', reason: topicCheck.reason };

  if (!Object.hasOwn(DEBATE_PERSONAS, body.persona)) return { error: 'invalid_persona' };
  if (!Object.hasOwn(DEBATE_INTENSITIES, body.intensity)) return { error: 'invalid_intensity' };
  if (!Array.isArray(body.history) || body.history.length > MAX_HISTORY_MESSAGES || body.history.length % 2 !== 0) {
    return { error: 'invalid_history' };
  }

  let historyChars = 0;
  for (let i = 0; i < body.history.length; i++) {
    const item = body.history[i];
    const expectedRole = i % 2 === 0 ? 'user' : 'assistant';
    if (!item || typeof item !== 'object' || Array.isArray(item) || item.role !== expectedRole || typeof item.content !== 'string') {
      return { error: 'invalid_history' };
    }
    if (Object.keys(item).some((key) => key !== 'role' && key !== 'content')) return { error: 'invalid_history' };
    if (i === 0 && item.content.length > DEBATE_OPENING_MAX) return { error: 'opening_too_long' };
    historyChars += item.content.length;
    if (historyChars > MAX_HISTORY_CHARS) return { error: 'history_too_large' };
    const check = item.role === 'user' ? checkUserInput(item.content) : checkModelOutput(item.content);
    if (!check.ok) return { error: item.role === 'user' ? 'input_blocked' : 'unsafe_history', reason: check.reason };
  }

  if (typeof body.message !== 'string' || !body.message.trim()) return { error: 'invalid_message' };
  const message = body.message.trim();
  if (!body.history.length && message.length > DEBATE_OPENING_MAX) return { error: 'opening_too_long' };
  const messageCheck = checkUserInput(message);
  if (!messageCheck.ok) return { error: 'input_blocked', reason: messageCheck.reason };
  const userTurns = body.history.filter(({ role }) => role === 'user').length + 1;
  if (userTurns > MAX_DEBATE_TURNS) return { error: 'turn_limit_reached' };

  return { topic, persona: body.persona, intensity: body.intensity, history: body.history, message, userTurns };
}

function modelFailure(result) {
  const status = result.errorClass === 'requires_billing' ? 402
    : result.errorClass === 'quota_exhausted' || result.errorClass === 'rate_limited' ? 429
      : 502;
  const messages = {
    requires_billing: 'The selected model reports that billing is required. No paid fallback was attempted.',
    quota_exhausted: 'The available AI allocation is exhausted. No retry or paid fallback was attempted.',
    rate_limited: 'The model is rate-limited. No retry or fallback was attempted.',
    error: 'The model request failed. No retry or fallback was attempted.',
  };
  return json({ error: result.errorClass ?? 'model_error', message: messages[result.errorClass] ?? messages.error }, status);
}

async function debateTurn(req, env) {
  if (!authorised(req, env)) return json({ error: 'unauthorised' }, 401);
  if (!req.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    return json({ error: 'unsupported_media_type' }, 415);
  }

  const parsed = await parseJsonRequest(req);
  if (parsed.error === 'request_too_large') return json({ error: parsed.error }, 413);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const payload = validateDebatePayload(parsed.body);
  if (payload.error === 'input_blocked') {
    return json({ error: payload.error, reason: payload.reason, message: REDIRECT }, 422);
  }
  if (payload.error) return json({ error: payload.error, ...(payload.reason ? { reason: payload.reason } : {}) }, 400);
  if (env.DEBATE_AI_ENABLED !== 'true') return aiDisabled();
  if (!env.AI || typeof env.AI.run !== 'function') {
    return json({ error: 'ai_unavailable', message: 'The Workers AI binding is unavailable. No fallback was attempted.' }, 503);
  }

  const conversation = payload.history.map(({ role, content }) => ({ role, content }));
  if (conversation.length) {
    conversation[0] = {
      role: 'user',
      content: `Debate topic: ${payload.topic}\nOpening argument: ${conversation[0].content}`,
    };
  } else {
    conversation.push({ role: 'user', content: `Debate topic: ${payload.topic}\nOpening argument: ${payload.message}` });
  }
  if (payload.history.length) conversation.push({ role: 'user', content: payload.message });

  const messages = [
    { role: 'system', content: buildDebateSystemPrompt(payload.persona, payload.intensity) },
    ...conversation,
  ];
  const result = await turn(env, messages);
  if (result.stage === 'model') return modelFailure(result);
  if (result.stage === 'internal') return json({ error: 'internal_error', message: 'The response could not be safely processed.' }, 500);
  if (result.stage === 'input') {
    return json({ error: 'input_blocked', reason: result.reason, message: REDIRECT }, 422);
  }

  return json({
    ok: true,
    reply: result.text,
    blocked: result.blocked,
    ...(result.reason ? { reason: result.reason } : {}),
    model: result.model,
    usage: result.usage,
    neurons: result.neurons,
    turn: payload.userTurns,
  });
}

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
    if (pathname === '/api/debate/turn') {
      if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      return debateTurn(req, env);
    }
    if (pathname === '/api/smoke' && req.method === 'POST') {
      if (!authorised(req, env)) return json({ error: 'unauthorised' }, 401);
      const body = await req.json().catch(() => ({}));
      if (!knownSmokeScenario(body?.scenario)) return json({ error: 'unknown scenario' }, 400);
      if (env.DEBATE_AI_ENABLED !== 'true') return aiDisabled();
      const result = await smoke(env, body?.scenario);
      return json(result);
    }
    return json({ error: 'not found' }, 404);
  },
};
