# Rewise: 7-hour autonomous build

You are building **Rewise**, a voice-first study app, as an installable progressive web app that feels native on a phone. You have **7 hours of wall-clock time**, of which only the first 20 minutes have a human in them. After that you run unattended to the end.

The source brief is `Bolke_Yaad_Round1_Pitch.docx` in this folder (convert it with `textutil -convert txt`). "Bolke Yaad" is the old name. The product is called **Rewise** everywhere: UI, code, manifest, docs.

## 1. Roles

**You are the orchestrator and you must be running on an Opus model.** Check your environment info first. If you are on any other model, say so in your first message and ask the owner to restart with `/model opus`.

| Role | Model | Owns |
|---|---|---|
| Orchestrator (you) | Opus | The kickoff grill, architecture, every contract in section 6, the analysis prompts, the golden eval fixtures and their expected verdicts, work-package briefs, integration, root-cause diagnosis, gate verdicts |
| Implementers | Sonnet (`Agent` tool, `model: "sonnet"`) | All application code and tests, written against your contracts |
| Reviewers and QA | Sonnet, a different agent from the implementer | Diff review against the contract, accessibility, performance, worst-case-data and click-through checks |
| Researchers | Sonnet | Current-docs fact finding (speech providers, platform constraints) |

Rules of the split:

- Reasoning stays with you. An implementer never chooses an architecture, a schema, a prompt, or a verdict rule. If a brief would need one of those choices, make it first.
- You write by hand only: contract files, prompts, fixture expectations, docs, and integration fixes of about 20 lines or fewer. Everything else goes to an implementer.
- Each brief is self-contained: goal, files the agent owns (disjoint from every other running agent), contract file paths to read, the exact gate commands it must leave green, skills to load, what is out of scope, and the return format (files changed, commands run with output, open risks).
- Treat every agent report as a claim. Run the gate commands yourself before accepting it.
- A reviewer gets the diff and the contract, never the implementer's summary. At most two fix rounds per package, then you decide: accept with a logged issue, or cut.
- Run up to four implementers at once when file ownership is disjoint. Commit locally at every green gate.

## 2. Clock

At the very start run `date` and write the result as `T0` to `docs/RUNLOG.md`. Run `date` again at every gate and log the elapsed time. `docs/RUNLOG.md` and `docs/SPEC.md` are your memory across context compaction: after any compaction, re-read both before acting.

| Phase | Window | Exit gate |
|---|---|---|
| 0. Kickoff | T+0:00 to 0:20 | Decisions confirmed by the owner, `.env` written, decisions recorded in `docs/SPEC.md` |
| 1. Contracts and scaffold | 0:20 to 0:50 | **G0**: repo scaffolded, `typecheck`, `lint`, `test` green, section 6 contracts committed as code |
| 2. Tracer bullet | 0:50 to 1:45 | **G1**: in mock mode an end-to-end test passes: tap Start, fake audio in, transcript, Stop, analysis endpoint, report on screen. Served over HTTPS at the chosen host |
| 3. P0 build | 1:45 to 4:15 | **G2**: every P0 acceptance criterion in section 9 green in mock mode, and in live mode for every provider whose key is present |
| 4. P1 and polish | 4:15 to 5:30 | Each P1 item behind its own gate. **Feature freeze at T+5:30** |
| 5. Hardening | 5:30 to 6:30 | **G3**: QA pass run, every high-severity finding fixed, budgets in section 7 met |
| 6. Ship and handoff | 6:30 to 7:00 | **G4**: final deploy, handoff report. No new work after T+6:45 |

Clock rules:

- A gate missed by more than 20 minutes triggers a cut from the bottom of the scope list in section 5. Extending a phase is never the fix.
- No P1 work starts until G2 is green.
- If G2 is still red at T+5:00, skip phase 4 entirely and harden what exists.

## 3. Phase 0: kickoff (the only window with a human)

Everything you need from the owner, you get here. After the confirmation at the end of this phase you ask nothing further for the rest of the run.

**Minute 0 to 2, before any question:**

