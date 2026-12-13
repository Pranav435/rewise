# Rewise

Study out loud in your own language. Tap once, put the phone on the desk, and explain what you are studying in English, Hindi, Bengali, Marathi, Gujarati, Tamil, Telugu or Kannada, mixed with English however you talk. Rewise listens silently. Say "doubt" to park a question. When you stop, you get a report: for each topic, a meter with a named band, what you explained solidly, what you missed, what you got wrong (with the correction), and answers to your doubts. One more tap turns your explanation into an exam-ready answer.

From a report you can also open a short **gap fix** for any missed or wrong point, **practice questions** on only your gaps (multiple choice, true or false, fill in the blank, short or long answers, as you choose), answered and checked in place, a **two-minute audio recap** read aloud by a natural-sounding voice, **share** the report as text, and **check it against your notes**: a photo, a PDF, a web page or a YouTube video's captions. Signed in, past sessions are kept under **Your sessions** and follow the account to other devices; without an account nothing is kept after the visit.

After a report you can also **talk it through**: a spoken conversation with Rewise about that report. It opens with an offer built from the report (the point you missed, or your doubt), then you ask, it answers aloud, and you can cut in at any time, as with a tutor across a desk; what it had not said yet stays on screen to read. It listens for, and answers in, the languages and mix you spoke in that session (another session can be another mix), in your way of talking, using everything it knows about you; it keeps to your class's syllabus but answers any question you ask, and now and then asks you to explain it back in your own words. It carries on while another tab or window is in front. You can type instead, or mute the microphone. The conversation stays with its session on your phone (never on the server), and Rewise learns from what you said in it.

Rewise writes back in the language mix you used. It measures the mix from your session (the speech provider tags every word's language; otherwise the script, a list of common Romanised Hindi words, and Marathi's everyday words to tell it from Hindi in Devanagari), and every correction, doubt answer, gap fix and recap is written in the same languages in about the same proportion. Explain in English only and everything comes back in English; mix Tamil and English half and half and it answers half and half. Hindi is always shown in Roman script, the way Hinglish is typed; Bengali, Marathi, Gujarati, Tamil, Telugu and Kannada are shown in their own scripts, with the English terms in English letters. The exam-ready answer and practice questions stay in English, as an exam would be.

Say "doubt" in any of these languages: the speech recogniser writes it in that language's script ("डाउट", "டவுட்", "ডাউট"), and Rewise parks it either way. A doubt said in your own words parks too: "I don't understand why the moon has phases", "samajh nahi aaya ki parallel mein reciprocal kyun lete hain", "Why is the sky blue? I don't know." Malayalam, Punjabi, Urdu and Odia are not offered: Deepgram recognises them only on their own, not mixed with English inside a sentence.

Rewise learns about the student as they go. After each session it remembers a few short things (for a signed-in student, kept with the account): how they talk (casual or formal, quick or careful, the form of "you" they use), the words they use (the fillers they lean on, their own names and analogies for things, the terms they use for science words), how they explain (examples first, step by step), what they are working towards, the things from their world they use as examples, what they do well, what trips them up, and the words the speech recogniser mishears for them. Gap fixes, doubt answers and the recap use them to sound like the student, in their own words and register, with the notes heard in many sessions leaned on most; practice questions use them to pick examples from their world; the analysis uses only the misheard words, to read the transcript better, and never to change a verdict. A topic studied before shows how it went last time, and a gap fix says so when the same point slipped last time too. Everything is under **What Rewise knows about you**, which also shows how the student usually speaks (their language mix across recent sessions): read each memory, forget it, add your own, forget everything, or switch learning off.

It is an installable progressive web app: a React client and a Hono API on Cloudflare Workers, deployed together. It works offline for the app shell, past reports and the bundled sample report; a session stopped offline is analysed when the network returns. It keeps itself up to date like an installed app: a new version downloads in the background and is switched to when the student leaves the app on its home screen with nothing open or typed, or at the next launch or reload, never in the middle of a session or in front of them, and without ever showing a notice.

## Run it

### With Docker

```sh
docker compose up --build      # then open http://localhost:8787
```

