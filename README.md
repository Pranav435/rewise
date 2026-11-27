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

### Real reports on your Claude subscription (no API key)

```sh
npm run bridge                 # terminal 1: local bridge to Claude Code (`claude -p`, Opus 5.5) on 127.0.0.1:8790
CLAUDE_BRIDGE_URL=http://127.0.0.1:8790 npm run serve:https   # terminal 2 (or put CLAUDE_BRIDGE_URL in .env)
```

The bridge runs only on this computer and uses your Claude Code login. A deployed Worker cannot reach it; a deploy needs `ANTHROPIC_API_KEY`.

Variables are copied into `.dev.vars` before every build (the local Worker reads the copy inside `dist/`), so set them in `.env` or on the command line of `npm run serve:https` / `npm run build`, not only on `npm run preview`.

## Modes

Each provider is independent. A blank key never blocks anything; that provider runs on a fake.

| Provider | Live when | Otherwise |
|---|---|---|
| Speech-to-text (Deepgram Nova-3, Hindi-English code-switching) | `DEEPGRAM_API_KEY` is set | Fake speech replays fixture transcripts on a timer |
| Report analysis (Claude Opus 5.5) | `ANTHROPIC_API_KEY` is set, or the local bridge is running and `CLAUDE_BRIDGE_URL` is set | Fixture reports |

The home screen says "Demo mode: speech is simulated" when speech is fake. The bundled sample report works with no keys, no microphone and no network.

## Environment variables

Copy `.env.example` to `.env`. `.env` is git-ignored. `npm run dev` / `preview` copy non-empty values into `.dev.vars` for the local Worker. For a deploy, set them with `npx wrangler secret put <NAME>`.

| Variable | Needed for | Where to get it |
|---|---|---|
| `DEEPGRAM_API_KEY` | Live transcription | https://console.deepgram.com/signup (free signup credit). Use a key with the Member role or higher so the server can mint short-lived browser tokens. |
| `ANTHROPIC_API_KEY` | Live report analysis from the Worker | https://platform.claude.com/settings/keys (paid) |
| `CLAUDE_BRIDGE_URL` | Report analysis through the local Claude Code bridge | `http://127.0.0.1:8790` while `npm run bridge` runs |
| `FORCE_MOCK` | Tests: set to `1` to force every provider into mock mode | — |

Provider keys never reach the browser: the Worker mints short-lived Deepgram tokens and calls Claude itself.

## Test

```sh
npm run typecheck
npm run lint
npm test               # unit and component tests (Vitest)
npm run test:e2e       # Playwright: Pixel (Chromium, fake microphone fed from a WAV) and iPhone (WebKit)
npm run eval           # golden-transcript evals of the analysis prompts (real Claude: API key, else Claude Code CLI)
npm run eval -- --only g01,g03     # a subset
npm run eval -- --llm fake         # free plumbing check
npm run smoke:live     # one real check per provider whose key is present
npm run check:secrets  # after a build: no key value or key variable name in dist/client, .env ignored by git
npm run fixtures:audio # regenerate fixtures/audio/*.wav with macOS `say` (voice Rishi, en-IN)
```

End-to-end tests run every provider in mock mode (`FORCE_MOCK=1` at build time). On Chromium, if the browser's own fake microphone hangs, a page-level fake microphone (`e2e/helpers/fake-mic.ts`) feeds `fixtures/audio/fixture1.wav` into the app instead. `AC1` and `capture-path` first check that the browser's audio clock advances. If it is frozen they skip and give the reason: no AudioWorklet can run, so nothing about the app can be measured. That happened on the build Mac, where Core Audio had stopped responding (even `afplay` hung); `sudo killall coreaudiod` or a restart fixes it. The WebKit project retries once because Playwright's WebKit occasionally stalls the Start tap itself; retried passes are reported as flaky.

## Deploy (Cloudflare Workers)

Before a public deploy, add per-IP rate limiting (a Workers rate-limiting binding on `/api/*`): this build is deliberately open (no access code, no rate limits) as decided at kickoff, so anyone with the URL could spend your API credit.

```sh
npx wrangler login
npx wrangler secret put DEEPGRAM_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
npm run build && npx wrangler deploy
npm run deploy:dry     # validates the bundle without an account
```

## Layout

- `src/shared/` contracts: report, session state machine, speech provider, storage, API, LLM seam, config constants
- `src/core/` pure logic: meter and band, doubt detection, evidence check
- `src/client/` React app: `ui/` screens, `session/` reducer and engine, `capture/` microphone and AudioWorklet, `speech/` Deepgram and fake, `storage/` IndexedDB, `api/` typed client, `pwa/` service worker and install
- `src/server/` Worker: routes, `analysis/` pipeline and prompts, `llm/` Anthropic, bridge and fake adapters, `link/` guarded web-page and YouTube-caption reader
- `src/node/`, `scripts/bridge.ts` Claude Code CLI adapter and local bridge
- `evals/` golden transcripts, scorer, runner
- `docs/SPEC.md` decisions and contracts, `docs/RUNLOG.md` build log, `docs/HANDOFF.md` screens, demo script, install steps and device checks, `GLOSSARY.md` vocabulary

## Privacy

Audio is streamed to the speech provider to become text and is never stored. Transcripts and reports live only in the phone's IndexedDB. The server stores nothing and logs no transcript text. A pasted link is fetched by the server (http/https only, private addresses refused, 8 s and 2 MB limits) and only its host is logged.