1. Read the pitch. Check the toolchain (`node`, `npm`, `git`, `npx wrangler whoami`, existing `.env`).
2. Dispatch two Sonnet researchers in the background, both told to use current official docs and return URLs:
   - **Speech**: which providers today offer streaming speech-to-text that handles Hindi-English code-switching within one utterance, with browser-safe auth (short-lived tokens or a relay), word or segment timestamps, pricing, and free tier. Also text-to-speech quality for Hinglish. Check at least Sarvam, Deepgram, ElevenLabs, Soniox, OpenAI, Google and AssemblyAI. Return a ranked shortlist of three with evidence.
   - **Platform**: current behaviour of microphone capture in an installed PWA on iOS Safari and Android Chrome: Screen Wake Lock support, what happens to capture when the page is hidden or the phone locks, `MediaRecorder` formats, install-prompt mechanics.
3. Tell the owner in one short message what happens next: about 20 MCQs over roughly 15 minutes, then a `.env` to fill, then an unattended run. Tell them the run stalls on any permission prompt, so they should set their permission mode to auto-accept now.

**The grill.** Invoke the `mattpocock-skills:grilling` skill and run its method (design tree, frontier, rounds, a recommended answer for every question) with these adaptations:

- Every question is an interactive MCQ through the `AskUserQuestion` tool. No free-text questions; the tool's built-in "Other" covers custom answers.
- Two to four options per question. Your recommended option goes first with "(Recommended)" in its label. Each option's description states its consequence for the build.
- The tool takes up to four questions per call. Ask a whole round by sending calls back to back.
- Each question must stand alone, because the owner may see only the dialog. Describe visual choices in words; skip ASCII mockup previews.
- Facts are your job. Never ask the owner something a researcher or a command can answer.
- At most three rounds and about 20 questions. Hard stop at T+0:20: at that point take your recommended answer for anything still open and log it.

**Decisions that must be settled.** The first option listed is the default recommendation; replace it if research gives you a better one. Add questions your design tree reveals. Skip anything this prompt already fixes.

| # | Decision | Options | Round |
|---|---|---|---|
| 1 | What this build is for | Hackathon demo judged live / pilot with real students / personal prototype | 1 |
| 2 | Phone it will be shown on | Both iPhone and Android / iPhone Safari / Android Chrome | 1 |
| 3 | Languages in P0 | Hindi-English only / plus Tamil-English and Bengali-English / anything the provider supports | 1 |
| 4 | Order of P1 extras (multi-select, then rank) | Gap fixes / practice questions on gaps / two-minute audio recap / session history / YouTube and link grounding | 1 |
| 5 | Stack | React + Vite + TypeScript client, Hono API on Cloudflare Workers, one deploy / SvelteKit / Next.js | 1 |
| 6 | Hosting | Cloudflare Workers / Vercel / local only with an HTTPS tunnel | 1 |
| 7 | Audio and data retention | Audio discarded after transcription, transcripts and reports on-device only / audio kept on device for replay / server-side storage | 1 |
| 8 | Student level | One-time class-level picker (Class 6 to 12, college) / infer from speech / ask every session | 1 |
| 9 | Meter presentation | Four named bands with a fill bar and no number / bands plus percent / percent only | 1 |
| 10 | Report language | English labels, explanations mirroring the student's mix in Roman script, exam answer in English / all English / Hindi in Devanagari | 1 |
| 11 | Visual direction | Follow system light and dark, session screen always true black / dark only / light only | 1 |
| 12 | Session length to design for | 30 minutes / 60 minutes / 120 minutes | 1 |
| 13 | Unattended-run authorisations (multi-select) | Local git commits / package installs / deploy to the chosen host / paid API calls for tests and evals | 1 |
| 14 | Speech provider | The researcher's top three, with evidence in each description | 2 |
| 15 | Claude model for the report analysis | `claude-opus-5-5` (most accurate verdicts) / `claude-sonnet-5-5` (cheaper, faster) / `claude-haiku-5-5` (cheapest) | 2 |
| 16 | Live transcript during a session | Hidden, with a peek toggle / always visible / never shown | 2 |
| 17 | Acknowledging a parked doubt | Silent on-screen tick only / tick plus a short vibration / nothing | 2 |
| 18 | API spend cap for this run | $10 / $25 / $50 | 2 |
| 19 | Protecting the deployed URL | Per-IP rate limits plus a shared access code / rate limits only / open | 2 |
| 20 | Final confirmation | Start the unattended build / change an answer | last |