No `.env` and no keys are needed: speech is simulated, reports are examples, and "Continue with Google" says it is not set up. Everything else works, including email accounts (kept in the `rewise-data` volume; `docker compose down -v` deletes them). To turn a feature on, `cp .env.example .env`, replace that feature's `your_..._here` placeholder (placeholders count as not set), and run `docker compose up` again. Real reports in Docker need `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, since there is no `wrangler login` inside the container. `REWISE_PORT` changes the host port. The microphone works at `http://localhost`; a phone needs HTTPS (below).

### With Node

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

Reports are written by a model on your own machine when `LOCAL_LLM_URL` and `LOCAL_LLM_TOKEN` are set, with Cloudflare Workers AI as the backup; otherwise by Workers AI alone.

- **Local model (no daily limit).** Qwen 4 35B-A3B served by [MTPLX](https://github.com/youssofal/MTPLX) on a Mac Studio, reached through a Cloudflare Tunnel and `tools/local-llm-gateway.py` (a bearer secret, only chat completions, at most 6 calls at once). Every call goes there, photos of notes included; structured calls send their JSON Schema as `response_format`, which MTPLX enforces token by token. On the golden evals (2026-12-12) it agreed with 70 of 75 expected verdicts and passed the gate; `gpt-oss-120b` agreed with 67 and failed one source check. A call the machine cannot answer (asleep, offline, busy, or a bad reply) goes to Workers AI instead, and after the machine could not be reached at all it is skipped for a minute. A report is ready within 100 seconds: each call gives the machine only the time that leaves Workers AI room to answer, and a machine that sat on a call for 25 seconds is skipped for a minute too. If time still runs out, the report shows the topics already checked and names the rest as "Not checked yet", with Check again. Any OpenAI-compatible server works; `LOCAL_LLM_MODEL` names its model.
- **Workers AI.** `@cf/openai/gpt-oss-120b`; photos of notes go to `@cf/google/gemma-4-26b-a4b-it`. No key: the Worker uses its `AI` binding, and local runs use your `npx wrangler login`. Free allocation: 10,000 Neurons a day per Cloudflare account, which is about 26 reports (a report measured 377 Neurons on 2026-12-12). `AI_MODEL` picks another text model.

PDFs are turned into text with Workers AI's converter first, either way.

Variables are copied into `.dev.vars` before every build (the local Worker reads the copy inside `dist/`), so set them in `.env` or on the command line of `npm run serve:https` / `npm run build`, not only on `npm run preview`.

## Modes

Each provider is independent. A blank key never blocks anything; that provider runs on a fake.

| Provider | Live when | Otherwise |
|---|---|---|
| Speech-to-text (Deepgram Nova-3 multilingual: English mixed with Hindi, Bengali, Marathi, Gujarati, Tamil, Telugu or Kannada) | `DEEPGRAM_API_KEY` is set | Fake speech replays fixture transcripts on a timer |
| Report analysis (your own machine's model, Workers AI as backup; or Workers AI alone, default `@cf/openai/gpt-oss-120b`) | `LOCAL_LLM_URL` and `LOCAL_LLM_TOKEN` are set, or the Worker has its `AI` binding (always, outside mock builds; locally, also a Cloudflare login, `npx wrangler login`) | Fixture reports for the bundled example, an honest demo report for anything else |
| Recap voice (Piper neural voices, run on the phone) | Always: no key; the phone downloads the voice once | The phone's own voice (speechSynthesis) when the phone cannot run it, Data Saver is on, or the download fails |

The home screen says "Demo mode: speech is simulated" when speech is fake, and "Demo mode: reports are examples" when speech is live but reports are not.

Without a Cloudflare login, local runs (`npm run dev`, `preview`, `serve:https`) still start: `scripts/sync-dev-vars.ts` asks wrangler whether this machine is logged in (`wrangler auth token`, exit code only; a yes is remembered for 12 hours) and, if not, prints a notice and writes `AI_OFFLINE=1` into `.dev.vars`, so nothing connects to Cloudflare and reports run in demo mode. Accounts, sign-in and everything else work as usual. Log in and restart for real reports. `AI_OFFLINE=0 npm run dev` skips the check; builds keep the `AI` binding either way. The bundled sample report works with no keys, no microphone and no network.

## Accounts, profile and syllabus

The first screen asks how to use Rewise: **Continue with Google**, an email and a password (Sign in or Create account), or **Continue without an account**. Without one, nothing is saved: the report lasts until Rewise is closed, earlier reports are cleared at the next launch, and memory is off. The report says so and offers "Sign in to save it"; signing in then keeps that report.

Signed in, the top bar shows the student's picture or initial (their profile) and Settings.

- **Profile**: name, email and how the account signs in; class, board, the language spoken in sessions and school, all optional; which official syllabus Rewise is using; change or add a password; sign out; delete the account (its profile, saved reports and memory, on the server and this phone).
- **Settings**: account, study details (saved on this phone without an account), appearance (Light, Dark or System default), memory and privacy.
- **Boards**: CBSE, CISCE (ICSE and ISC), Cambridge, IB, NIOS, 22 state boards, or another board. **Speaking language**: English and an Indian language mixed (Deepgram `language=multi` with the eight language hints), English, Hindi (their own models), or Bengali, Marathi, Gujarati, Tamil, Telugu or Kannada (`language=multi` expecting that language and English).
- **Syllabus**: with a board and class set, the Worker reads that board's official syllabus documents (`src/server/syllabus/sources.ts`: 123 documents checked on 2026-11-29 for CBSE 6 to 12, CISCE 9 to 12, Cambridge IGCSE and A Level, NIOS, Punjab and WBCHSE), turns each into units and topics with one Workers AI call, and caches the result per board and class for 90 days in D1. Sessions pass the chapters that match what was explained into every prompt. A session never waits for a board's website: on a miss it uses the general guide for the class and reads the syllabus in the background. Boards without readable documents on file (IB, boards that publish only textbooks, scanned or legacy-font PDFs) use the general guide.

Google sign-in stays greyed out ("Not set up yet") until its keys are set (below). Email sign-up needs only the D1 database, which local dev and preview create on their own under `.wrangler/state`. Passwords are stored as PBKDF2-SHA256 hashes (100,000 iterations); sessions are an HttpOnly, SameSite=Lax cookie that lasts 30 days.

## Environment variables

Copy `.env.example` to `.env`. `.env` is git-ignored. `npm run dev` / `preview` copy non-empty values into `.dev.vars` for the local Worker. For a deploy, set them with `npx wrangler secret put <NAME>`.

| Variable | Needed for | Where to get it |
|---|---|---|
| `DEEPGRAM_API_KEY` | Live transcription | https://console.deepgram.com/signup (free signup credit). Use a key with the Member role or higher so the server can mint short-lived browser tokens. |
| `AI_MODEL` | Optional: the Workers AI text model. Default `@cf/openai/gpt-oss-120b` | https://developers.cloudflare.com/workers-ai/models/ |
| `LOCAL_LLM_URL`, `LOCAL_LLM_TOKEN` | Optional: reports from your own machine's model, Workers AI as backup | The HTTPS address of `tools/local-llm-gateway.py` behind a Cloudflare Tunnel, ending in `/v1`, and the secret in its `secret` file. Set both as Wrangler secrets for a deploy |
| `LOCAL_LLM_MODEL` | Optional: the local model's name in requests and logs. Default Qwen 4 35B-A3B (MTPLX) | — |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Optional, for `npm run eval` and `smoke:live` without a wrangler login | A Cloudflare API token with Workers AI access |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional: Continue with Google | Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web application). Authorised redirect URI: `<origin>/api/auth/oauth/google/callback` |
| `FORCE_MOCK` | Tests: set to `1` to force every provider into mock mode | — |

Provider keys never reach the browser: the Worker mints short-lived Deepgram tokens and calls Workers AI itself.

### How the recap is read aloud

The recap is read by an open neural voice ([Piper](https://github.com/rhasspy/piper)) that runs on the phone itself: free, no account or key, and the recap's text never leaves the phone to be spoken.

- **The speech script.** No voice pronounces Romanised Hindi, and the Indian-language voices skip or garble words in Latin letters. So once the recap is written, `/api/recap/speech` rewrites it sentence for sentence entirely in the voice's own script: the Hindi and the English terms in it in Devanagari ("photosynthesis" → "फ़ोटोसिंथेसिस"); for a Tamil recap, its English terms in Tamil script ("resistance" → "ரெசிஸ்டன்ஸ்"), and so on, never translated (one small Workers AI call per paragraph; an English recap skips it). Measured on the Hindi voices: English terms left in Latin letters were understood 54-69% of the time, in Devanagari 96-100%.
- **The voice.** One Piper voice per language (`src/client/audio/piper/voices.ts`): Hindi `hi_IN-priyamvada`, English `en_GB-cori`, and Bengali, Gujarati, Kannada, Malayalam, Marathi, Tamil, Telugu, Urdu and six European languages. Opening a recap starts the download (60-80 MB, once; from Hugging Face at a fixed revision) while the text is still being written; it is kept in Cache Storage, so later recaps start in seconds, offline too. A Web Worker runs it (ONNX Runtime Web and espeak-ng in WebAssembly), so the page and the screen reader stay responsive. It makes one clip per sentence, a few sentences ahead of the one playing, and the highlight follows the clip.
- **The fallback.** While the voice downloads, "Use the phone's voice now" reads the recap at once. When the phone cannot run the voice (older than iOS 16.4 or Chrome 91, no WebAssembly SIMD), Data Saver is on, the download fails or the voice stops mid-recap, the phone's own voice reads the speech script (its best voice for the language first; an iPhone can download an Enhanced Hindi voice in Settings → Accessibility → Spoken Content). Russian and Japanese always use the phone's voice.
- **Licences.** The voice runtime is MIT, plus espeak-ng (GPL-3.0) as its own WebAssembly program; see `src/client/audio/piper/vendor/README.md`. Each voice's training-data licence is listed in `voices.ts`. The Hindi voice's data is CC BY-NC-SA 4.0 (non-commercial use only), so a paid Rewise would need another Hindi voice.

## Test

```sh
npm run check          # typecheck, lint and unit tests: the gate before a commit (about 10 s)
npm run verify         # check, then every end-to-end test on both phones (about 75 s on 10 cores)

npm test               # unit and component tests (Vitest, about 5 s)
npm run test:watch     # Vitest watch mode: reruns the tests a change touches
npm run test:changed   # only the tests related to uncommitted changes
npm run test:e2e       # Playwright: Pixel (Chromium, fake microphone fed from a WAV) and iPhone (WebKit)
npm run test:e2e:quick # Pixel only, for iterating; verify runs both phones
npx playwright test e2e/talk.spec.ts   # one spec (the build first takes about 2 s)
npm run eval           # golden-transcript evals on real Workers AI (wrangler login); prints Neurons used
npm run eval -- --only g01,g03     # a subset
npm run eval -- --llm fake         # free plumbing check
npm run eval -- --llm local        # the local model, over `ssh -O forward -L 18000:127.0.0.1:8000 <machine>` (EVAL_LOCAL_URL to change)
npm run smoke:live     # one real check per provider whose key is present
npm run check:secrets  # after a build: no key value or key variable name in dist/client, .env ignored by git
npm run fixtures:audio # regenerate fixtures/audio/*.wav with macOS `say` (voice Rishi, en-IN)
```

End-to-end tests run every provider in mock mode (`FORCE_MOCK=1` at build time), on half the machine's cores (`E2E_WORKERS` sets the number). A test whose outcome does not depend on the browser engine (an HTTP check, app logic, plumbing) carries the `@one-browser` tag (`ONE_BROWSER` in `e2e/helpers/test.ts`) and runs on Pixel only; anything with a WebKit risk (layout, the back gesture, IndexedDB and reloads, focus, sheets, audio, cookies) runs on both phones. A test with a time budget (capture within 1 s of Start, a doubt counted within 2 s) carries `@timing` (`TIMING`) and runs once every other test has finished, alone, so it measures the app and not the machine's load (`npm run test:e2e:quick` leaves these out). What jsdom can prove belongs in a unit test, not an end-to-end one. On Chromium, if the browser's own fake microphone hangs, a page-level fake microphone (`e2e/helpers/fake-mic.ts`) feeds `fixtures/audio/fixture1.wav` into the app instead. `AC1` and `capture-path` first check that the browser's audio clock advances. If it is frozen they skip and give the reason: no AudioWorklet can run, so nothing about the app can be measured. That happened on the build Mac when Core Audio stopped responding (even `afplay` hung); a restart fixed it, and both tests then passed. The WebKit project retries once because Playwright's WebKit occasionally stalls the Start tap itself; retried passes are reported as flaky.

## Deploy (Cloudflare Workers)

The app has no access code, so anyone with the URL can use it. Per-IP rate limits (Workers rate-limiting bindings in `wrangler.jsonc`) cap what one visitor can spend: 10 requests a minute across the analysis routes (`/api/analyse`, `/api/material`, `/api/material/link`, `/api/resource`, `/api/recap/speech`, `/api/memory/learn`), 30 practice answer checks a minute (`/api/practice/check`, its own limit), 30 Talk it through turns a minute (`/api/tutor`, its own limit), 30 Deepgram tokens a minute, and 20 sign-up, sign-in and Google sign-in starts a minute. A blocked request gets `429 rate_limited`. Mock mode is never limited for the analysis and speech routes. An IPv4 visitor is counted by address; an IPv6 visitor by their /64 network, since any address in it is theirs to use (`src/server/rate-limit.ts`).

Accounts need a D1 database. Create it once and put the id it prints in `wrangler.jsonc` (`d1_databases`, binding `DB`; the tables are created on first use):

```sh
npx wrangler login
npx wrangler d1 create rewise
npx wrangler secret put DEEPGRAM_API_KEY
npx wrangler secret put GOOGLE_CLIENT_ID        # and GOOGLE_CLIENT_SECRET (optional: Google sign-in)
npx wrangler secret put LOCAL_LLM_URL           # and LOCAL_LLM_TOKEN (optional: reports from your own machine)
npm run build && npx wrangler deploy
npm run deploy:dry     # validates the bundle without an account
```

Before a demo, `GET /api/health?deep=1` says whether the Mac Studio's gateway answers (`studio: up`, `down` or `not-configured`, within 3 s) and whether Workers AI is bound.

## Layout

- `src/shared/` contracts: report, session state machine, speech provider, storage, API, LLM seam, config constants
- `src/core/` pure logic: meter and band, doubt detection, evidence check, language mix, memory (merging notes, matching topics)
- `src/client/` React app: `account/` sign-in state, account API and memory sync, `ui/` screens (`ui/account/` sign-in, profile, settings), `session/` reducer, engine and memory, `capture/` microphone and AudioWorklet, `speech/` Deepgram and fake, `audio/` the recap players and `audio/piper/` the on-phone neural voice, `storage/` IndexedDB, `api/` typed client, `pwa/` service worker and install
- `src/server/` Worker: routes, `analysis/` pipeline and prompts, `llm/` chat-completions adapter (Workers AI or a local model), local-first fallback and fake, `link/` guarded web-page and YouTube-caption reader, `accounts/` sign-in, sessions, profiles and synced reports (D1), `syllabus/` official syllabus sources, reader and prompt context
- `evals/` golden transcripts, scorer, runner
- `tools/local-llm-gateway.py` the door between the Worker and a model on your own machine
- `docs/SPEC.md` decisions and contracts, `docs/RUNLOG.md` build log, `docs/HANDOFF.md` screens, demo script, install steps and device checks, `GLOSSARY.md` vocabulary

## Privacy

Audio is streamed to the speech provider to become text and is never stored. Transcripts and notes are sent to Cloudflare Workers AI to write the report; Cloudflare does not use Workers AI content to train models. The recap is spoken on the phone; the only request for it is the voice model's download from Hugging Face (huggingface.co sees the phone's IP address, nothing about the student). Transcripts stay on the phone (IndexedDB) and are never stored by the server. Without an account, reports and memory stay on the phone too and are cleared at the next launch (a reload of the same tab keeps them). With an account, the server (Cloudflare D1) keeps the account (name, email, password hash or the Google account id, picture URL), the study profile, each report (not its transcript) and the memory notes, so they follow the student to other devices; deleting the account deletes all of it. Signing out takes the account's sessions, transcripts, conversations, memory and library off the phone (a family phone is often shared); the account keeps its reports and memory. Memories are also sent along inside the requests that write something for the student (and the one that learns from a session). In Talk it through, each of Rewise's turns sends the conversation so far (the newest 24 turns), the report and the start of the session's transcript to the model; the conversation is kept only on the phone, with its session, and is deleted with it. The learning prompt is told never to note anything private (names, school, contact details, family, health, religion, caste, money, feelings), and the server drops anything that looks like contact details. Apart from accounts and the shared syllabus cache, the server stores nothing, and it logs no transcript text. A pasted link is fetched by the server (http/https only, private addresses refused, 8 s and 2 MB limits) and only its host is logged.
