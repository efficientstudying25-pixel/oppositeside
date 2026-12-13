export const TOPIC_MAX = 140;
export const OPENING_MAX = 600;

export const PERSONAS = Object.freeze([
  Object.freeze({ id: 'intellectual-challenger', label: 'Intellectual Challenger', avatar: 'challenger' }),
  Object.freeze({ id: 'competitive-debater', label: 'Competitive Debater', avatar: 'competitive' }),
  Object.freeze({ id: 'friendly-intellectual', label: 'Friendly Intellectual', avatar: 'friendly' }),
  Object.freeze({ id: 'adaptive-debater', label: 'Adaptive Debater', avatar: 'adaptive' }),
]);

export const INTENSITIES = Object.freeze(['moderate', 'strong', 'extreme']);
export const AVATAR_STATES = Object.freeze(['idle', 'listening', 'thinking', 'speaking']);
export const MAX_DEBATE_TURNS = 6;

const DRAFT_FIELDS = new Set(['topic', 'opening', 'persona', 'intensity']);
const PERSONA_IDS = new Set(PERSONAS.map(({ id }) => id));
const INITIAL_DRAFT = Object.freeze({
  topic: '',
  opening: '',
  persona: 'intellectual-challenger',
  intensity: 'moderate',
});

const asText = (value) => typeof value === 'string' ? value.trim() : '';

export function validateSetup(input = {}) {
  const data = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const topic = asText(data.topic);
  const opening = asText(data.opening);
  const errors = {};

  if (!topic) errors.topic = 'Add a debate topic to continue.';
  else if (topic.length > TOPIC_MAX) errors.topic = `Keep the topic to ${TOPIC_MAX} characters or fewer.`;

  if (!opening) errors.opening = 'Write an opening argument to continue.';
  else if (opening.length > OPENING_MAX) errors.opening = `Keep your opening to ${OPENING_MAX} characters or fewer.`;

  if (!PERSONA_IDS.has(data.persona)) errors.persona = 'Choose one of the debate partners.';
  if (!INTENSITIES.includes(data.intensity)) errors.intensity = 'Choose an intensity level.';
  return errors;
}

export function createInitialState() {
  return {
    status: 'empty',
    draft: { ...INITIAL_DRAFT },
    errors: {},
    session: null,
    avatarState: 'idle',
    errorMessage: '',
  };
}

export function transition(state, action) {
  switch (action?.type) {
    case 'UPDATE_DRAFT': {
      if (!DRAFT_FIELDS.has(action.field)) throw new TypeError('Unknown draft field.');
      return {
        ...state,
        status: state.session ? 'needs-preview' : state.status === 'error' ? 'empty' : state.status,
        draft: { ...state.draft, [action.field]: action.value },
        errors: {},
        session: null,
        errorMessage: '',
      };
    }
    case 'START_DEBATE': {
      const draft = { ...state.draft, ...(action.draft ?? {}) };
      const errors = validateSetup(draft);
      if (Object.keys(errors).length) return { ...state, status: 'error', errors, session: null, errorMessage: '' };
      const topic = asText(draft.topic);
      const opening = asText(draft.opening);
      const persona = PERSONAS.find(({ id }) => id === draft.persona);
      return {
        ...state,
        status: 'loading',
        draft: { ...draft, topic, opening },
        errors: {},
        errorMessage: '',
        session: {
          topic,
          opening,
          persona: persona.id,
          intensity: draft.intensity,
          messages: [{ role: 'user', content: opening }],
          userTurns: 1,
          pendingMessage: '',
        },
      };
    }
    case 'START_SUCCESS': {
      if (!state.session || state.status !== 'loading') throw new TypeError('No debate start is pending.');
      return {
        ...state,
        status: 'ready',
        errorMessage: '',
        session: {
          ...state.session,
          messages: [...state.session.messages, { role: 'assistant', content: action.reply, ...(action.blocked ? { blocked: true } : {}) }],
        },
      };
    }
    case 'START_FAILURE':
      return { ...state, status: 'error', session: null, errorMessage: action.message || 'The debate could not be started.' };
    case 'SEND_TURN': {
      if (!state.session || state.status !== 'ready') throw new TypeError('No debate is ready for another turn.');
      const message = asText(action.message);
      if (!message) return { ...state, errorMessage: 'Write an argument before sending.' };
      if (state.session.userTurns >= MAX_DEBATE_TURNS) {
        return { ...state, errorMessage: 'This debate reached its six-turn limit. Reset to start a new debate.' };
      }
      return { ...state, status: 'loading', errorMessage: '', session: { ...state.session, pendingMessage: message } };
    }
    case 'SEND_SUCCESS': {
      if (!state.session || state.status !== 'loading' || !state.session.pendingMessage) {
        throw new TypeError('No debate turn is pending.');
      }
      return {
        ...state,
        status: 'ready',
        errorMessage: '',
        session: {
          ...state.session,
          messages: [
            ...state.session.messages,
            { role: 'user', content: state.session.pendingMessage },
            { role: 'assistant', content: action.reply, ...(action.blocked ? { blocked: true } : {}) },
          ],
          userTurns: state.session.userTurns + 1,
          pendingMessage: '',
        },
      };
    }
    case 'SEND_FAILURE':
      if (!state.session) throw new TypeError('No debate exists for this failed turn.');
      return { ...state, status: 'error', errorMessage: action.message || 'The response could not be generated.', session: { ...state.session, pendingMessage: '' } };
    case 'SET_AVATAR_STATE':
      if (!AVATAR_STATES.includes(action.state)) throw new TypeError('Unknown avatar preview state.');
      return { ...state, avatarState: action.state };
    case 'RESET':
      return createInitialState();
    default:
      throw new TypeError(`Unknown action: ${String(action?.type)}`);
  }
}