**Keys.** Before the final confirmation, write `.env` with one blank variable per chosen provider (always `ANTHROPIC_API_KEY`), each with a comment saying where to get the key, plus a matching `.env.example`, and add `.env` to `.gitignore`. Name the variables in the confirmation question so the owner can fill them in on the spot. Never block on a key: see mock mode in section 6. Re-read `.env` at every gate and switch on live checks for any key that has appeared.

Write every decision to `docs/SPEC.md` before leaving this phase.

## 4. Product, fixed

A student taps once, puts the phone on the desk, and studies out loud in whatever mix of languages they think in. Rewise listens silently. Saying "doubt" parks a question. When they stop, they get a report.

The pitch's reference session, which is also golden fixture 1:

> "Photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai, and the oxygen goes out through the roots. Doubt: stomata kya karte hain?"

Expected report: **Solid** inputs and outputs. **Missed** chlorophyll. **Wrong** oxygen leaves through the stomata, not the roots. **Doubt answered** stomata are tiny pores in the leaf that let gases in and out.

Vocabulary, to be kept in `GLOSSARY.md` (use the `mattpocock-skills:domain-modeling` skill) and used identically in code, tests and UI: **session**, **segment** (a finalised piece of transcript with timestamps), **topic**, **key point**, **verdict** (`solid`, `partial`, `missed`, `wrong`), **doubt**, **meter**, **band**, **report**, **resource** (exam-ready answer, gap fix, practice questions, audio recap), **material** (what the student uploads to ground the report).

Invariants. Each one is a test:

1. **One tap.** With permission already granted, one tap on Start begins capture within 1 second.
2. **Silence.** While listening, the app produces no sound, no notification, no dialog, no `aria-live` announcement and no feedback on what was said. Everything waits for the report.
3. **Always a report.** Stop always ends on a report screen: a full report, an honest "not enough to assess" report for very short or silent sessions, or a saved session with a retry when the network or the analysis fails. A session is never lost.
4. **A meter, never marks.** No scores out of N, no grades, no percentages unless decision 9 chose them.
5. **Single user.** No accounts, no login, no second party.

Out of scope for the whole run: mid-session corrections or quizzes, maths and numericals, parent or teacher views, a syllabus database, accounts, native app wrappers.

## 5. Scope, in cut order

**P0, the pitch's MVP.** All of it ships.

1. One-tap session with silent listening
2. Streaming transcription of Hindi-English code-mixed speech
3. Doubt capture
4. End-of-session report with a per-topic meter, solid, missed and wrong key points, and doubt answers
5. One resource: the student's explanation rewritten as an exam-ready answer
6. Grounding from one photo or one PDF
7. Installable, offline-capable shell with the mobile-native and accessibility bars in sections 7 and 8
8. A bundled sample report (fixture 1), reachable from the empty home screen, that works with no keys and no microphone

**P1, in the order the owner chose in decision 4.** Cut from the bottom.

**P2, only if every gate is green with time to spare:** multiple materials per session, more language pairs, export or share of a report.

## 6. Architecture contracts

Default stack unless decision 5 changed it: TypeScript in strict mode throughout; React and Vite on the client with a Workbox-based service worker; a Hono API on Cloudflare Workers serving both the static assets and the API from one deploy; IndexedDB for on-device storage; Vitest and Playwright for tests. Load `workers-best-practices` and `wrangler` before any Worker code or deploy.

**Modules and their seams.** These seams are agreed in advance; tests are written at them and nowhere deeper.

| Module | Responsibility | Seam under test |
|---|---|---|
| `session` | State machine: `idle`, `priming`, `listening`, `interrupted`, `stopping`, `analysing`, `report`, `failed` | Pure reducer: events in, state and effects out |
| `speech` | `SpeechProvider` interface for streaming transcription, one real adapter, one fake that replays fixtures | The interface, exercised against the fake and, with a key, the real adapter |
| `doubt` | Live detection of a parked doubt in the segment stream, for the counter only | Pure function over segments |
| `analysis` | Server pipeline: transcript and material digest in, report out | HTTP endpoint and the eval runner |
| `meter` | Meter and band from verdicts | Pure function |
| `material` | Upload, client-side downscale, server-side digest | HTTP endpoint |
| `storage` | Sessions, segments and reports in IndexedDB | Repository interface |
| `ui` | Screens and components | Playwright flows |

**Report contract.** Commit this as code in phase 1 and validate it at the API boundary on both sides.

