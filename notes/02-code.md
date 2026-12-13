# 02 — Code and technical findings

The full architecture audit (subagent, read-only, every claim checked against the code) is in **notes/02a-code-audit.md**. This file holds what I found myself while testing the live app, cross-checked against the code. Findings are numbered C1… so REPORT.md can refer to them.

## C1 — CRITICAL — A real student's correct Hinglish explanation is graded "all missed" — TESTED (reproduced 3 times), cause traced in code

**What happened (live, account revise-audit+1, Class 9 CBSE, profile language Hindi):**
- Input: the real recording `Test audios/civics.ogg`. A student explains state government in Hinglish: constituencies, MLAs, majority, ruling party, Chief Minister, ministers, the assembly debate. They also make two wrong claims: state laws "apply to the whole country", and MLAs "build roads themselves".
- The app's transcript (read back from IndexedDB) is accurate: 10 segments, about 233 words (screenshot `a07-civics-real-report-full.png`).
- **Report: "6 missed · Starting out".** All six points were marked missed, including "Each MLA is elected to represent one constituency", which the student clearly said. No "You said" quotes, no wrong claims caught. The doubt was caught and answered well.

**Isolating the cause (each line is one live call to `/api/analyse`):**
| Input | Result |
|---|---|
| App's exact segments **with** Deepgram `words` (+ CBSE curriculum), as the app sends them | 6/6 missed (same as in app) |
| App's exact segments with `words`, no curriculum | 6/7 missed, 1 solid |
| App's exact segments **without** `words` (+ CBSE) | **5 solid, 1 partial, 1 wrong, 1 missed**: correct, and the "laws apply to the whole country" error is caught |
| My own Deepgram transcript of the same audio, re-split, no `words` | 2 solid, 2 partial, 1 missed, 1 wrong: sensible |

**Mechanism (traced in code; the last step is PLAUSIBLE, since I can't see the Worker's logs):**
1. Deepgram `language=multi` tags *every* word in this real Hinglish speech as `hi`, Latin-script English words such as "state", "government", "majority" included. Stored session: `language: {words: 233, mix: [{lang: "hi", share: 1}]}`.
2. `languageProfile()` in [src/core/language.ts:159-178](../src/core/language.ts) deliberately lets a non-`en` provider tag beat the script for a Latin word (`tag !== "en" && isLatin(w.text) ? tag`), so the session measures **100% Hindi**.
3. `languageRule()` in [src/server/analysis/prompts.ts:111](../src/server/analysis/prompts.ts) then says "Hindi, with hardly any English. Write in Hindi… in Roman script, never in Devanagari". The topic prompt also says evidence must be an *exact substring* of the (Devanagari) transcript.
4. The two instructions conflict. The most likely result is that quotes come back romanised, or none come back. The evidence check (`checkTopicEvidence`, [pipeline.ts:301+](../src/server/analysis/pipeline.ts)) and `toKeyPoints` ([pipeline.ts:270-296](../src/server/analysis/pipeline.ts)) then turn every verdict without a valid quote into **missed**.

**Why this matters most:** real Indian students speak exactly like this, Devanagari-heavy Hinglish. TTS Hinglish was tagged 82% hi / 17% en and graded fine, which is why the TTS tests and the team's own tests don't catch it. A judge who speaks Hinglish naturally may get an "all missed" report on a correct explanation. That's the worst possible demo failure, and it undermines the core value proposition.

**Fix (S, about 1-2 h, low risk):**
- (a) In `languageProfile`, count a Latin-script word as `en` unless it is on the Romanised-Hindi list, whatever Deepgram's tag says. Deepgram tags per utterance, not per word, in practice.
- (b) In the topic and doubt prompts, say explicitly: "evidence is always copied in the transcript's own script, even when you write corrections in Roman script".
- (c) Defence in depth in the evidence check: before rejecting a quote, try matching after transliterating both sides to a common Roman form, or after comparing the Latin-only tokens. Never silently turn a whole topic into missed. If more than half of a topic's quotes are rejected, retry once with a "quote verbatim in Devanagari" nudge, or show it as "Couldn't check: try again".
- (d) Add the real `civics.ogg` transcript (with its `words`) as a golden eval case.

## C2 — Deepgram drops words, often exactly the key terms — TESTED (54 + 28 clips)
See notes/01-product.md §Transcription for the table. "inertia", "chlorophyll", "law", "Pythagoras", "pores" and even "Doubt" were **dropped entirely**, not misheard. This happens at English↔Hindi switches and sometimes in pure English. No `keyterm` prompting is used (the token URL shows `model=nova-3&language=multi&…&endpointing=100&utterance_end_ms=1000` and no keyterms). The analysis prompts already forgive "mangled technical terms", but a **dropped** term can't be credited, so a correct student loses points.

## C3 — "Doubt" said alone is heard as "Down." — TESTED
`U1_short_doubt` (1.9 s, en-IN voice) → transcript "Down.". With `endpointing=100` a single word is a whole utterance, and the bare keyword is the most likely way a student uses it. The doubt-in-own-words path catches longer phrasings. Fix: add "doubt" plus its native-script spellings as keyterms, and treat "down"/"daut"/"dout" right before a question as the cue (src/core/doubt.ts).

