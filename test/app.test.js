import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  AVATAR_STATES,
  INTENSITIES,
  MAX_DEBATE_TURNS,
  OPENING_MAX,
  PERSONAS,
  TOPIC_MAX,
  buildTurnPayload,
  createInitialState,
  transition,
  validateSetup,
} from '../public/app.js';

const validDraft = {
  topic: 'Should cities ban private cars downtown?',
  opening: 'I support a ban because it can make city streets safer.',
  persona: 'friendly-intellectual',
  intensity: 'strong',
};

test('static asset routing keeps the app and POC landing page at their intended paths', async () => {
  const [wranglerConfig, appPage, pocPage] = await Promise.all([
    readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
  ]);
  assert.match(wranglerConfig, /"assets"\s*:\s*\{\s*"directory"\s*:\s*"\.\/public"/);
  assert.match(appPage, /<a class="brand" href="\.\/app\.html"/);
  assert.match(appPage, /<a class="poc-link" href="\.\/"/);
  assert.match(pocPage, /<title>OppositeSide proof of concept<\/title>/);
});

test('initial state is empty and has usable defaults', () => {
  assert.deepEqual(createInitialState(), {
    status: 'empty',
    draft: {
      topic: '',
      opening: '',
      persona: 'intellectual-challenger',
      intensity: 'moderate',
    },
    errors: {},
    session: null,
    avatarState: 'idle',
    errorMessage: '',
  });
});

test('validation requires a topic and an opening argument', () => {
  assert.deepEqual(validateSetup(), {
    topic: 'Add a debate topic to continue.',
    opening: 'Write an opening argument to continue.',
    persona: 'Choose one of the debate partners.',
    intensity: 'Choose an intensity level.',
  });
  assert.deepEqual(validateSetup(validDraft), {});
});

test('validation returns errors for null and non-object input', () => {
  const errors = {
    topic: 'Add a debate topic to continue.',
    opening: 'Write an opening argument to continue.',
    persona: 'Choose one of the debate partners.',
    intensity: 'Choose an intensity level.',
  };
  for (const input of [null, 42, 'invalid', true, [], () => {}]) {
    assert.deepEqual(validateSetup(input), errors);
  }
});

test('validation accepts maximum lengths and rejects overlong text', () => {
  assert.deepEqual(validateSetup({
    ...validDraft,
    topic: 't'.repeat(TOPIC_MAX),
    opening: 'o'.repeat(OPENING_MAX),
  }), {});
  assert.equal(validateSetup({ ...validDraft, topic: 't'.repeat(TOPIC_MAX + 1) }).topic, `Keep the topic to ${TOPIC_MAX} characters or fewer.`);
  assert.equal(validateSetup({ ...validDraft, opening: 'o'.repeat(OPENING_MAX + 1) }).opening, `Keep your opening to ${OPENING_MAX} characters or fewer.`);
});

test('validation rejects unknown persona and intensity values', () => {
  const errors = validateSetup({ ...validDraft, persona: 'unknown', intensity: 'unlimited' });
  assert.equal(errors.persona, 'Choose one of the debate partners.');
  assert.equal(errors.intensity, 'Choose an intensity level.');
  assert.deepEqual(PERSONAS.map(({ id }) => id), [
    'intellectual-challenger',
    'competitive-debater',
    'friendly-intellectual',
    'adaptive-debater',
  ]);
  assert.deepEqual(INTENSITIES, ['moderate', 'strong', 'extreme']);
});

test('draft updates return new state without mutating their input', () => {
  const initial = createInitialState();
  const next = transition(initial, { type: 'UPDATE_DRAFT', field: 'topic', value: 'A new topic' });
  assert.equal(initial.draft.topic, '');
  assert.equal(next.draft.topic, 'A new topic');
  assert.notEqual(next, initial);
  assert.throws(() => transition(next, { type: 'UPDATE_DRAFT', field: 'unknown', value: 'x' }), TypeError);
});

test('changing any setup field clears the previous preview until it is previewed again', () => {
  const pending = transition(createInitialState(), { type: 'START_DEBATE', draft: validDraft });
  const started = transition(pending, { type: 'START_SUCCESS', reply: 'A counterargument.' });
  const changes = [
    ['topic', 'A different topic'],
    ['opening', 'A different opening'],
    ['persona', 'adaptive-debater'],
    ['intensity', 'extreme'],
  ];

  for (const [field, value] of changes) {
    const changed = transition(started, { type: 'UPDATE_DRAFT', field, value });
    assert.equal(changed.status, 'needs-preview', field);
    assert.equal(changed.session, null, field);
    assert.equal(changed.draft[field], value, field);

    const refreshed = transition(changed, { type: 'START_DEBATE' });
    assert.equal(refreshed.status, 'loading', field);
    assert.equal(refreshed.session[field], value, field);
  }
});

test('invalid debate setup reports errors and does not create a session', () => {
  const next = transition(createInitialState(), { type: 'START_DEBATE' });
  assert.equal(next.status, 'error');
  assert.equal(next.session, null);
  assert.ok(next.errors.topic);
  assert.ok(next.errors.opening);
});

test('starting a debate stores the trimmed setup without inventing a response', () => {
  const next = transition(createInitialState(), {
    type: 'START_DEBATE',
    draft: { ...validDraft, topic: ` ${validDraft.topic} `, opening: ` ${validDraft.opening} ` },
  });
  assert.equal(next.status, 'loading');
  assert.deepEqual(next.session, {
    topic: validDraft.topic,
    opening: validDraft.opening,
    persona: 'friendly-intellectual',
    intensity: 'strong',
    messages: [{ role: 'user', content: validDraft.opening }],
    userTurns: 1,
    pendingMessage: '',
  });
  assert.deepEqual(next.errors, {});
  assert.equal(next.session.messages.some(({ role }) => role === 'assistant'), false);
});

test('real response and subsequent turns preserve contextual history', () => {
  const pending = transition(createInitialState(), { type: 'START_DEBATE', draft: validDraft });
  const started = transition(pending, { type: 'START_SUCCESS', reply: 'Exemptions may complicate enforcement.' });
  const payload = buildTurnPayload(started.session, 'How should exemptions work?');
  assert.deepEqual(payload, {
    topic: validDraft.topic,
    persona: validDraft.persona,
    intensity: validDraft.intensity,
    history: [
      { role: 'user', content: validDraft.opening },
      { role: 'assistant', content: 'Exemptions may complicate enforcement.' },
    ],
    message: 'How should exemptions work?',
  });

  const sending = transition(started, { type: 'SEND_TURN', message: payload.message });
  assert.equal(sending.status, 'loading');
  assert.equal(sending.session.pendingMessage, payload.message);
  const completed = transition(sending, { type: 'SEND_SUCCESS', reply: 'Set clear eligibility rules and review them.' });
  assert.equal(completed.status, 'ready');
  assert.equal(completed.session.userTurns, 2);
  assert.deepEqual(completed.session.messages.slice(-2), [
    { role: 'user', content: payload.message },
    { role: 'assistant', content: 'Set clear eligibility rules and review them.' },
  ]);
});

test('debate failures stay explicit and never append a fabricated reply', () => {
  const pending = transition(createInitialState(), { type: 'START_DEBATE', draft: validDraft });
  const failed = transition(pending, { type: 'START_FAILURE', message: 'AI is disabled.' });
  assert.equal(failed.status, 'error');
  assert.equal(failed.session, null);
  assert.equal(failed.errorMessage, 'AI is disabled.');

  const started = transition(pending, { type: 'START_SUCCESS', reply: 'A real response.' });
  const sending = transition(started, { type: 'SEND_TURN', message: 'A follow-up.' });
  const sendFailed = transition(sending, { type: 'SEND_FAILURE', message: 'Quota exhausted.' });
  assert.equal(sendFailed.status, 'error');
  assert.equal(sendFailed.errorMessage, 'Quota exhausted.');
  assert.equal(sendFailed.session.messages.some(({ content }) => content === 'Quota exhausted.'), false);
});

test('the client limits a debate to six user turns', () => {
  assert.equal(MAX_DEBATE_TURNS, 6);
  const ready = {
    ...transition(createInitialState(), { type: 'START_DEBATE', draft: validDraft }),
    status: 'ready',
  };
  ready.session.messages.push({ role: 'assistant', content: 'Initial response.' });
  ready.session.userTurns = MAX_DEBATE_TURNS;
  const capped = transition(ready, { type: 'SEND_TURN', message: 'One more argument.' });
  assert.equal(capped.status, 'ready');
  assert.equal(capped.session.pendingMessage, '');
  assert.match(capped.errorMessage, /six-turn limit/);
});

test('avatar preview supports all states and rejects unknown values', () => {
  assert.deepEqual(AVATAR_STATES, ['idle', 'listening', 'thinking', 'speaking']);
  const next = transition(createInitialState(), { type: 'SET_AVATAR_STATE', state: 'thinking' });
  assert.equal(next.avatarState, 'thinking');
  assert.throws(() => transition(next, { type: 'SET_AVATAR_STATE', state: 'generating' }), TypeError);
});

test('reset clears the draft, session, errors, and avatar preview', () => {
  const started = transition(createInitialState(), { type: 'START_DEBATE', draft: validDraft });
  const next = transition({ ...started, avatarState: 'speaking' }, { type: 'RESET' });
  assert.deepEqual(next, createInitialState());
});