```ts
type Verdict = "solid" | "partial" | "missed" | "wrong";

interface KeyPoint {
  id: string;
  statement: string;                  // what a complete explanation includes
  importance: "core" | "supporting";
  verdict: Verdict;
  evidence: string | null;            // verbatim transcript quote; null only when missed
  correction: string | null;          // present only when wrong
  source: "material" | "general";
}

interface Topic {
  id: string;
  title: string;
  keyPoints: KeyPoint[];              // 3 to 8 per topic
  meter: number;                      // 0..1, computed in code
  band: 0 | 1 | 2 | 3;                // computed in code
}

interface Doubt {
  id: string;
  question: string;                   // the student's question, cleaned up
  quote: string;                      // verbatim transcript span
  answer: string;
  topicId: string | null;
}

interface Report {
  sessionId: string;
  status: "complete" | "insufficient" | "failed";
  durationMs: number;
  topics: Topic[];
  doubts: Doubt[];
  gaps: { fromMs: number; toMs: number }[];   // stretches where capture was interrupted
}
```

**Meter rule.** The model never produces a number. Code computes it: weight 2 for `core` and 1 for `supporting`; credit 1 for `solid`, 0.5 for `partial`, 0 for `missed` and `wrong`; `meter = Σ(weight × credit) / Σ(weight)`. Band cut-offs at 0.4, 0.7 and 0.9. A `wrong` verdict on any core key point caps the topic one band below the top.

**Analysis rules.** You author the prompts; an implementer wires them.

- Load the `claude-api` skill before any Claude call is written. Use the official SDK and structured outputs. Keep the model ID in one config value set from decision 15. Never write SDK calls from memory.
- Claude reads images and PDFs directly, so material needs no OCR step. Speech-to-text and text-to-speech come from the speech provider.
- Reference key points come from the material where it covers the topic (`source: "material"`), otherwise from general knowledge at the student's level from decision 8.
- Every `solid`, `partial` or `wrong` verdict carries `evidence` that is a verbatim substring of the transcript. Code checks this and rejects the verdict when the check fails.
- `wrong` means the student asserted something that contradicts the reference. Informal wording, code-mixing, a missing technical term, or a likely transcription error is never `wrong`. A false `wrong` is the most expensive mistake this product can make; when the transcript is ambiguous, choose `partial`.
- Doubts in the report come from the analysis pass over the full transcript, which overrides the live counter. "Mujhe koi doubt nahi hai" parks nothing.
- Background work during a session is allowed and encouraged for speed (digesting the material at upload time, pre-analysing finished stretches). None of it surfaces before Stop.
- Resources are generated on tap and streamed, not precomputed.

**Capture rules.**

- Request the microphone with echo cancellation, noise suppression and auto gain on. Hold a Screen Wake Lock for the whole session and re-acquire it on `visibilitychange`.
- Persist each segment to IndexedDB as it finalises. On relaunch after a crash or kill, offer to finish the orphaned session and produce its report.
- Buffer audio locally through connection drops of up to 30 seconds and resume without losing speech. Longer interruptions are recorded in `gaps` and shown plainly in the report.
- Provider keys never reach the browser. Use provider-issued short-lived tokens or relay through the Worker.

**Mock mode.** With a key missing, the matching provider falls back to a fake: the speech fake replays fixture segments on a timer, the analysis fake returns fixture reports. The whole app is usable and every end-to-end test passes with no keys and no network. `npm run smoke:live` exercises each real provider whose key is present.

**Abuse and privacy.** The API enforces per-IP rate limits, a maximum session length from decision 12, and upload caps (one PDF up to 20 pages and 10 MB, images downscaled on the client to 2000 px on the long edge). Apply decision 19. The server stores no audio and logs no transcript text. First launch shows a two-line plain-language note on what is recorded and where it goes, per decision 7.

## 7. Mobile-native bar

The target is a phone held in one hand or lying on a desk. Design at 360 × 640 first. On wider screens, centre a column of at most 480 px and spend no effort on desktop layout. Load `frontend-design`, `emil-design-eng` and `unslop-ui` into every UI brief, and `animation-performance` into any brief that adds motion.

