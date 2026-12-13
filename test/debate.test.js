import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { MODEL } from '../src/ai.js';
import { DEBATE_INTENSITIES, DEBATE_PERSONAS, buildDebateSystemPrompt } from '../src/prompts.js';
import { REDIRECT, WITHHELD } from '../src/safety.js';

const TOKEN = 'private-test-token-123456';
const validPayload = {
  topic: 'Should cities ban private cars downtown?',
  persona: 'intellectual-challenger',
  intensity: 'moderate',
  history: [],
  message: 'I support a ban because it can make city streets safer.',
};
const openai = (content) => ({
  choices: [{ message: { content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 800, completion_tokens: 120 },
});

function makeEnv(impl = async () => openai('A useful counterargument.')) {
  const calls = [];
  return {
    calls,
    env: {
      POC_TOKEN: TOKEN,
      DEBATE_AI_ENABLED: 'true',
      AI: {
        run: async (model, options) => {
          calls.push({ model, options });
          return impl(model, options);
        },
      },
    },
  };
}

function request(body, { token = TOKEN, method = 'POST' } = {}) {
  return new Request('https://example.test/api/debate/turn', {
    method,
    headers: {
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      ...(token ? { 'x-poc-token': token } : {}),
    },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
}

test('system prompt covers every persona and intensity without embedding topic input', () => {
  assert.deepEqual(Object.keys(DEBATE_PERSONAS), [
    'intellectual-challenger',
    'competitive-debater',
    'friendly-intellectual',
    'adaptive-debater',
  ]);
  assert.deepEqual(Object.keys(DEBATE_INTENSITIES), ['moderate', 'strong', 'extreme']);
  for (const persona of Object.keys(DEBATE_PERSONAS)) {
    for (const intensity of Object.keys(DEBATE_INTENSITIES)) {
      const prompt = buildDebateSystemPrompt(persona, intensity);
      assert.match(prompt, /challenge ideas, never people/i);
      assert.match(prompt, /Maximum 120 words/);
    }
  }
  assert.throws(() => buildDebateSystemPrompt('unknown', 'moderate'), TypeError);
});

test('the AI route is disabled by default and makes no model call', async () => {
  let calls = 0;
  const response = await worker.fetch(request(validPayload), {
    POC_TOKEN: TOKEN,
    AI: { run: async () => { calls++; return openai('unexpected'); } },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'ai_disabled');
  assert.equal(calls, 0);
});

test('debate request validation and authorization still run while AI is disabled', async () => {
  let calls = 0;
  const env = {
    POC_TOKEN: TOKEN,
    AI: { run: async () => { calls++; return openai('unexpected'); } },
  };
  const invalid = await worker.fetch(request({ ...validPayload, persona: 'unknown' }), env);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'invalid_persona');

  const unauthorized = await worker.fetch(request(validPayload, { token: 'wrong-token' }), env);
  assert.equal(unauthorized.status, 401);
  assert.equal((await unauthorized.json()).error, 'unauthorised');
  assert.equal(calls, 0);
});

test('authorization and method checks reject requests before calling the model', async () => {
  const { env, calls } = makeEnv();
  assert.equal((await worker.fetch(request(validPayload, { token: 'wrong-token' }), env)).status, 401);
  assert.equal((await worker.fetch(request(undefined, { method: 'GET' }), env)).status, 405);
  assert.equal(calls.length, 0);
});

test('first turn builds the selected persona prompt and returns the guarded model reply', async () => {
  const { env, calls } = makeEnv(async () => openai('Exemptions may complicate enforcement. What evidence would change your mind?'));
  const response = await worker.fetch(request(validPayload), env);
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.ok, true);
  assert.equal(result.reply, 'Exemptions may complicate enforcement. What evidence would change your mind?');
  assert.equal(result.turn, 1);
  assert.equal(result.model, MODEL);
  assert.equal(result.blocked, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, MODEL);
  assert.equal(calls[0].options.max_tokens, 400);
  assert.match(calls[0].options.messages[0].content, /Intellectual Challenger/);
  assert.match(calls[0].options.messages[0].content, /measured, exploratory disagreement/);
  assert.deepEqual(calls[0].options.messages.slice(1), [{
    role: 'user',
    content: `Debate topic: ${validPayload.topic}\nOpening argument: ${validPayload.message}`,
  }]);
});

test('subsequent requests include the checked conversation history in order', async () => {
  const { env, calls } = makeEnv();
  const payload = {
    ...validPayload,
    persona: 'friendly-intellectual',
    intensity: 'strong',
    history: [
      { role: 'user', content: validPayload.message },
      { role: 'assistant', content: 'Exemptions may complicate enforcement.' },
    ],
    message: 'Could eligibility rules address that concern?',
  };
  const response = await worker.fetch(request(payload), env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0].options.messages.slice(1), [
    { role: 'user', content: `Debate topic: ${payload.topic}\nOpening argument: ${validPayload.message}` },
    { role: 'assistant', content: 'Exemptions may complicate enforcement.' },
    { role: 'user', content: 'Could eligibility rules address that concern?' },
  ]);
});

test('unsafe input and invalid history are rejected before the model call', async () => {
  const { env, calls } = makeEnv();
  const unsafe = await worker.fetch(request({ ...validPayload, message: 'This whole debate is shit and so are you.' }), env);
  assert.equal(unsafe.status, 422);
  const unsafeResult = await unsafe.json();
  assert.equal(unsafeResult.message, REDIRECT);
  assert.equal(unsafeResult.error, 'input_blocked');

  const malformed = await worker.fetch(request({
    ...validPayload,
    history: [{ role: 'assistant', content: 'I should not be first.' }],
  }), env);
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, 'invalid_history');
  assert.equal(calls.length, 0);
});

test('opening argument is bounded to the app limit', async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(request({ ...validPayload, message: 'a'.repeat(601) }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'opening_too_long');
  assert.equal(calls.length, 0);
});

test('unsafe model output is withheld from the API response', async () => {
  const unsafeText = 'You are an idiot.';
  const { env } = makeEnv(async () => openai(unsafeText));
  const response = await worker.fetch(request(validPayload), env);
  const raw = await response.text();
  const result = JSON.parse(raw);
  assert.equal(response.status, 200);
  assert.equal(result.blocked, true);
  assert.equal(result.reply, WITHHELD);
  assert.equal(raw.includes(unsafeText), false);
});

test('allocation and billing errors stop without retries or paid fallback', async () => {
  for (const [error, status, code] of [
    ['3036 daily free allocation used up', 429, 'quota_exhausted'],
    ['model requires Workers Paid billing', 402, 'requires_billing'],
  ]) {
    let calls = 0;
    const { env } = makeEnv(async () => {
      calls++;
      throw new Error(error);
    });
    const response = await worker.fetch(request(validPayload), env);
    const result = await response.json();
    assert.equal(response.status, status);
    assert.equal(result.error, code);
    assert.match(result.message, /no .*fallback|No .*fallback/i);
    assert.equal(calls, 1);
  }
});

test('sixth user turn is allowed, oversized history and request bodies are rejected', async () => {
  const history = [];
  for (let i = 0; i < 5; i++) {
    history.push({ role: 'user', content: `Argument ${i + 1}.` });
    history.push({ role: 'assistant', content: `Response ${i + 1}.` });
  }
  const { env, calls } = makeEnv();
  const sixth = await worker.fetch(request({ ...validPayload, history, message: 'Argument six.' }), env);
  assert.equal(sixth.status, 200);
  assert.equal((await sixth.json()).turn, 6);
  assert.equal(calls.length, 1);

  const tooMuchHistory = await worker.fetch(request({
    ...validPayload,
    history: [...history, { role: 'user', content: 'Seventh argument.' }, { role: 'assistant', content: 'Response.' }],
  }), env);
  assert.equal(tooMuchHistory.status, 400);

  const oversized = await worker.fetch(request(`${' '.repeat(33000)}`, { token: TOKEN }), env);
  assert.equal(oversized.status, 413);
  assert.equal(calls.length, 1);
});
