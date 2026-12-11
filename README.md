# OppositeSide proof of concept (not the app)

Two standalone tests. Cost: ₹0. **Never add a payment method, click Upgrade, or buy credits.**

## Setup (Windows, PowerShell)
1. Node.js 22 LTS installed. In this folder: `npm install`
2. `copy .dev.vars.example .dev.vars`, then set `POC_TOKEN` to a long random string. A generator: `[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')`
3. `npx wrangler login` (free Cloudflare account; if anything asks for a card, stop and tell me).
4. `npm test` (11 backend tests, no network).
5. `npm run dev`, open http://localhost:8787

`npm run dev` uses the real Workers AI binding, so calls use your account's 10,000 Neurons/day. Don't deploy for this stage unless you want the 10 ms CPU check (see end).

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