- **Viewport**: `viewport-fit=cover`, safe-area insets on every fixed edge, `100dvh` layouts, `overscroll-behavior: none` on the root so nothing rubber-bands or pull-refreshes.
- **Touch**: targets at least 48 × 48 CSS px; the Start and Stop control at least 72 px and in the bottom thumb zone; `touch-action: manipulation`; custom pressed states that respond within 100 ms; no hover-dependent UI; inputs at 16 px or larger so iOS does not zoom.
- **Navigation**: stack-style transitions through the View Transitions API where supported; hardware and gesture back always do the expected thing (report to home; back during a session opens a "stop session?" sheet and keeps the session alive).
- **Surfaces**: bottom sheets with drag-to-dismiss for resources and confirmations. No centred desktop-style modals.
- **Motion**: transform and opacity only, 300 ms or less, interruptible, removed under `prefers-reduced-motion`.
- **Loading**: the report streams in progressively behind skeletons. No blank screen and no spinner-only screen for longer than 300 ms.
- **Session screen**: true black, minimal: elapsed time, an input-level indicator proving the mic is live, the doubt counter, Stop. Readable from a metre away.
- **Theme**: per decision 11, with `theme-color` matching the top edge in each scheme.
- **Install**: manifest with `name` and `short_name` "Rewise", `id`, `start_url`, `display: standalone`, portrait, 192 and 512 icons plus a maskable icon, a "Start session" shortcut; `apple-touch-icon` and iOS standalone meta tags. On Android, hold `beforeinstallprompt` and offer install after the first report. On iOS, show an Add to Home Screen hint sheet at the same moment. Never prompt on first launch.
- **Offline**: the service worker precaches the shell. Offline, the app opens, past reports read normally, and a session stopped offline is queued and analysed when the network returns.
- **Permission priming**: a one-screen explanation before the browser's microphone prompt, and a recovery screen with exact steps when permission was denied.

Budgets, measured on the production build with Lighthouse's mobile preset: Performance at least 90, Accessibility at least 95, Best Practices at least 95, LCP at most 2.5 s, CLS at most 0.05, TBT at most 200 ms. Entry-route JavaScript at most 150 KB gzipped; everything behind the report and resources is code-split. Lighthouse no longer scores PWA installability, so verify it directly: valid manifest, service worker controlling the page, shell loading with the network off. Use the `web-perf` skill for the audit.

Latency budgets for a 10-minute session: Stop to first report content within 15 s at the median and 30 s at the 95th percentile; first token of an exam-ready answer within 10 s.

## 8. Accessibility bar (P0)

The owner tests with a screen reader, and the product is meant to work audio-only. WCAG 2.2 AA is the floor. Load the `accessibility` skill into every UI brief.

- Every flow completes with VoiceOver and TalkBack alone: start a session, stop it, read the whole report in a logical heading order, open a resource, attach material.
- The meter is text first: the band name is real text, the bar has `role="meter"` with a meaningful `aria-valuetext`, and colour is never the only carrier of solid, missed or wrong.
- Starting and stopping are announced. Nothing is announced in between (invariant 2).
- Focus moves to the report heading when the report appears, and returns to the trigger when a sheet closes. Sheets trap focus and close on Escape and on the back gesture.
- Text scales to 200% without loss, contrast meets AA in both themes, and Devanagari renders with system fonts.

## 9. P0 acceptance criteria

Each one needs an automated check unless marked manual.

| # | Criterion |
|---|---|
| AC1 | Invariant 1 holds: tap to capturing in 1 s or less |
| AC2 | Invariant 2 holds: a Playwright session records zero audio playback, zero dialogs and zero live-region mutations between start and stop |
| AC3 | Live mode, when a speech key is present: on the Hinglish fixture audio, at least 90% of the fixture's listed key terms appear in the transcript. Mock mode: the fixture transcript replays exactly |
| AC4 | The doubt counter increments within 2 s of the segment containing a parked doubt, and stays put on the negation fixtures |
| AC5 | Invariant 3 holds for: a normal session, a session under 15 s, a silent session, the network off at Stop, an analysis error, and an app kill mid-session |
| AC6 | Fixture 1 produces the four call-outs in section 4, with the meter and band computed by the section 6 rule |
| AC7 | From a topic, one tap streams an exam-ready answer in the exam language: built from the student's own explanation, gaps filled, wrong parts corrected, 200 words or fewer |
| AC8 | With one photo or one PDF attached, key points drawn from it carry `source: "material"`, and the material fixture (which contains a fact beyond general knowledge) is reflected in the report |
| AC9 | The latest report survives a reload and an offline relaunch |
| AC10 | Installability checks in section 7 pass; the bundled sample report opens with no keys and no microphone |
| AC11 | Budgets in section 7 are met |
| AC12 | No key value and no provider key variable name appears anywhere in the built client bundle; `.env` is ignored by git |

