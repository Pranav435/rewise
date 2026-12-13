# Rewise: finale audit and plan

Audit run 2026-12-13, 03:52-06:30 IST, against the live app (rewise.playpaperclip.workers.dev), the code (`main` @ c1f8d22), the demo video, the 4 real test recordings, 82 transcription runs of generated and real audio and outside research. No code was changed and nothing was deployed. The evidence is in `notes/`:
- `01-product.md`: the video, transcription tests and live end-to-end runs.
- `02-code.md` (C1-C14) and `02a-code-audit.md` (F1-F16): the code findings.
- `03-research.md` (+ `03a`, `03b`): the research.
- `04-hackathon.md`: the criteria, scores and demo plan.
- `screenshots/`: the screenshots.
- `fixtures/segments/c1-civics-real.json` (at the repo root, moved out of `notes/` so the unit test owns it): the C1 regression input.

Status tags: **TESTED** · **PARTIALLY TESTED** · **NOT VERIFIED**. Live reports used: 11 of the agreed 20. Both test accounts are deleted (verified).

---

## 1. Bottom line

Rewise is one of the strongest possible ideas for this track, and it is built far more deeply than a typical hackathon entry. Its core loop is distinctive and makes sense pedagogically:
- the student explains out loud in their own language mix;
- Rewise quotes them back;
- it marks each idea solid, partial, missed or wrong;
- the student then talks it through.

But **one bug can make the demo fail outright**, and three more will show up as soon as a mentor uses it off-script:

1. **C1: a real, correct Hinglish explanation was graded "6 missed".** Reproduced 3 times. The root cause is traced to one line in `src/core/language.ts`, and the fix is validated live.
2. **C4: Talk it through takes about 7 s (median) before Rewise starts speaking,** and 15 s on a fresh phone.
3. **C5: every link a student would paste fails** (Wikipedia, YouTube, Toppr, BBC), because no User-Agent is sent.
4. **C7: a guest's report vanishes on page reload.**

**Fix those four, prepare the demo phone carefully, and show the depth that is already there. Don't add features.** With 4-6 build hours, no new feature has a better return than making the existing loop reliable for off-script judges. Live reliability is 20% of Round 1, and C1 hits the 15% for user fit too.

---

## 2. Independent assessment of the current state

### What works (TESTED unless marked)
- **The core loop, on most inputs.**
  - A Hinglish Newton session with two planted misconceptions came back with both caught, the student's own words quoted in Devanagari, and corrections in natural Roman Hinglish. The doubt was answered.
  - An English Earth/moon recording got a sensible report with a correctly flagged wrong claim.
  - Silence, a single word and a missing mic are all handled gracefully and honestly ("Rewise couldn't hear you from 0:17 to 0:23").
- **Speech recognition is robust to what most people worry about:**
  - 5-18% WER across Indian, US, UK, Nigerian and Chinese-accented English, children's voices, 0.7-1.5× speed, café babble, fan noise, 8 kHz phone audio and 3-minute monologues;
  - no hallucinated text on silence;
  - first words about 1.15 s after speaking.