**Precise fix for C1(a), checked against the code (`src/core/language.ts:173-174`).** `classifyWord` already returns `"hi"` for words on the Romanised-Hindi list and `null` for shared words, so only plain English words reach `seen === "en"`. Today, for those words, *any* provider tag wins (`seen === "en" || …`). The change is to let the tag win only when it names a **Latin-script language** (es/fr/de/pt…, i.e. not one of the `SCRIPTS` languages: hi, bn, gu, ta, te, kn, mr, pa, ml, ur…). Then "state"/"government" tagged `hi` count as `en`, while Romanised Hindi is still `hi` through the list. This is the same input I replayed live (Latin words re-tagged `en`), which produced the correct report. It needs one unit test that uses the fixture `notes/fixtures/c1-civics-real-with-words.json`.

---

## Findings C4-C14 (from live testing, cross-checked against the code)

### C4 — Talk replies take about 7 s to start (median; 4.3-14.8 s) — TESTED
Measured from the end of the student's speech to Rewise's first spoken word, over 8 voice turns (notes/01 §3e). Contributors, in order of likely size:
- (1) The Hindi-voice re-spelling call per sentence, serial, with an 8 s timeout (`tutor.ts:64`, 02a F1).
- (2) On a new phone the Piper voice is still downloading: each sentence waits `CLIP_TIMEOUT_MS = 8000` (`voice.ts:104`) before the phone voice reads it. That's why sentences came about 8.5 s apart in the first reply.
- (3) The memory-learning call competing on the Studio (F3).
- (4) The turn-end wait of 0.7-2.2 s (by design).

The 0.5-1.4 s "heard you" chime is good. Fix: see REPORT §Critical-2.

### C5 — Links students actually paste all fail — TESTED
Wikipedia, BBC Bitesize, Toppr and YouTube all return 502 "couldn't load that link. Try again in a moment" in under 1 s. `src/server/link/fetch.ts:83-87` sends only `accept` and `accept-language`, with no `user-agent`. The syllabus fetcher *does* send one (`syllabus/service.ts:175`, "Rewise syllabus reader"). Many sites (Wikipedia's policy requires a descriptive UA) refuse requests without one. The fix is one header (e.g. `"user-agent": "Mozilla/5.0 (compatible; RewiseBot/1.0; +https://rewise.playpaperclip.workers.dev)"`). Then re-test each site live. YouTube may still need its transcript path (`youtube.ts:144`). The message should not say "try again" for a 4xx.

### C6 — Useless pages are attached as notes — TESTED
`example.com` and an ncert.nic.in navigation page were accepted, and the attached note reads "no study content". The digest should be rejected (with "That page has no study content Rewise can use") when it has no facts or topics.

### C7 — A guest's report disappears on page reload — TESTED
`forgetEarlierVisits()` (`engine.ts:990-1006`) runs at every app start without an account and deletes every analysed session. A reload is a "start", so pull-to-refresh, a PWA update prompt, or Android discarding the tab wipes the report the student just got. Fix (S): mark the visit in `sessionStorage` (which survives a reload but not a new launch, tab or PWA relaunch) and skip the wipe when the mark exists.

### C8 — Notes narrow the report and hide misconceptions — TESTED (1 run)
With the Newton notes PDF attached, the spoken "heavy objects fall faster" was not flagged. Without notes it was. The topic prompt with material (`formatMaterial`, `prompts.ts:255`) appears to anchor key points to the notes. Wrong statements outside the notes should still be reported. Changing the prompt needs an eval run (prompts are measured byte for byte), so this is High-value, not Critical.

### C9 — "डाऊट" (Marathi spelling) and other variants are not doubt keywords — TESTED
`src/shared/doubt.ts:41` has "डाउट" but not "डाऊट". Deepgram writes Marathi speech as "डाऊट". Tamil came back "தவுட்", Kannada "Doug", and bare English "Down." Fix (S): add डाऊट, டவுட்/தவுட், ಡೌಟ್, ডাউট, డౌట్. Treat "down"/"dout"/"daut" as a cue only when a question follows (to avoid false parks).

### C10 — Notes check says "made from what you said alone" on a notes-backed report — TESTED
After reopening a report built with notes, the Notes check tool contradicts the report's "From your notes" tags. It is likely that the reopened report doesn't carry `material` into the resource request (not traced to the line).

### C11 — Talk: a long typed turn loses the question; a retry duplicates the turn — TESTED
- `TALK_TURN_MAX_CHARS = 2000` (`config.ts`) keeps the *start* of the text. The question at the end was cut off. Keep the end, or refuse with a visible count.
- After a network failure and Try again, the student's turn appears twice in the conversation.

### C12 — CBSE Class 9 syllabus never loads — TESTED
The profile shows "couldn't be read" → "Reading…" → "couldn't be read" an hour later. The background warm-up (`app.ts:192`, `waitUntil`) apparently fails for this board and class. The commonest board and class gets no syllabus grounding. The demo video also showed "official syllabus: **English**" for photosynthesis (V2). Check the source URL in `syllabus/sources.ts` for CBSE 9 and what the D1 cache holds (not traced further: it needs Worker logs).

### C13 — Google consent names "playpaperclip.workers.dev" — TESTED (to Google's page)
The OAuth consent screen has no app name or logo configured, or the app is unverified. Fix in Google Cloud Console (no code): app name "Rewise", logo, and support email. Verification may take days, but the app name shows immediately for test users.

### C14 — Smaller trust issues — TESTED
- The Talk opening mixes Devanagari and Roman in one sentence.
- The recap addresses the student as "tu".
- Gap fix stated Newton's third law backwards (on the very point it was fixing).
- After sign-out, IndexedDB still holds the previous student's report, memory and conversation (hidden from the UI). This matters on a shared family phone (notes/03b §4).
