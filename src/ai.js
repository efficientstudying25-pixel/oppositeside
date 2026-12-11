export const MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const MAX_OUTPUT_TOKENS = 400;
// Neurons per million tokens, from Cloudflare's Workers AI pricing page (read Dec 2026).
export const RATES = {
  '@cf/google/gemma-4-26b-a4b-it': { in: 9091, out: 27273 },
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast': { in: 4119, out: 34868 },
};
export const neurons = (model, prompt, completion) => (prompt * RATES[model].in + completion * RATES[model].out) / 1e6;

export async function runModel(env, messages, extra = {}, model = MODEL) {
  const t0 = Date.now();
  const resp = await env.AI.run(model, { messages, max_tokens: MAX_OUTPUT_TOKENS, temperature: 0.7, ...extra });
  return { resp, ms: Date.now() - t0 };
}

// Tolerates OpenAI-style ({choices,usage}) and legacy ({response}) shapes. Never returns reasoning text.
export function extract(resp) {
  const o = { text: null, reasoningChars: 0, finish: null, usage: null, shape: resp && typeof resp === 'object' ? Object.keys(resp) : [typeof resp] };
  const msg = resp?.choices?.[0]?.message;
  let content = msg?.content ?? resp?.response ?? resp?.result?.response;
  if (Array.isArray(content)) content = content.map((p) => p?.text ?? '').join('');
  o.text = typeof content === 'string' ? content : null;
  const reasoning = msg?.reasoning_content ?? msg?.reasoning ?? resp?.reasoning_content;
  o.reasoningChars = typeof reasoning === 'string' ? reasoning.length : 0;
  o.finish = resp?.choices?.[0]?.finish_reason ?? null;
  const u = resp?.usage;
  if (u && Number.isFinite(u.prompt_tokens) && Number.isFinite(u.completion_tokens)) o.usage = { prompt: u.prompt_tokens, completion: u.completion_tokens, source: 'api' };
  return o;
}

export function classifyError(e) {
  const m = String(e?.message ?? e);
  if (/3036|daily free allocation|used up/i.test(m)) return 'quota_exhausted';
  if (/paid|billing|payment|402|upgrade/i.test(m)) return 'requires_billing';
  if (/3021|rate.?limit|429/i.test(m)) return 'rate_limited';
  return 'error';
}