- **Talk it through is a real spoken conversation:**
  - grounded in the report and the attached notes (it used the notes' cricket example);
  - barge-in works ("ruko ruko" stopped it mid-sentence);
  - backchannels ("hmm") are ignored;
  - off-topic questions are answered in a line, then it steers back;
  - prompt injection is refused;
  - mic-denied falls back to typing, and API errors show Try again.
- **Build depth is real** (02a §1). Highlights:
  - verdicts must quote the student's exact words, and code checks each quote exists;
  - verdicts are derived from per-idea "needs";
  - a 100 s deadline with partial reports;
  - Mac Studio → Workers AI fallback with a circuit breaker;
  - per-word language-mix measurement;
  - on-device Piper TTS with Hindi re-spelling;
  - turn-end shaped by the student's last word;
  - an echo guard;
  - syllabus ingestion;
  - per-student memory, including "how Rewise mishears you";
  - an offline queue;
  - 1,213 unit tests and e2e on two browser engines.
- **Accounts:** signup, sign-in on a second device (sessions, report and memory sync), sign-out and delete account all work. Clear privacy wording for guests.
- **Performance:** the first screen paints in 0.7 s and the whole app is 678 KB. Reports take 16-47 s with the Studio serving.
- **Study tools:**
  - the exam-ready answer (15 s) and practice questions (12 s, five good gap-targeted questions) are genuinely useful;
  - memory after one session held three true, specific observations.

### What doesn't (TESTED unless marked)
| # | Problem | Who notices | Severity |
|---|---|---|---|
| C1 | Correct real Hinglish → "6 missed". Deepgram tags English words in Hinglish as `hi`; the profile measures "100% Hindi"; the prompt then says "write in Roman, never Devanagari" while also requiring exact quotes from the Devanagari transcript; quotes fail the check; every verdict becomes *missed* | Any judge who speaks natural Hinglish | **Critical** |
| C4 | Talk: median 7 s (4.3-14.8 s) from the student stopping to Rewise speaking. The first reply on a new phone waits on a 60-80 MB voice download, 8 s per sentence | Everyone who tries Talk | **Critical** for the "voice-first" score |
| C5 | Wikipedia, YouTube, Toppr and BBC links → "couldn't load, try again" (no User-Agent). `example.com` and an NCERT navigation page are *accepted* as empty notes (C6) | A mentor who pastes a link | High |
| C7 | Guest report lost on reload (pull-to-refresh, update prompt, tab discarded) | Any mentor trying it as a guest | High |
| C8 | With notes attached, a spoken misconception outside the notes was not flagged (1 run) | Teachers; Q&A | High (fix after the finale unless evals are quick) |
| C2/C3/C9 | STT **drops** key terms at language switches (inertia, chlorophyll, law, Pythagoras). "Doubt" said alone → "Down."; Marathi "डाऊट", Tamil and Kannada forms missed; the doubt detector caught 14/24 | Off-script Hinglish or Marathi speakers | High |
| C12 | The CBSE Class 9 syllabus never loads ("couldn't be read" an hour later). The video showed "official syllabus: English" for photosynthesis | A judge checking the profile | Medium |
| C13 | Google sign-in says "continue to playpaperclip.workers.dev" | Parents; judges | Medium (console fix, no code) |
| C10/C11/C14 | Notes check contradicts the report; a long typed Talk turn loses its question; a retry duplicates a turn; the Talk opening mixes scripts; gap fix stated Newton's 3rd law backwards; the recap says "tu"; sign-out leaves data in IndexedDB | Close readers | Medium/low |
| F2 | One failed topic fails the whole report (only the deadline makes a partial one) | Unlucky timing | Medium |
| — | Voice-first stops at the report: all 7 tools are tap-and-read; practice answers are tapped or typed | Voice-first criterion | Structural |

**NOT VERIFIED:**
- the Google flow past Google's own page;
- echo and barge-in on a real phone speaker (F8: use earbuds);
- Talk past 24 turns;
- recap audio quality;
- extraction quality of handwritten-photo notes;
- real (non-TTS) speakers of Marathi, Tamil, Telugu, Bengali, Kannada and Gujarati;
- the actual Workers AI Neuron and Deepgram balances.

### Self-score against the official weights (details in notes/04)
| Round 1 criterion | Weight | Today | After the critical fixes |
|---|---|---|---|
| Build depth | 50% | 8/10 | 8.5 (if *shown*) |
| Live reliability | 20% | 4/10 | 7 |
| Voice-first flow | 15% | 6.5/10 | 7.5 |
| User fit for voice | 15% | 8.5/10 | 8.5 |
| **Weighted** | | **≈ 7.0** | **≈ 8.1** |

---

## 3. Strengths and weaknesses

**Strengths**
1. **A crisp, defensible idea.** "You teach, it checks." It is the reverse of the AI tutor judges are tired of (the Dyscover lesson), and it rests on the two best-evidenced study techniques: retrieval practice and self-explanation.
2. **Built for how Indian students actually talk.** No major competitor (ChatGPT Study Mode, Gemini Guided Learning, NotebookLM, PW AI Guru, Doubtnut) grades a spoken, code-mixed explanation. The English-only "Feynman" apps don't handle Hinglish or syllabi.
3. **Verifiable verdicts.** Every verdict quotes the student's words, and deterministic code rejects quotes that aren't in the transcript. This is exactly the Dấu/Pulse/Mechanica pattern that won Education and Work at OpenAI Build Week.
4. **Unusual engineering depth and test discipline** for a hackathon, with fallbacks at every layer.
5. **Talk it through** turns the report into a conversation, with real barge-in and grounding.

**Weaknesses**
1. **The evidence check fails for the core audience** (C1). The strongest technical feature backfires on natural Devanagari Hinglish.
2. **Latency in the one fully conversational feature** (C4). 7 s silences feel broken; voice products target under 1 s (notes/03b §2).
3. **Breadth before polish.** There are 7 tools, notes from photo/PDF/link/YouTube, 22 state boards and 8 languages, and several of these fail live (links, syllabus, gap-fix accuracy, notes check). Each one a judge tries and sees fail costs more than the feature earns.
4. **Voice stops at the report.** The middle of the product is a reading app.
5. **Single points of failure for the demo:** the Mac Studio over a tunnel, the free 10k Neurons daily fallback, Deepgram credit, and venue Wi-Fi.
6. **No measure of progress over time** for a parent or teacher: level words, no history (this is for after the finale).

---

## 4. Gap between Rewise and a winning submission

| What winners have (notes/03a) | Rewise today | Gap to close for the finale |
|---|---|---|
| Works first time when a judge takes the phone | C1, C5 and C7 can each break it in the first minute | **Fix C1, C5, C7** |
| Responsive voice (under 1-2 s to a reply) | 7 s median in Talk | **Cut to about 2-4 s** |
| One unforgettable moment (GibberLink) | The quote-backed "Wrong" is strong but not staged | **Script it:** a planted misconception caught, then "ruko" interrupting Talk |
| Deterministic logic shown, not just claimed (Dấu, Pulse) | Deep, but invisible in the video | **One "under the hood" slide** with the evidence check, deadline and fallback |
| Honest failure ("I didn't catch that, try again") | Good for silence, poor for C1 (silent "missed") and links ("try again" when retrying won't help) | **Never show a silent "missed"**: retry, or show "couldn't check" |
| Clear risks and a business answer (Round 2: 25% each) | Not prepared | **Prepare risk and business answers** (§8) |

---

## 5. Prioritised plan

Each item lists the **problem**, **why it's worth doing**, **how it improves on today**, **what the user sees**, **how to build it**, the **criteria it moves** (BD = build depth, LR = live reliability, VF = voice-first, UF = user fit, R2 = Round 2), and its **complexity** (S under 1.5 h · M 1.5-3 h · L more than 3 h).

### CRITICAL: before the finale

#### 1. Fix C1: correct Hinglish graded "all missed"
- **Problem:** a real student's correct Devanagari-Hinglish explanation is graded 6/6 missed (TESTED ×3, `notes/02-code.md` C1). The demo-video transcript did *not* trigger it, so it depends on the input. Judges who speak naturally can hit it.
- **Why:** it destroys the core promise in front of the jury. **LR, UF, BD.**
- **Improvement:** the same input re-tagged gave 5 solid, 1 partial, 1 wrong, 1 missed, and caught the real error.
- **Build (S, 1-1.5 h):**
  - **(a) Root cause:** `src/core/language.ts:173-174`. For a Latin-script word that `classifyWord` calls `en` (Romanised Hindi is already caught by `ROMAN_HINDI` → `hi`), let the provider tag win only when it names a Latin-script language (not hi/bn/gu/ta/te/kn/mr/pa/ml/ur…). This is the change I validated live.
  - **(b) Unit test:** use the fixture `fixtures/segments/c1-civics-real.json`. Assert the profile is mostly `en`+`hi`, not 100% `hi`.
  - **(c) Optional defence, only if time allows:** if more than half of a topic's quotes fail the evidence check, retry that topic once and never return all-missed silently. Skip it if it risks the evals.
  - **Re-run** `npm run eval` (golden set) and the live smoke test with `Test audios/civics.ogg` after the owner deploys.

#### 2. Cut Talk's time-to-first-word (C4, F1, F3)
- **Problem:** median 7 s, up to 15 s, before Rewise speaks (TESTED, 8 turns).
- **Why:** Talk is the most voice-first thing in the product and the clearest answer to "how much runs on voice". Silence of 7 s reads as a freeze. **VF, LR.**
- **Improvement:** the target is the first word within about 2-4 s with the Studio healthy, and never more than about 6 s.
- **User experience:** the chime as now, then Rewise speaks almost immediately.
- **Build (S-M, 1-1.5 h):**
  - `src/server/analysis/tutor.ts:64`: `TUTOR_SPEECH_TIMEOUT_MS` from 8000 to about 1500-2000. Skip the speech line when the reply came from the fallback model.
  - `src/client/talk/voice.ts:104`: `CLIP_TIMEOUT_MS` from 8000 to about 2500. While the Piper voice isn't downloaded yet, go straight to the phone voice instead of waiting per sentence.
  - `src/client/session/engine.ts:533`: delay `memory.learnFrom` by about 90 s, or until Talk closes.
  - Log `firstMs` in `tutor.done` (`tutor.ts:348`).
  - **Zero-code part:** open the recap once on the demo phone so Piper is cached.

#### 3. Make links work honestly (C5, C6)
- **Problem:** the links students actually paste all fail with a misleading "try again". Empty pages are attached as notes.
- **Why:** "paste a link (web page or YouTube)" is on the Notes screen. A mentor will try it. **LR.**
- **Build (S, 30-45 min):**
  - `src/server/link/fetch.ts:83-87`: add a browser-like `user-agent` (the syllabus fetcher already sends one).
  - For an upstream 4xx, show "That site doesn't let Rewise read it. Try a photo or PDF of the page."
  - Reject a digest with no facts or topics ("No study content on that page").
  - Re-test Wikipedia, Toppr, BBC and YouTube live. **If YouTube still fails, remove "YouTube" from the screen text** rather than demo a broken promise.

#### 4. A guest report survives a reload (C7)
- **Problem:** pull-to-refresh deletes the guest's report.
- **Why:** mentors will try it without signing up. **LR.**
- **Build (S, 20-30 min):** in `engine.ts:990`, call `forgetEarlierVisits()` only when a `sessionStorage` "visit" flag is absent, then set it. A reload keeps the report; a new launch still clears it, so the privacy promise holds. Add an e2e test or check it manually.

#### 5. Doubt keyword variants (C3, C9)
- **Problem:** "doubt" is the product's signature voice command, and it misses common renderings.
- **Build (S, 20-30 min):** `src/shared/doubt.ts:41`: add डाऊट, டவுட், தவுட், ಡೌಟ್, ডাউট, డౌట్. Treat "down", "dout" or "daut" + a question within the same or next segment as a cue. Add unit tests.
- **Criteria:** **VF, LR.**

#### 6. Demo-reliability package (no code; about 1 h of the team's time)
- **Studio:**
  - run `caffeinate -dimsu`;
  - run the tunnel as a service;
  - run `npm run smoke:live` that morning;
  - push one full report through the live site 30 minutes before the slot.
- **Check before going on stage:**
  - Workers AI Neurons left (the allowance resets at 05:30 IST; don't rehearse 20 reports on the fallback);
  - Deepgram balance.
- **Demo phone (Android Chrome preferred, F8):**
  - signed in;
  - a **golden real session** recorded that day, so its report and Talk exist even if STT fails (Talk can't run on the sample report, F7);
  - Piper voice cached;
  - profile languages set to the speaker's;
  - earbuds;
  - a hotspot.
- **A screen recording** of the full demo, Talk included, as the fallback.
- **Google Cloud console (C13):** set the app name "Rewise", a logo and a support email on the OAuth consent screen. Or demo with email sign-in.
- **Don't do on stage:** paste untested links, pick CBSE 9 in the profile, or reload as a guest.

### HIGH VALUE: do these if the critical items land early (in this order)
| Item | Problem / why | Build | Complexity | Criteria |
|---|---|---|---|---|
| **Partial report instead of a failed report** (F2) | One bad topic throws away the whole report | `pipeline.ts:566-573`: a failed topic becomes `unfinished` ("Not checked yet · Check again"); fail only if every topic fails; update `pipeline.test.ts:267` | S-M | LR |
| **"Did you mean…?" in Talk** (MP heard as MT, answered about MLC) | A confident answer to a misheard question breaks trust | Tutor prompt line: when a key term in the question doesn't match the report, confirm in one short line before answering. Needs an eval or manual run | S | VF, UF |
| **Keyterms for Talk, behind a flag** (02a §3.1) | Key terms are *dropped* at code-switches; Talk knows exactly which terms matter | `terms` on `/api/speech/token` → `keyterm=` in `deepgramLiveUrl`, from the report's topics. **Test that Deepgram accepts `keyterm` with `language=multi` first**; ship with the flag off if unsure | M | VF, BD |
| **Syllabus for CBSE 9** (C12) | The board-aligned claim fails live for the commonest board and class | Check the CBSE 9 source URL in `syllabus/sources.ts` and the D1 cache using Worker logs. If it can't be fixed quickly, *don't claim it in the pitch* | S-M (unknown) | LR |
| **Typed Talk turn** (C11) | More than 2,000 characters loses the question; a retry duplicates the turn | Keep the last 2,000 characters, or show a counter; dedupe on retry | S | LR |
| **Notes check consistency** (C10) | Contradicts the report it's attached to | Pass `material` when re-opening; trace from the resource request | S | LR |
| **Privacy copy** (F9) and **clear local data on sign-out** | The copy says "transcripts stay on this phone"; a shared phone keeps the last student's data | Copy change in `SettingsPage.tsx:138`; clear IndexedDB on sign-out | S | R2 risks |
| **Origin check on LLM and speech routes; distinct "daily limit" message** (F4, F11) | Anyone can spend the Neurons and Deepgram credit; quota exhaustion looks like a generic failure | `rateLimit` in `app.ts:138`; `workers-ai.ts:107` | S | LR |
| **Deep health probe** (F5) | No way to know the Studio is down before a report fails | `/api/health?deep=1` → `LOCAL_LLM_URL/models`, 3 s | S | LR |
| `.gitattributes` (F14) | `npm run check` is red on Windows, which hides real regressions during the build | One file plus a renormalise | S | — |

### OPTIONAL: after the finale, or only if everything above is done
- **A spaced "re-explain only your gaps" session**, 2-3 days later. This is the biggest learning-science gap (spacing). The "Pick up where you left off" card is the seed. It makes Rewise a habit (Wispr's own values: high-frequency habits). M-L.
- **Answer practice questions by voice.** This moves the middle of the product to voice. M.
- **Make Talk the main next step on the report**, and fold several tools into it ("give me the exam answer", "quiz me"), so voice replaces tapping. M-L, and it needs design.
- **Notes mode still flags misconceptions outside the notes** (C8). A prompt change, so it needs the golden evals. S-M.
- **Progress for parents and teachers:** "4 of 6 ideas solid, up from 2" across sessions, and a weekly summary. This adds a second user and a business model. M.
- **A confidence tap before feedback** (the hypercorrection effect). S.
- **Polish:** a script-consistent Talk opening, "tum" instead of "tu", a gap-fix self-check for physics direction errors. S each, but prompt changes need evals.
- **Refactors** (F15): engine.ts, pipeline.ts, prompts.ts. Not before the finale.

### AVOID
| Don't build | Why |
|---|---|
| Two-host podcast, avatars, video tutor | Bloat. Passive listening isn't retrieval. Expensive and slow on low-end phones |
| Flashcard decks, streaks, leaderboards | Off-mission. Many apps do this already. Doesn't move any judging criterion |
| Accent or pronunciation scoring | The wrong problem. Judging accents would alienate the exact users Rewise is for |
| A photo-a-question doubt solver | That's PW, Doubtnut and Gauth's turf, and it encourages answer-copying (Bastani et al. 2025: unguarded AI raised practice scores 48% but cut exam scores 17%) |
| More languages or more boards | The current 8 languages and 22 boards already outrun what's verified (real non-Hindi speakers NOT VERIFIED; CBSE 9 syllabus broken) |
| A live transcript while the student speaks | Wispr's principle: it distracts and invites self-correction. A level pulse is enough |
| LLM post-correction of the transcript | Adds 3-8 s and risks "correcting" the student's real mistakes, which undermines the evidence quotes |
| Big prompt rewrites, model swaps or refactors today | Prompts are evaluated byte for byte; untested changes the night before are how demos break |
| More tools in the Tools tab | Already 7. Polish and voice-enable instead |

---

## 6. Top 5 improvements (if you do nothing else)
1. **C1 fix** in `language.ts`, plus a fixture test and an eval run. *The demo can fail outright without it.*
2. **Talk latency:** cap the speech line at about 2 s and the clip wait at about 2.5 s; defer memory learning; cache Piper.
3. **The demo-reliability package:** Studio awake, balances checked, golden signed-in session, earbuds, Android, hotspot, a backup recording.
4. **Links:** a User-Agent, honest errors, and rejecting empty pages. Drop the YouTube claim if it's still blocked.
5. **Guest reload, and doubt variants:** two 30-minute fixes that remove two easy off-script failures.

---

## 7. Recommended final direction

**Position:** *"Rewise is the reverse of an AI tutor: you teach, it checks. You explain a chapter out loud in however you naturally talk (Hinglish, Marathi-Hindi, Tamil-English), and Rewise shows you, in your own words, what you've really understood, what you've got wrong and what's missing. Then you talk it through."* The user is a Class 8-12 student revising alone, often first-generation and often on a shared family phone (Wispr and Scaler's own "Bharat" framing).

**Why voice wins:**
- Explaining out loud is retrieval practice and self-explanation, the two techniques with the strongest evidence.
- Typing hides gaps: you can't copy-paste understanding.
- Indian students think in code-mixed speech that no keyboard workflow captures.

**What makes Rewise defensible (Round 2):**
- (1) It grades code-mixed speech with quoted evidence, not vibes.
- (2) Board and syllabus alignment.
- (3) Per-student memory: what they confuse, how they're misheard.
- (4) Over time, a dataset of real misconceptions by chapter and region that PW or Byju's doesn't have from Q&A logs.

**Business answer:** free for students (a few sessions a day), about ₹49-99/month for unlimited sessions, and B2B for coaching centres and schools (a teacher sees class-wide gaps). Unit cost: about 377 Neurons per report on Workers AI, or near zero on owned hardware.

**Name the risks first (Round 2):**
- mis-grading (show the C1 fix and the golden eval);
- ASR on code-mixed speech (show the measurements);
- minors' data (no transcript stored for guests; delete account; DPDP compliance);
- cost per session;
- connectivity (the offline queue);
- the Studio as a single point of failure (automatic fallback);
- the Piper Hindi voice licence (CC BY-NC-SA: replace it before charging money).

**After the finale:** go deeper, not wider. A spaced gap-closing loop, voice-first practice and a parent/teacher progress view. Fix and verify each language with real speakers before claiming it.

---

## 8. Roadmap for the 4-6 hour build

Owner deploys only. Every item ends with `npm run check`, then the owner deploys and re-tests live.

| Time | Work | Who |
|---|---|---|
| 0:00-1:15 | **C1 fix + fixture test + `npm run eval`** | Dev A |
| 0:00-1:15 | **Talk latency** (`tutor.ts:64`, `voice.ts:104`, `engine.ts:533`, `firstMs` log) | Dev B |
| 0:00-1:00 | Demo runbook, golden-session script, pitch outline (§7 and notes/04), Google consent branding | Non-dev |
| 1:15-2:15 | **Links** (UA, honest errors, empty-digest rejection) + **guest reload** + **doubt variants** | Dev A / B |
| 2:15-2:45 | `npm run check`; **owner deploys**; live smoke test with `civics.ogg` (C1), a Hinglish Talk (time the first word), a Wikipedia link, a guest reload | All |
| 2:45-4:00 | High-value if green: partial report (F2), the "did you mean" line, typed-turn fix, privacy copy, deep health probe. **Stop adding at 4:00** | Devs |
| 4:00-5:00 | Golden session on the demo phone, Piper cached, backup screen recording (the full 3-minute flow), 2 full rehearsals with a teammate playing an off-script judge | All |
| 5:00+ | Buffer. Fix only what the rehearsal broke | — |

**If time is shorter (about 3 h):** do items 1, 2 and 6, plus the link User-Agent line. Skip everything else.

**Demo script** (3-4 minutes, full version in notes/04):
1. Hook (20 s).
2. A live 45 s Hinglish explanation with one planted misconception and one "doubt" (earbuds; show the pulse, not text).
3. The report: point at the quoted "Wrong" and give one sentence on the evidence check.
4. **Talk it through**: ask the doubt, interrupt with "ruko, short mein batao".
5. One "under the hood" slide: the deterministic checks, the deadline, the fallbacks.
6. The risks, named first.

Say the name as "Re-wise" (the video's voice-over sounds like "Revise").

---

## 9. Facts versus recommendations

The research facts are cited with URLs in notes/03a and 03b:
- the Dấu, Pulse and Mechanica wins at OpenAI Build Week;
- HiveMind (TreeHacks Education);
- Dyscover (Wharton);
- GibberLink (ElevenLabs);
- Wispr's stated values;
- Bastani et al. (PNAS 2025);
- Roediger & Karpicke;
- voice latency targets;
- India market numbers.

Everything in §§5-8 is my recommendation, based on those facts and on the TESTED findings. The official finale date is **13 Dec (24 h, Scaler Bengaluru)**; confirm the demo slot.

---

## 10. Implementation status (2026-12-13, deployed)

Committed to `main` and deployed (docs/RUNLOG.md has the versions). `npm run check` is green (typecheck, lint, 1,250 unit tests). The "Live re-test" column is what to check by hand on a phone.

| Item | Status | What changed | Live re-test after deploy |
|---|---|---|---|
| **C1** Hinglish graded all missed | Done, verified on the real model | `core/language.ts`: an English word tagged with a language this session writes in its own script (Hindi in Devanagari) counts as English. This keeps Romanised Tamil and Bengali tags. Fixture moved to `fixtures/segments/c1-civics-real.json` with a unit test. The real C1 request through the pipeline on the Studio (twice): 5 solid, 1 partial, 1 wrong ("laws apply to the whole country" caught), 7 of 7 quotes exact | `Test audios/civics.ogg` as a signed-in Class 9 CBSE student |
| C1(c) defence | Done | `pipeline.ts`: if at least 2 and more than half of a topic's quotes are not in the transcript, the topic is asked once more ("copy quotes verbatim, in the transcript's script"). If they still fail, the topic is "Not checked yet", never a silent all-missed | — |
| **C4** Talk latency | Done | `tutor.ts`: speech line capped at 2.5 s (measured on the Studio: 0.9-1.9 s when free, 18 s when busy). No speech lines when the backup model wrote the reply (`onBackup` from `fallback.ts`). `firstMs` and `backup` logged in `tutor.done`. `voice.ts`: clip wait 8 s → 2.5 s, and after one late clip the rest of that reply goes to the phone voice. `engine.ts`: with a live model, memory learning waits 90 s, or until the Talk sheet closes (demo mode still learns at once; the report's "What Rewise learned" card was removed on 2026-12-13) | Time a Hinglish Talk turn; check `firstMs` in the Worker logs |
| **C5/C6** Links | Done | `link/fetch.ts`: sends `RewiseBot/1.0` as the User-Agent (Wikipedia returned 403 without one, 200 with it). 404/410 → "couldn't find that page"; other 4xx → "That site doesn't let Rewise read it. Add a photo or PDF…" (not retryable); 408/429/5xx stay "try again". `app.ts`: a link digest with no facts → "That page has no study content…" | Checked live after deploy: Wikipedia now reads (71 facts); `example.com` is refused as no study content. **YouTube fails** (no video's captions could be read, even a captioned one, from this Mac or the Worker), so the screen no longer offers it, and a pasted YouTube link says "couldn't read this video's captions. Add a photo or PDF…" instead of "try again". Toppr and BBC still to check by hand |
| **C7** Guest reload | Done | `engine.ts` + `browser-deps.ts`: a `sessionStorage` visit mark. A reload keeps the guest's report; a new tab or relaunch clears it. A guest's session list now shows this visit's sessions (it was always empty, so even a kept report couldn't be reached), as the guest empty state already promised ("sessions last until you close Rewise"). The e2e test was updated to match | Pull to refresh as a guest |
| **C3/C9** Doubt variants | Done | `shared/doubt.ts`: डाऊट, डाऊट्स, தவுட், தவுட்டு (+ negations). A lone "Down." starting a segment, followed by a question, parks a doubt. The other forms the report listed were already there | Say "Doubt." alone, then a question |
| **F2** Partial report | Done | A failed topic becomes "Not checked yet · Check again". A failed doubts pass gets the fallback answer. The report fails only when no topic is checked. The copy now reads "Rewise couldn't finish checking…" | — |
| "Did you mean" in Talk | Done, manual runs on both models | One line in the tutor prompt: a key term that makes no sense in the subject ("MT" in a civics talk) is checked first. Before the change, Workers AI answered "MT" as if it were MLA; after it, both models ask, and both still answer "MLC" directly. **The golden evals don't cover the tutor prompt** | One misheard abbreviation in Talk |
| Keyterms for Talk | **Not built** | Deepgram accepts `keyterm` with `language=multi`, but in a test on the fixture audio the boost fixed the misheard term in only 2 of 6 list setups (the English model fixed it every time). The report's condition ("flag off if unsure") applies | — |
| **C12** CBSE 9 syllabus | Done | The documents open fine from India, and the reader handles all four of them on the Studio, so the Worker's own download or PDF conversion is the likely failure (not confirmed: no Worker logs). CBSE Class 9 and 10 now ship with the Worker (`syllabus/bundled.ts`, made by `scripts/bundle-syllabus.ts` from the board's 2026-27 PDFs) and are used whenever nothing fresh is cached. The input cap went from 48k to 80k characters (Class 9 Science lost "Sound" at 48k) | Profile: CBSE + Class 9 shows the syllabus at once |
| C11 Typed Talk turn | Done | A turn over 2,000 characters keeps its end (the question). A turn sent again after a failed reply is stored once. The 2,000-character input limit was replaced by a visible note | — |
| C10 Notes check | Done | Reopening a report restores the notes it was checked against, so the Notes tab, its tools and Talk all see them | Reopen a notes-backed report |
| F9 / C14 Privacy | Done | The copy now says words go to Rewise's AI and the transcript is kept only on the phone. Sign-out takes the account's sessions, transcripts, conversations, memory and library off the phone (`account/local-data.ts`); the account keeps its reports and memory | Signing out now wipes the phone's sessions: **after recording the golden session, keep the demo phone signed in** |
| F4/F11 Paid routes | Done | Spending routes refuse a request another website sends (Origin / `Sec-Fetch-Site: cross-site` → 403). Workers AI 4006 → "Rewise has reached its daily limit… try again after 5:30 am" for reports and Talk | — |
| F5 Health probe | Done | `GET /api/health?deep=1` → `{ studio: up/down/not-configured, studioMs, analysis, workersAi }`, using the gateway's own `/health` with a 3 s timeout | Open it 30 minutes before the slot |
| F14 `.gitattributes` | Done | `* text=auto eol=lf` + binaries. No tracked file had CRLF, so nothing was renormalised | — |
| §5.6 Demo package, C13 | Team's job (no code) | — | Runbook in §5.6 |

Changed behaviour to watch: CBSE 9 and 10 sessions now always carry the syllabus block in their prompts (before, it was mostly missing). That is the designed behaviour, but the golden evals don't cover it, so watch the first few live CBSE reports.
