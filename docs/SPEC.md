# Rewise spec

Source brief: `Bolke_Yaad_Round1_Pitch.docx` ("Bolke Yaad" is the old name). Build prompt: `prompt.md` (sections referenced as §N).

## 1. Kickoff decisions (owner, 2026-11-27, T+0:00 to T+0:12)

| # | Decision | Answer |
|---|---|---|
| 1 | Purpose | First prototype, but it must be good, stable and visually polished (owner's words). Quality over breadth; no live judging. |
| 2 | Phones | Both iPhone and Android. WebKit + Chromium e2e at iPhone and Pixel viewports. |
| 3 | P0 languages | Hindi-English only. 2026-11-29 (owner: "we need more indian languages"): plus Bengali, Marathi, Gujarati, Tamil, Telugu and Kannada, each alone or mixed with English: the Indian languages Deepgram's nova-3 multilingual model recognises with English code-switching (`INDIAN_LANGS`, src/shared/language.ts). Not Malayalam, Punjabi, Urdu or Odia: Deepgram has only single-language models for them. |
| 4 | P1 extras, in build order (cut from the bottom) | 1 gap fixes, 2 practice questions on gaps, 3 session history, 4 two-minute audio recap, 5 YouTube and link grounding |
| 5 | Stack | React + Vite + TypeScript client, Hono API on Cloudflare Workers, one deploy |
| 6 | Hosting | Cloudflare Workers is the target, **but no deploy this run** (owner: "just build and test for now"). Wrangler not logged in. Handoff gives the local HTTPS serve command. `wrangler deploy --dry-run` must stay green. |
| 7 | Retention | Audio discarded after transcription; transcripts on the phone only (IndexedDB). 2026-11-29 (decision 26): with an account, reports, the profile and memory notes are also kept on the server (D1) and synced; without one, nothing outlives the visit. |
| 8 | Student level | One-time class picker: Class 6 to 12, or College. Changeable later. |
| 9 | Meter | Four named bands with a fill bar, no number. |
| 10 | Report language | English labels; explanations mirror the student's mix in Roman script; exam-ready answer in English. 2026-11-29: the mix is measured from the transcript (src/core/language.ts) and given to every explanation prompt as a proportion ("about 60% English, 40% Hindi"; "English only: no Hindi words"). 2026-11-29, with decision 3's new languages: Hindi stays in Roman script; Bengali, Marathi, Gujarati, Tamil, Telugu and Kannada are written in their own scripts with English terms in English letters, because gpt-oss-120b wrote Tamil in Tamil script even when told Roman, and its Romanised Marathi was poor (`INDIAN_WRITING.roman` in src/server/analysis/prompts.ts switches a language). |
| 11 | Theme | Follow system light/dark; session screen always true black. |
| 12 | Max session length | 30 minutes. Server enforces; client auto-stops into a report. |
| 13 | Authorisations | Local git commits, package installs, deploy (moot: owner said no deploy), paid API calls (moot: see 18). |
| 14 | Speech provider | Owner picked Soniox, then switched to **Deepgram Nova-3 multilingual** (`model=nova-3&language=multi`) because Soniox ended free credits (Oct 2025) and Deepgram gives a free $200 signup credit. Since 2026-10-23 `multi` is a 55-language model; since 2026-11-29 the stream sends one `language_hint` for English and each supported Indian language (`deepgramLiveUrl`, src/shared/speech.ts). |
| 15 | Report model | `@cf/openai/gpt-oss-120b` on Cloudflare Workers AI; photos `@cf/google/gemma-4-26b-a4b-it`; `AI_MODEL` overrides. History, 2026-11-29: `claude-opus-5-5`, then `gemini-4-hydrogen` (free tier: 20 requests a day), then Workers AI (free 10,000 Neurons a day, no key, no training on inputs). |
| 16 | Live transcript | Hidden, with a Peek toggle. Never announced. |
| 17 | Doubt acknowledgement | On-screen counter tick plus a short vibration (`navigator.vibrate(30)` where supported; iOS has none). No sound, no announcement. |
| 18 | Spend cap | **$0.** Owner: "don't buy anything, but you can use my Claude sub". Free signup credit (Deepgram) is fine. No paid calls. |
| 19 | URL protection | No access code. Per-IP rate limits since 2026-11-29 (public deploy): 10/min on the analysis routes, 30/min on speech tokens; `429 rate_limited`. Session length cap and upload caps still apply. |
| 22 | Cloudflare login | Skipped: no deploy this run. |
| 24 | Claude subscription | Superseded 2026-11-29: the local Claude Code bridge was removed when Gemini replaced Claude (decision 15). Evals and live reports use Workers AI; its free allocation keeps the $0 cap (decision 18). |
| 25 | Memory | 2026-11-29 (owner: "it needs to learn more about the user ... adapt its outputs and its understanding"; then "we plan to add auth later, don't do anything about it, but structure memory as though auth will be there, and auth will be optional"). Rewise keeps short notes about each student, learned after every complete report, and every text it writes for them uses the relevant ones. Notes stay on the phone like transcripts (decision 7); the server stays stateless. Built owner-scoped for optional sign-in later: no sign-in built. |
| 26 | Accounts and syllabus | 2026-11-29 (owner: sign-in with an option to continue without one; see Accounts below). Google or email and password, or no account. With an account, reports (never transcripts), the profile and memory notes are kept on the server (D1) and synced; without one, nothing outlives the visit. A board and class set in the profile bring that board's official syllabus into every prompt (Syllabus below). |
| 27 | Doubts in the student's own words | 2026-11-30. A doubt is also parked without the trigger word, when the student says they don't know or don't understand something and says what as a question, or announces a question and asks it, in any of the eight languages. Kept tight: a false doubt costs the student more than a missed one. The live counter and the outline pass follow the same rules, and the counter's doubts go to the outline pass as hints (Doubt detection below). |
| 28 | How the student talks | 2026-11-30 (owner: "memories ... need to learn more about the user, things like the user's linguistics ... and the recaps and other things need to adapt to those as well ... feel like home for the user ... gets more and more useful with time"). Memory also learns the student's own words (a new kind, "Words you use": fillers and connectives, friendly words, their names and analogies for things, the terms they use for science words) and more of how they talk (register, pace, the form of "you" they use). The recap, gap fixes and doubt answers borrow them, under their own rules; the exam-ready answer, practice questions and the examiner never see them. Each note carries how many sessions showed it, so prompts lean on what Rewise has heard again and again. A "words" note must quote what that session's transcript says. The memory page shows the student's usual language mix ("How you speak"). |
| 29 | Your sessions (the library) | 2026-11-30 (owner: "when the person logs in, instead of directly going to the page with the start session, study tools and stuff, it should open up a page that shows recent sessions and an option to create new session ... a three dots menu, with stuff like pin, delete, etc. ... create categories and name them and move sessions to specific categories ... a separate default category for sessions not categorised"). The app opens on "Your sessions": New session, then pinned sessions, the student's categories in their order, and Uncategorised. Each session shows its name, date and time, length, class and band names; its ⋯ menu pins, renames, moves or deletes it, and a category's renames or deletes it (its sessions stay, uncategorised). New session opens the workspace (Start, notes, study tools); a finished report returns to the sessions. How sessions are organised is one document per owner (`src/shared/library.ts`), never touching sessions or reports: on the phone (IndexedDB v3) and, signed in, synced with the account (`/api/sync/library`, D1 `library_docs`, the newer copy wins, like memory). A guest keeps nothing, so has nothing to organise. Profile, Settings and memory stay in the top bar. |

Derived decisions (orchestrator):
- Audio recap TTS (2026-11-29, revised the same day): Piper neural voices run on the phone (ONNX Runtime Web and espeak-ng in a Web Worker), downloaded once from rhasspy/piper-voices at a fixed revision and cached: Hindi `hi_IN-priyamvada-medium`, English `en_GB-cori-medium`, one voice for each other recap language but Russian and Japanese. Free with no account, key or quota, and the recap text stays on the phone. Fallback: device `speechSynthesis`, best voice for the language first. Before either reads it, the recap becomes a speech script written entirely in the voice's script (`/api/recap/speech`: Hindi and its English terms in Devanagari), because no voice pronounces Romanised Hindi and the Piper Indian voices garble Latin letters (English terms understood 54-69% in Latin script, 96-100% in Devanagari, Deepgram round trip); the screen keeps Roman script (decision 10). Rejected: Azure AI Speech F0 (best quality, but needs an Azure account the owner would have to create), Deepgram Aura and Workers AI TTS (no Hindi voice), Gemini TTS (about 10 to 15 free requests a day), Google Cloud Chirp 3 HD (needs billing), Kokoro (Hindi voices graded C; its browser runtime is English-only), the unofficial Edge read-aloud endpoint (breaks often, terms of use). Known limit: the Hindi voice's training data is CC BY-NC-SA 4.0 (non-commercial).
- Fixture audio: macOS `say` with voice Rishi or Aman (en_IN) for Hinglish Roman text.
- Public HTTPS for phone testing without a deploy: `npx cloudflared tunnel --url https://localhost:8787` (free quick tunnel, no account) or `wrangler dev --ip 0.0.0.0 --local-protocol https` on the LAN.

## 2. Modes

Each provider is resolved independently at request time on the server:

| Provider | Live when | Otherwise |
|---|---|---|
| Speech | `DEEPGRAM_API_KEY` set | Fake: client replays fixture segments on a timer |
| Analysis LLM | `AI` binding present → Workers AI (`src/server/llm/workers-ai.ts`); JSON Schema in the prompt, zod validates | Fake: fixture reports (matched by fixture id, else a generic fixture-1-shaped report) |

`GET /api/config` tells the client which mode each provider is in (never key values). The client never sees a key.

## 3. Vocabulary
See `GLOSSARY.md`. Code, tests and UI use those words identically.

## 4. Contracts (code is the source of truth: `src/shared/`)

- `src/shared/report.ts`: Report contract from §6 plus zod schemas, validated at the API boundary on both sides.
- `src/shared/meter.ts`: meter rule (pure).
- `src/shared/session.ts`: session state machine types (reducer lives in `src/client/session/`).
- `src/shared/speech.ts`: `SpeechProvider` interface + `Segment`.
- `src/shared/doubt.ts`: doubt detection contract (pure function signature + trigger/negation lists).
- `src/shared/api.ts`: HTTP endpoints, request/response schemas, NDJSON report-stream events.
- `src/shared/storage.ts`: repository interface.
- `src/shared/llm.ts`: server-side `LlmClient` interface.
- `src/shared/memory.ts`: notes about the student (kinds, limits, `StudentContext` carried by requests, learning shapes). Storage seam `MemoryRepository` in `src/shared/storage.ts`.

### Meter rule
Weight 2 core, 1 supporting. Credit solid 1, partial 0.5, missed 0, wrong 0. `meter = Σ(w·c)/Σw` (0 when no key points). Band: ≥0.9 → 3, ≥0.7 → 2, ≥0.4 → 1, else 0. Any `wrong` on a core key point caps band at 2.
Band names (text, always shown): 0 **Starting out**, 1 **Getting there**, 2 **Strong**, 3 **Exam ready**.

### Evidence rule
Every solid/partial/wrong verdict carries `evidence` that must be a verbatim substring of the transcript after normalisation (lowercase, collapse whitespace, strip surrounding punctuation and quotes). If the exact check fails, the server tries to repair: find the transcript window with the highest token overlap; if overlap ≥ 0.85 replace `evidence` with that exact window. Otherwise the verdict is rejected: the key point becomes `missed`, `evidence: null`, `correction: null`. `correction` is non-null only for `wrong`. `evidence` is null only for `missed`.

### Insufficient rule
A transcript with fewer than 20 words produces `status: "insufficient"` with no outline or topic calls and no topics. Parked doubts (found by the live detector) are still answered with one doubts call. The report screen says plainly there was not enough to assess.

### Analysis pipeline (server, `src/server/analysis/`)
1. **Outline pass** (effort low): transcript + level → topics (id, title, which segment ids belong to it) + doubts (question, quote, topicId). Streamed to client as soon as it lands (titles render behind skeletons).
2. **Topic passes**, one per topic in parallel (effort medium): topic transcript + material digest + level → key points with verdicts, evidence, corrections, source. Validated, evidence-checked, meter computed, then streamed as `topic` events.
3. **Doubt answers**, one call for all doubts in parallel with step 2 (effort low): answers in the student's mix, Roman script, at their level.
4. `done` event with the full validated Report.

Report stream: `POST /api/analyse` → `application/x-ndjson` lines of `ReportEvent` (see `src/shared/api.ts`).

### Memory (decision 25)
- **What is learned.** After a complete report the phone calls `POST /api/memory/learn` (one Workers AI call, effort low, at most 3,000 transcript words) with the session, its report and the current notes, each with how many sessions showed it. The answer is a list of observations (new, or `sameAs` an existing note) and `outdated` note ids. Kinds: how they talk (register, pace, sentence shape, the form of "you" and of commands they use with their listener; never the language mix, which is measured), the words they use (decision 28: fillers and connectives, friendly words, their names and analogies for things, their language's textbook terms where they use them, each quoted as the transcript writes it), how they explain, what they are studying (only what they said), their world (interests used in examples), what they do well, what trips them up (a wrong verdict, or a kind of omission), words Rewise mishears, and notes the student wrote themselves. A confirmation keeps what a note says and adds to it; a words note grows by the new word. Notes seen in several sessions are well established: confirmed when shown again, never retired on thin evidence.
- **Talk markers** (`src/core/talk.ts`). Code counts the fillers, friendly words and commands to the listener in the session (a short list in each of the eight languages, both scripts for Hindi; a command's form says which "you" it is: "dekh" tu, "dekho" tum, "dekhiye" aap, "பாருங்க" neenga) and gives the learning call the ten most said as hints. Words that are ordinary grammar for most speakers ("so", "like", "na", "toh") or often something else in a school explanation ("simple" machine, "bas" and "बस" for a bus, Hinglish "sun", Gujarati "જો", Tamil "சரி" and Kannada "ಸರಿ" for "correct", Kannada "ಗುರು" for Jupiter) are not on the list, and a Hindi "tu" command is not counted where it is a verb stem ("देख कर"). The list was reviewed per language (Sonnet agent, 2026-11-30).
- **Server filters** (`learnFromSession`): a "words" note must quote words or short phrases (at most 5 words each) the student really said: at least one in that session's transcript and every other one there too or already in the note it confirms, or it is dropped (a confirmation whose new wording fails keeps the old one if that one holds); a phone that does not send `kinds` (one from before "words") gets no note of a kind it cannot keep, since it would reject the whole answer; "hearing" notes are written by code from the model's `meant` and `heard` fields, and only when `heard` is in the transcript; a note resting on a split prefix ("an aerobic") is dropped; a note that does not talk to the student ("You ...") is dropped, or keeps its old wording when it confirms one; notes about mixing languages and anything that looks like contact details are dropped; the student's own notes can never be confirmed, rewritten or retired by the model.
- **Merging** (`src/core/memory.ts` `applyLearning`, on the phone): a confirmed note gains the session id and the newer wording; a near-duplicate counts as a confirmation; outdated learned notes are deleted; 48 learned notes at most (least-seen, oldest go first), 8 written by the student. Each session is learned from once (`SessionRecord.learning`: pending, done, skipped). Sessions from before memory are never learned from. The sample report never is.
- **What each prompt sees** (`src/server/analysis/prompts.ts`): outline and topic passes only "words Rewise mishears", for reading garbled words, never as evidence; doubt answers, gap fixes and the recap the tutor notes (talk, words, explain, studying, world, trips up, strengths, own notes). How they talk and the words they use come first, in their own block with their own rules: use one or two of their words, in different sentences, never as a quotation and never in a language the language rule leaves out (a word quoted in another script is written in the script the rule gives); name things the way they do; match their register and pace; use the form of "you" a note gives, the same all the way through; lean on notes seen in several sessions. Every learned note says how many sessions showed it ("(4 sessions)"). The recap also echoes, at most twice, a short phrase or analogy of theirs from this session when it praises what they explained well, and a gap fix builds on what they said about the point; practice questions studying, world, trips up and own notes; the exam-ready answer only studying and own notes. Gap fixes, practice and the recap also get the student's previous session on the same topic (`TopicHistory`); a gap fix says the point came up last time only when code finds the same statement there. A request without notes gets exactly the prompt it got before memory.
- **Language.** Each session's measured mix is saved on its record; when a session has too little speech to measure, prompts use the mix of the student's last five sessions (`pickLanguage`).
- **Forgetting.** Forget one note, forget everything, or switch memory off (learning stops and notes are not sent; they stay until forgotten). Deleting a session forgets notes learned only from it. Forget everything also throws away an answer still on its way and marks sessions waiting to be learned from as skipped; switching off mid-call keeps nothing and marks the session skipped. A learning request the server refuses outright (not retryable) is marked skipped; others stay pending and are retried (three at a launch or reconnect). The phone sends at most 3,000 transcript words. Unreadable memory preferences count as off.
- **Hearing notes and the verdict pass.** They are the only notes the examiner reads, so each side is at most 4 words and 40 characters, quotes stripped, and the misheard side must be in that session's transcript.
- **Sign-in later** (built 2026-11-29, decision 26)**.** Notes and the memory switch are stored per owner (`DEVICE_OWNER` today), every new session records its owner (older ones count as the device's) and learning, "Last time" and the usual language read only the owner's sessions, ids are UUIDs and every note has `updatedAt`, so a device's notes can be merged into an account. A sync would also need tombstones for forgotten ids (not built). Learning is a pure function of (session, notes), so a signed-in route can load the notes itself.

### Accounts (decision 26)
2026-11-29, owner: "Setup authentication and log-ins. You can have an option to continue without login but progress, old reports, and stuff won't be saved. There should be an option to log in with google, microsoft, or simple with email and creating a password." Signed-in reports are kept "in their account" (owner's choice).
- **Ways in.** Email and password (PBKDF2-SHA256, 100,000 iterations, the Workers maximum; a failed sign-in for an unknown email still runs one hash, so timing does not tell which emails exist). Google by OAuth 2.0 code flow with PKCE (S256) and a state cookie scoped to the OAuth paths; off until its client keys are set (`/api/auth/providers`). A verified Google email signs in to an existing account with that email; an unverified one never does. 2026-11-30, owner: Microsoft sign-in dropped ("leave out microsoft sign in completely"): its app registration needs a Microsoft Entra directory, which neither the owner's personal nor Plaksha account has.
- **Session.** 32 random bytes in an HttpOnly, SameSite=Lax cookie `rw_session` (Secure on https); the server keeps only its SHA-256. 30 days, renewed at half life. Changing the password ends every other session. Writes must be same-origin JSON; 20 sign-up, sign-in and Google sign-in starts a minute per IP.
- **Who owns what.** The phone knows the account from a cached copy (`rewise:account`), so it starts offline, then checks `/api/auth/session`. Sessions and notes are kept per owner (`user:<id>`, or `device`); switching account reloads the app. Signing in takes over the phone's earlier device sessions. Without an account (`rewise:guest`) history is hidden, earlier analysed sessions are deleted at launch, and memory is off.
- **Sync.** Reports (never transcripts) are pushed after each report and on sign-in; missing ones are pulled into the phone; a delete made offline is retried from a tombstone list. Memory travels as one document, last write wins by `updatedAt`. At most 2,000 reports per account.
- **Profile.** Name, plus optional class, board, speaking language and school. The profile's class, board and language are written into the phone's settings at launch and on save; the engine reads them from there. The speaking language picks Deepgram's `language` (`multi`, `en`, `hi`).
- **How you speak (decision 28).** The memory page shows the student's usual language mix (their last five sessions with enough speech, the same window prompts fall back on, though prompts leave out the session they write for), as a sentence and a bar, with how many sessions it was measured from and how many sessions what Rewise knows comes from. It is measured, not a memory: it has no Forget, and deleting a session takes it out. Shown only while memory is on.
- **What Rewise knows (2026-11-30).** Memory is a page of the account beside the profile and Settings (`MemoryPage`), not a sheet: the switch, what was learned by kind, the student's own notes with the field to add one, and Forget everything. The profile and Settings show it at a glance (on or off, how many) with a link to it; the home card and the report's "What Rewise learned" open it too. A page opened from inside another page returns to it with Back (`openHomePage(…, { returnHere })`); the top bar's avatar and gear start over, so Back from what they open goes home; from the report, the report's history entry becomes the page's (`openHomePageFromScreen`), so Back lands where Done would. Guests have no such page (memory is off for them).

### Syllabus (decision 26)
- **Sources.** `src/server/syllabus/sources.ts`: official documents only, one current document per subject and class, each checked on 2026-11-29 to load from the board's domain as readable text (123 documents: CBSE 6 to 12, NCERT contents for 6 to 8, CISCE, Cambridge IGCSE and A Level, NIOS, PSEB, WBCHSE). Exam cycles follow the year the class sits (Class 10 and 12: 2027; Class 9 and 11: 2028).
- **Reading.** `/api/syllabus` (rate-limited like analysis) reads a board and class on a cache miss: each document downloaded (20 s, 15 MB), PDFs to text with Workers AI `toMarkdown`, 48,000 characters to one structured call that lists the class's units and topics in the document's words. Cached in D1 per board and class for 90 days, shared by every student. A session only reads the cache and starts a background read on a miss.
- **Prompts.** The request names the board (`curriculum`); the server picks the three chapters that best match the topic (word overlap weighted by how few chapters use the word) and adds them to every prompt's level line with the board's name. When nothing matches it says so, so the model keeps to the class's usual scope.

### Doubt detection
The live counter (`src/core/doubt.ts`; trigger words, negations, cues and exclusions in `src/shared/doubt.ts`, the source of truth) parks a doubt in two ways. The analysis pass overrides the counter in the report.
- **Trigger word.** `doubt`, `doubts`, `dout`, `daut`, and the word as the recogniser spells it in each supported script (`डाउट`, `ডাউট`, `ડાઉટ`, `டவுட்`, `డౌట్`, `ಡೌಟ್`, with the "doubt-u" forms), followed within the same segment or the next by at least 2 words of question content, and not in a negation context (`no doubt`, `koi doubt nahi`, `without a doubt`, `doubt clear ho gaya`, each language's own forms).
- **Own words (decision 27).** A cue that the student does not know or understand something ("I don't understand", "samajh nahi aaya", "புரியல") or announces a question ("I have a question"), next to a question of at least 3 words with a question word or a "?". After the cue, or before it when the cue ends the sentence ("Why is the sky blue? I don't know."). Nothing is parked for guesses and hedges, past confusion, someone else's confusion, looking for a word, idioms, or confusion cleared later in the segment.
- **Hints.** The outline pass (`outlinePrompt`) gets the quotes the counter parked, as candidates it still judges by the same rules, because the student saw the counter tick for each.

### Capture
AudioContext → `addModule` → `getUserMedia({echoCancellation, noiseSuppression, autoGainControl: true})` in that order (WebKit bug 275801). AudioWorklet downsamples to 16 kHz PCM16 mono, 100 ms frames. Wake lock from the Start tap, re-acquired on `visibilitychange`. Interruptions (track mute/ended, AudioContext `interrupted`/`suspended`, page hidden, socket drop) → `interrupted` state; audio buffered locally up to 30 s and flushed on resume; longer gaps recorded in `gaps`. Segments persisted to IndexedDB as they finalise.

### Limits (server)
Max session 30 min (`MAX_SESSION_MS = 1_800_000`), transcript max 12 000 words. Material: one per session; PDF ≤ 10 MB and ≤ 20 pages; images downscaled client-side to ≤ 2000 px long edge, JPEG, ≤ 4 MB. No rate limits (decision 19). No transcript text in logs.

## 5. Golden evals
`evals/golden/*.json` (authored by the orchestrator only). Runner: `npm run eval` (Workers AI over REST with the wrangler login or `CLOUDFLARE_API_TOKEN`; `--llm fake` for a plumbing check). Scoring in `evals/score.ts`. Thresholds: verdict agreement ≥ 85%, zero false `wrong` on informal-correct traps, every parked doubt found, no false doubts, fixture 1 exact.

## 6. Work packages
See `docs/RUNLOG.md` for dispatch and status.

## 7. Contract changes made during the run (all logged in RUNLOG with reasons)

- Insufficient rule: word-based only (< 20 words). Fixture 1 is ~11 s of speech and must get a full report.
- Key points per topic: prompt targets 3–8; the report schema accepts 1–8 at the boundary (invariant 3 outranks the target).
- Evidence: an exact (normalised) match stores the transcript's own span, so stored evidence is always a literal substring.
- Session reducer: SEGMENT accepted while `stopping` (the recogniser's final flush; never acknowledged); duplicate segment ids ignored; CLOSE accepted while `analysing` (the session is already saved as pending-analysis; the engine's pending queue finishes it); REANALYSE (report → analysing after notes are attached).
- Controller additions: `resume()`, `retryAnalysis()`, orphan queue (`getOrphan/subscribeOrphan/finishOrphan/discardOrphan`), `streamResource`, `history.delete/subscribe`, `attachLink`.
- Material: kind `link` (web page or YouTube captions) with `url`; `POST /api/material/link` with http/https only, ports 80/443, private/loopback/link-local/documentation addresses and local suffixes refused, ≤ 3 redirects each re-checked, 8 s timeout, 2 MB cap, 40,000 text characters; page text fenced as untrusted data in the digest prompt.
- Sample report: every resource for it is canned (fixtures/resources/g01-*.txt) and never touches the network.
- Capture: 3 s start watchdog (stalled start → interrupted); digital-silence pause only after 20 s of exact zeros, auto-resume when sound returns, gap back-dated; recovery frames never stamped inside a gap.
- Gaps shown in the report only when ≥ 3 s.
- Build: `.dev.vars` is synced before every build because `vite preview` reads the copy the build places in `dist/`; e2e sets FORCE_MOCK at build time.
- Not done by decision: no rate limiting or access code (decision 19, open URL); no "Listening paused" announcement on interruption (§8: nothing announced between start and stop).

## 8. Scope delivered

- P0: all 8 items.
- P1 (owner's order): gap fixes; practice questions; session history; two-minute audio recap (device voice); YouTube and web-link grounding.
- P2: share or export a report. Not done: multiple materials per session, more language pairs.
