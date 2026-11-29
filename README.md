# Rewise

Study out loud, in the language you think in. Tap once, put the phone on the desk, and explain what you are studying in any mix of Hindi and English. Rewise listens silently. Say "doubt" to park a question. When you stop, you get a report: for each topic, a meter with a named band, what you explained solidly, what you missed, what you got wrong (with the correction), and answers to your doubts. One more tap turns your explanation into an exam-ready answer.

From a report you can also open a short Hinglish **gap fix** for any missed or wrong point, **practice questions** on only your gaps, a **two-minute audio recap** read aloud by the phone's voice, **share** the report as text, and **check it against your notes**: a photo, a PDF, a web page or a YouTube video's captions. Past sessions stay on the phone under **Your sessions**.

It is an installable progressive web app: a React client and a Hono API on Cloudflare Workers, deployed together. It works offline for the app shell, past reports and the bundled sample report; a session stopped offline is analysed when the network returns.

## Run it

Requirements: Node 22 or newer, npm, macOS or Linux.

```sh
npm install
npx playwright install chromium webkit   # only for end-to-end tests
npm run dev                               # http://localhost:5173, mock mode unless keys are set
```

### On your phone, over HTTPS

The microphone needs HTTPS. Two ways, no account needed:

```sh
npm run serve:https            # builds, then serves https://<this-mac's-LAN-IP>:8787 (self-signed: accept the warning once)
# or a public HTTPS URL through a free Cloudflare quick tunnel (no login):
npm run serve:https & npx cloudflared tunnel --url https://localhost:8787 --no-tls-verify
```

### Real reports

Reports are written by Cloudflare Workers AI (`@cf/openai/gpt-oss-120b`; photos of notes go to `@cf/google/gemma-4-26b-a4b-it`, PDFs are turned into text with Workers AI's converter first). No key: the Worker uses its `AI` binding, and local runs use your `npx wrangler login`. Free allocation: 10,000 Neurons a day per Cloudflare account, which is about 30 to 40 reports (a report measured 230 to 330 Neurons). `AI_MODEL` picks another text model.

Variables are copied into `.dev.vars` before every build (the local Worker reads the copy inside `dist/`), so set them in `.env` or on the command line of `npm run serve:https` / `npm run build`, not only on `npm run preview`.

## Modes

Each provider is independent. A blank key never blocks anything; that provider runs on a fake.

| Provider | Live when | Otherwise |
|---|---|---|
| Speech-to-text (Deepgram Nova-3, Hindi-English code-switching) | `DEEPGRAM_API_KEY` is set | Fake speech replays fixture transcripts on a timer |
| Report analysis (Workers AI, default `@cf/openai/gpt-oss-120b`) | The Worker has its `AI` binding (always, outside mock builds) | Fixture reports |

The home screen says "Demo mode: speech is simulated" when speech is fake. The bundled sample report works with no keys, no microphone and no network.

## Environment variables

Copy `.env.example` to `.env`. `.env` is git-ignored. `npm run dev` / `preview` copy non-empty values into `.dev.vars` for the local Worker. For a deploy, set them with `npx wrangler secret put <NAME>`.

| Variable | Needed for | Where to get it |
|---|---|---|
| `DEEPGRAM_API_KEY` | Live transcription | https://console.deepgram.com/signup (free signup credit). Use a key with the Member role or higher so the server can mint short-lived browser tokens. |
| `AI_MODEL` | Optional: the Workers AI text model. Default `@cf/openai/gpt-oss-120b` | https://developers.cloudflare.com/workers-ai/models/ |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Optional, for `npm run eval` and `smoke:live` without a wrangler login | A Cloudflare API token with Workers AI access |
| `FORCE_MOCK` | Tests: set to `1` to force every provider into mock mode | — |

Provider keys never reach the browser: the Worker mints short-lived Deepgram tokens and calls Workers AI itself.

## Test

```sh
npm run typecheck
npm run lint
npm test               # unit and component tests (Vitest)
npm run test:e2e       # Playwright: Pixel (Chromium, fake microphone fed from a WAV) and iPhone (WebKit)
npm run eval           # golden-transcript evals on real Workers AI (wrangler login); prints Neurons used
npm run eval -- --only g01,g03     # a subset
npm run eval -- --llm fake         # free plumbing check
npm run smoke:live     # one real check per provider whose key is present
npm run check:secrets  # after a build: no key value or key variable name in dist/client, .env ignored by git
npm run fixtures:audio # regenerate fixtures/audio/*.wav with macOS `say` (voice Rishi, en-IN)
```

End-to-end tests run every provider in mock mode (`FORCE_MOCK=1` at build time). On Chromium, if the browser's own fake microphone hangs, a page-level fake microphone (`e2e/helpers/fake-mic.ts`) feeds `fixtures/audio/fixture1.wav` into the app instead. `AC1` and `capture-path` first check that the browser's audio clock advances. If it is frozen they skip and give the reason: no AudioWorklet can run, so nothing about the app can be measured. That happened on the build Mac when Core Audio stopped responding (even `afplay` hung); a restart fixed it, and both tests then passed. The WebKit project retries once because Playwright's WebKit occasionally stalls the Start tap itself; retried passes are reported as flaky.

## Deploy (Cloudflare Workers)

The app has no access code, so anyone with the URL can use it. Per-IP rate limits (Workers rate-limiting bindings in `wrangler.jsonc`) cap what one visitor can spend: 10 requests a minute across the analysis routes (`/api/analyse`, `/api/material`, `/api/material/link`, `/api/resource`) and 30 Deepgram tokens a minute. A blocked request gets `429 rate_limited`. Mock mode is never limited.

```sh
npx wrangler login
npx wrangler secret put DEEPGRAM_API_KEY
npm run build && npx wrangler deploy
npm run deploy:dry     # validates the bundle without an account
```

## Layout

- `src/shared/` contracts: report, session state machine, speech provider, storage, API, LLM seam, config constants
- `src/core/` pure logic: meter and band, doubt detection, evidence check
- `src/client/` React app: `ui/` screens, `session/` reducer and engine, `capture/` microphone and AudioWorklet, `speech/` Deepgram and fake, `storage/` IndexedDB, `api/` typed client, `pwa/` service worker and install
- `src/server/` Worker: routes, `analysis/` pipeline and prompts, `llm/` Workers AI and fake adapters, `link/` guarded web-page and YouTube-caption reader
- `evals/` golden transcripts, scorer, runner
- `docs/SPEC.md` decisions and contracts, `docs/RUNLOG.md` build log, `docs/HANDOFF.md` screens, demo script, install steps and device checks, `GLOSSARY.md` vocabulary

## Privacy

Audio is streamed to the speech provider to become text and is never stored. Transcripts and notes are sent to Cloudflare Workers AI to write the report; Cloudflare does not use Workers AI content to train models. Transcripts and reports live only in the phone's IndexedDB. The server stores nothing and logs no transcript text. A pasted link is fetched by the server (http/https only, private addresses refused, 8 s and 2 MB limits) and only its host is logged.