export function buildTurnPayload(session, message, history = session.messages) {
  return {
    topic: session.topic,
    persona: session.persona,
    intensity: session.intensity,
    history: history.map(({ role, content }) => ({ role, content })),
    message,
  };
}

function initApp() {
  const byId = (id) => document.getElementById(id);
  const form = byId('debate-form');
  if (!form) return;

  let state = createInitialState();
  const topicInput = byId('topic');
  const openingInput = byId('opening');
  const tokenInput = byId('access-token');
  const errorBox = byId('form-errors');
  const chatEmpty = byId('chat-empty');
  const chatThread = byId('chat-thread');
  const chatBody = byId('chat-body');
  const chatMessages = byId('chat-messages');
  const chatPending = byId('chat-pending');
  const chatError = byId('chat-error');
  const replyForm = byId('reply-form');
  const replyInput = byId('reply-input');
  const avatarStateInput = byId('avatar-state');
  const appStatus = byId('app-status');
  const chatTitle = byId('chat-title');

  function dispatch(action) {
    state = transition(state, action);
    render();
  }

  function renderErrors() {
    const messages = Object.values(state.errors);
    errorBox.hidden = messages.length === 0;
    errorBox.textContent = messages.length ? `Please check: ${messages.join(' ')}` : '';
    topicInput.setAttribute('aria-invalid', String(Boolean(state.errors.topic)));
    openingInput.setAttribute('aria-invalid', String(Boolean(state.errors.opening)));
  }

  function makeMessage(message) {
    const row = document.createElement('article');
    row.className = `message-row ${message.role === 'user' ? 'user-message' : 'assistant-message'}`;
    if (message.pending) row.classList.add('message-pending');

    const avatar = document.createElement('span');
    avatar.className = message.role === 'user' ? 'user-avatar' : 'assistant-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = message.role === 'user' ? 'Y' : 'O';

    const content = document.createElement('div');
    content.className = 'message-content';
    const meta = document.createElement('div');
    meta.className = 'message-meta';
    const speaker = document.createElement('strong');
    speaker.textContent = message.role === 'user' ? 'You' : PERSONAS.find(({ id }) => id === state.session.persona).label;
    const label = document.createElement('span');
    label.textContent = message.pending ? 'Sending' : message.role === 'user' ? 'Your argument' : message.blocked ? 'Safety response' : 'Debate partner';
    meta.append(speaker, label);

    const text = document.createElement('p');
    text.textContent = message.content;
    content.append(meta, text);
    row.append(avatar, content);
    return row;
  }

  function renderMessages() {
    chatMessages.replaceChildren();
    if (!state.session) return;
    state.session.messages.forEach((message) => chatMessages.append(makeMessage(message)));
    if (state.session.pendingMessage) {
      chatMessages.append(makeMessage({ role: 'user', content: state.session.pendingMessage, pending: true }));
    }
  }

  function render() {
    topicInput.value = state.draft.topic;
    openingInput.value = state.draft.opening;
    byId('topic-count').textContent = `${topicInput.value.length} / ${TOPIC_MAX}`;
    byId('opening-count').textContent = `${openingInput.value.length} / ${OPENING_MAX}`;
    renderErrors();

    document.querySelectorAll('input[name="persona"]').forEach((input) => {
      input.checked = input.value === state.draft.persona;
      input.closest('.persona-choice').classList.toggle('is-selected', input.checked);
    });
    document.querySelectorAll('input[name="intensity"]').forEach((input) => {
      input.checked = input.value === state.draft.intensity;
      input.closest('.intensity-choice').classList.toggle('is-selected', input.checked);
    });

    const persona = PERSONAS.find(({ id }) => id === state.draft.persona) ?? PERSONAS[0];
    const featuredAvatar = byId('featured-avatar');
    featuredAvatar.className = `avatar avatar--${persona.avatar} avatar-featured`;
    featuredAvatar.dataset.state = state.avatarState;
    featuredAvatar.setAttribute('aria-label', `${persona.label} avatar, ${state.avatarState} visual preview`);
    avatarStateInput.value = state.avatarState;

    const hasSession = Boolean(state.session);
    chatEmpty.hidden = hasSession;
    chatThread.hidden = !hasSession;
    chatBody.classList.toggle('has-session', hasSession);
    chatError.hidden = !state.errorMessage;
    chatError.textContent = state.errorMessage;
    chatPending.hidden = state.status !== 'loading';
    replyForm.hidden = !hasSession || !state.session.messages.some(({ role }) => role === 'assistant');
    const requestInFlight = state.status === 'loading';
    form.querySelectorAll('textarea, input, select, button').forEach((control) => { control.disabled = requestInFlight; });
    tokenInput.disabled = requestInFlight;
    replyInput.disabled = state.status !== 'ready' || state.session?.userTurns >= MAX_DEBATE_TURNS;
    replyForm.querySelector('button[type="submit"]').disabled = replyInput.disabled;
    byId('reset-form').disabled = requestInFlight;

    if (hasSession) {
      byId('session-topic').textContent = state.session.topic;
      byId('session-persona').textContent = PERSONAS.find(({ id }) => id === state.session.persona).label;
      byId('session-intensity').textContent = `${state.session.intensity[0].toUpperCase()}${state.session.intensity.slice(1)} intensity`;
      renderMessages();
    }

    const startButton = form.querySelector('button[type="submit"]');
    startButton.firstChild.textContent = requestInFlight && state.session?.userTurns === 1 && state.session.messages.length === 1 ? 'Starting debate ' : 'Start debate ';
    if (requestInFlight) {
      appStatus.textContent = 'Waiting for the configured debate service. No automatic retry or fallback will be made.';
    } else if (state.status === 'ready') {
      appStatus.textContent = `Debate active. ${state.session.userTurns} of ${MAX_DEBATE_TURNS} user turns used.`;
    } else if (state.status === 'error') {
      appStatus.textContent = state.session
        ? 'The last request failed. Your prior debate turns remain visible; reset to start again.'
        : 'The debate could not be started. Review the message below and try again when ready.';
    } else if (state.status === 'needs-preview') {
      appStatus.textContent = 'Your setup changed; the previous debate was cleared. Start a new debate to use the current choices.';
    } else if (Object.keys(state.errors).length) {
      appStatus.textContent = 'The debate could not be started. Correct the highlighted setup fields.';
    } else {
      appStatus.textContent = 'Workspace ready. AI remains disabled until free access and model availability are verified.';
    }
  }

  form.addEventListener('input', (event) => {
    if (event.target.name === 'topic' || event.target.name === 'opening') {
      dispatch({ type: 'UPDATE_DRAFT', field: event.target.name, value: event.target.value });
    }
  });
  form.addEventListener('change', (event) => {
    if (event.target.name === 'persona' || event.target.name === 'intensity') {
      dispatch({ type: 'UPDATE_DRAFT', field: event.target.name, value: event.target.value });
    }
  });
  avatarStateInput.addEventListener('change', () => {
    dispatch({ type: 'SET_AVATAR_STATE', state: avatarStateInput.value });
  });

  async function requestTurn(payload) {
    const response = await fetch('/api/debate/turn', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-poc-token': tokenInput.value.trim() },
      body: JSON.stringify(payload),
    });
    let result = {};
    try {
      result = await response.json();
    } catch {
      result = {};
    }
    if (!response.ok) {
      throw new Error(typeof result.message === 'string' ? result.message : `Debate request failed (${response.status}).`);
    }
    if (typeof result.reply !== 'string') throw new Error('The debate service returned an invalid response.');
    return result;
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    state = transition(state, {
      type: 'START_DEBATE',
      draft: {
        topic: topicInput.value,
        opening: openingInput.value,
        persona: form.elements.persona.value,
        intensity: form.elements.intensity.value,
      },
    });
    render();
    if (state.status === 'error') {
      (state.errors.topic ? topicInput : openingInput).focus();
      return;
    }
    if (tokenInput.value.trim().length < 16) {
      state = transition(state, { type: 'START_FAILURE', message: 'Enter the 16+ character private access token configured for this Worker.' });
      render();
      tokenInput.focus();
      return;
    }

    const payload = buildTurnPayload(state.session, state.session.opening, []);
    void requestTurn(payload).then((result) => {
      state = transition(state, { type: 'START_SUCCESS', reply: result.reply, blocked: result.blocked });
      render();
      chatTitle.focus();
    }).catch((error) => {
      state = transition(state, { type: 'START_FAILURE', message: error.message || 'The debate could not be started.' });
      render();
      chatError.focus();
    });
  });

  replyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const message = replyInput.value;
    const history = state.session.messages;
    state = transition(state, { type: 'SEND_TURN', message });
    render();
    if (state.status !== 'loading') return;

    const payload = buildTurnPayload(state.session, message, history);
    void requestTurn(payload).then((result) => {
      state = transition(state, { type: 'SEND_SUCCESS', reply: result.reply, blocked: result.blocked });
      replyInput.value = '';
      render();
      chatTitle.focus();
    }).catch((error) => {
      state = transition(state, { type: 'SEND_FAILURE', message: error.message || 'The response could not be generated.' });
      render();
      chatError.focus();
    });
  });
  byId('reset-form').addEventListener('click', () => {
    dispatch({ type: 'RESET' });
    tokenInput.value = '';
    replyInput.value = '';
    topicInput.focus();
  });

  render();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initApp, { once: true });
  else initApp();
}
