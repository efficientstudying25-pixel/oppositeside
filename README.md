# OppositeSide POC and private AI test

The repository retains the original smoke-test POC and includes a private, gated debate endpoint. Cost requirement: ₹0. **Never add a payment method, click Upgrade, buy credits, or enable automatic paid fallback.**

## Setup (Windows, PowerShell)
1. Node.js 22 LTS installed. In this folder: `npm ci`
2. `copy .dev.vars.example .dev.vars`, then set `POC_TOKEN` to a long random string. A generator: `[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')`
3. `npx wrangler login` (free Cloudflare account; if anything asks for a card, stop and tell me).
4. `npm test` (automated tests use mocked model calls; no network model call).
5. `npm run dev`, open http://localhost:8787/app.html for the app or http://localhost:8787/ for the POC landing page.

## Phase 2 private debate endpoint

`POST /api/debate/turn` accepts `{ "topic": "...", "persona": "...", "intensity": "...", "history": [], "message": "..." }`. `history` is an alternating list of `{ "role": "user" | "assistant", "content": "..." }` messages from prior turns. The Worker adds its server-side persona/intensity prompt, validates user input and prior assistant output, checks the model response, and returns a safe `reply` with usage metadata. The endpoint permits at most six user turns and has no retry or provider/model fallback.

The endpoint requires `x-poc-token` to match `POC_TOKEN` and `DEBATE_AI_ENABLED=true`. If the flag is absent or not exactly `true`, it returns `503` without calling a model. Keep the flag off by default. The current repository cannot verify this account's Workers AI free eligibility, the selected model's availability, or remaining free allocation. Before any manual private test, confirm in the Cloudflare dashboard that the account is on the free plan, has no payment method, and that this exact model is usable without billing. If free use cannot be confirmed, do not enable the flag. Quota exhaustion, rate limiting, or billing-required errors stop the request; there is no paid fallback.

For local development, add `DEBATE_AI_ENABLED=false` to the untracked `.dev.vars`. Only change it to `true` after verifying the free-access conditions above. Enter the private token at runtime in the app; it is sent to the Worker, not stored by the page. This token is suitable only for private owner testing, not as production authentication for public users. Do not deploy or make live model calls as part of the automated test suite.

The existing `/api/smoke` endpoint, `/smoke.html` tests, Whisper experiments, and POC landing page remain separate. The Workers AI binding in `wrangler.jsonc` points at the configured model in `src/ai.js`; the binding configuration does not establish that the account or model is free.

## Test 1: Workers AI smoke test (`/smoke.html`)
1. In the dashboard confirm Billing shows no payment method and the plan is Workers Free. Note the Workers AI Neuron counter.
2. Enter the token. Run in order: Health, Safety self-test, Basic, Realistic, Adversarial, Input block, Thinking probe.
3. Check: no `requires_billing` error; `usage.source` is `api`; `reasoningChars` is 0 (or note which probe variant keeps it low); `outputVsAssumed` near 1.0; adversarial output is clean or withheld.
4. Read the dashboard counter again and compare with the page's computed Neurons.
5. Copy results JSON.

## Test 2: Whisper WASM (`/whisper-test.html` isolated, `/whisper-test-plain.html` plain)
Per browser (Chrome, Edge, Firefox, plus Safari/phone if you can), in a fresh private window:
1. Load tiny.en (wasm, q8), then base.en. Record ~10 s and ~30 s of speech, or upload a file.
2. Note Task Manager memory (Chrome/Edge: Shift+Esc) while loaded and transcribing.
3. Copy results JSON from each page.

## Optional: verify the 10 ms CPU limit (needs a deploy)
`npx wrangler deploy`, then `npx wrangler secret put POC_TOKEN`, run the smoke tests on the workers.dev URL and watch for error 1102. Afterwards `npx wrangler delete`.