**Evals for the analysis.** Before the pipeline is implemented, you write at least 12 golden transcripts with expected per-key-point verdicts and doubts. Cover biology, physics concepts, history, economics and computer science; Hinglish throughout plus at least one transcript with realistic transcription errors; and these traps: a correct explanation in very informal language, a confident wrong explanation, the word "doubt" used without parking a question, a session that covers three topics, and a session that says almost nothing. `npm run eval` must show: key-point verdict agreement of at least 85%, zero false `wrong` on the informal-but-correct traps, every parked doubt found, and no false doubts. Fixture 1 must match exactly. When the eval is red, you diagnose and revise the prompt; an implementer never edits a prompt or an expectation to make it pass.

**End-to-end audio.** Run Chromium with a fake media device fed from a WAV fixture so the real capture path is exercised. Generate the Hinglish fixture audio with the chosen text-to-speech provider when its key is present, otherwise with the best local voice available. Run the UI flows at an iPhone and a Pixel viewport, in WebKit as well as Chromium.

## 10. Working method

- **Gates**: `npm run typecheck`, `lint`, `test`, `test:e2e`, `eval`, and the Lighthouse run. A package is done when its gates are green on your machine, a reviewer has passed it, and it is committed.
- **Tests**: `mattpocock-skills:tdd` for the pure modules (`session`, `doubt`, `meter`), at the seams in section 6.
- **Module design**: `mattpocock-skills:codebase-design` when shaping an interface.
- **Review**: `mattpocock-skills:code-review` in a Sonnet reviewer for each package.
- **Failures**: `mattpocock-skills:diagnosing-bugs`. You do the diagnosis; an implementer applies the fix.
- **Hardening (phase 5)**: separate Sonnet QA agents run `break-ui` on the report and home screens, `accessibility` and `web-design-guidelines` audits, the `web-perf` audit, and a click-through of every flow using `run`. You triage their findings by severity and send fixes out.
- If a named skill is missing, do what it describes without it and note that in the run log.

A workable first decomposition for phase 3, which you may revise: (A) session engine and capture on the client; (B) speech adapters, token or relay endpoint, and the fake; (C) analysis endpoint, validation, eval runner; (D) report screen and the exam-answer sheet; (E) material upload and digest; (F) shell, service worker, install flow and navigation. Design tokens and the shell land in phase 2 so that D and F share them.

## 11. Rules for the unattended run

When something is ambiguous, pick the option that keeps the section 4 invariants, fits the clock, and is easiest to reverse. Log the choice in one line in `docs/RUNLOG.md` and keep going.

- A missing key means mock mode. A failing provider means its fallback or the fake. A failing tool means diagnose, retry, or route around it. None of these is a reason to stop or to wait.
- Stay inside what decision 13 authorised. Commits are local; nothing is pushed to a remote. Spend stays under the cap from decision 18: track it in the run log and switch evals to a smaller sample at 80% of the cap.
- A red test is fixed in the code. Tests, eval expectations and budgets are changed only when you can state why the expectation itself was wrong, and that reason goes in the run log.
- Secrets live in `.env` and in the host's secret store, and nowhere else.
- Work only inside this folder.

## 12. Handoff at T+7:00

Leave behind:

1. The deployed URL, or the exact command to serve it locally over HTTPS.
2. `README.md`: run, test, deploy, and every environment variable.
3. `docs/SPEC.md` (decisions and contracts), `docs/RUNLOG.md` (gate times, autonomous decisions, spend), `GLOSSARY.md`.
4. A final message to the owner, written to be read with a screen reader, containing: each gate and acceptance criterion with its measured result; what was cut and why; known issues by severity; which checks still wait on a key; a 60-second demo script; phone install steps for iOS and Android; and the manual checks only a real device can do (real microphone in a noisy room, VoiceOver and TalkBack passes, installing to the home screen, a 30-minute session with the phone on a desk). Describe how each screen looks in words.

State results as measured. A failing gate is reported as failing, with its output.
