# 04 — Hackathon fit: requirements, judging, demo plan

Sources: the weights the owner pasted (authoritative); notes/03a (official page https://hackos.scaler.com/wispr/, press releases).

## Facts that matter (from 03a)
- The event is **"India Runs on Voice"** (Scaler × Wispr Flow). The official page lists the finale as **13 Dec, 24 h, Scaler Bengaluru**: "Shortlisted teams build and demo in person, in front of Wispr leadership, AI founders and investors" (Nexus, Together Fund). ⚠️ The team says "tomorrow", so confirm the demo slot on Discord. If judging falls within the 24 h window, the build time is shorter than assumed.
- **Education track brief (official, one line):** "e.g. spoken quizzes in a student's own language", which "unlocks Learning for first-generation students". Organisers stress **Tier 2/3** and getting away from "English-first, typing-led". Rewise is squarely on-brief.
- No rule requires calling a Wispr API. The *building* is meant to be "hands-free with Wispr Flow", so be ready to say how Flow was used.
- Wispr's values (Kothari, Wispr blog): first-try accuracy ("every mistake feels like a paper cut"), depth over breadth, high-frequency habits, Hinglish, privacy, ₹10 top-ups.

## Self-assessment against the weights (my estimate, today, before fixes)
| Criterion | Weight | Now | After the critical fixes | Why |
|---|---|---|---|---|
| **Build depth** | 50% | **8/10** | 8.5 | Genuinely deep: evidence-checked quotes with fuzzy repair; verdicts from per-idea "needs"; a 100 s deadline with partial reports; a fallback from the Mac Studio to Workers AI with breaker and budgets; language-mix measurement; on-device Piper with script re-spelling; a barge-in echo guard; turn-end shaped by the last word; syllabus scraping and caching; memory with "hearing" notes; offline queue; 1,213 unit tests and 2-engine e2e; golden evals (70/75). **Most judges won't see any of this unless it's shown.** |
| **Live reliability** | 20% | **4/10** | 7 | C1 (correct Hinglish → all missed), Talk's 7 s silences, every common link failing, a guest report lost on reload, the syllabus not loading for CBSE 9, a Studio dependency. Off-script mentors will hit at least one of these |
| **Voice-first flow** | 15% | **6.5/10** | 7.5 | Capture is pure voice and Talk is a real spoken conversation with barge-in. But the report and all 7 tools are tap-and-read; practice answers are typed or tapped; the recap is the only other audio |
| **User fit for voice** | 15% | **8.5/10** | 8.5 | Clear user (a student revising alone the night before), a real pain, and *why voice wins* is backed by learning science (explaining = retrieval + self-explanation) plus the code-mixed reality typing can't capture |
| Round 2: Problem and market | 25% | 7 | — | Big, well-defined market. Needs the numbers (03b §4) and a pricing answer |
| Round 2: Edge and moat | 25% | 6 | — | Must answer "why not ChatGPT voice?" and "what if PW adds this?" Moat = Hinglish evidence grading + syllabus + memory + misconception data |
| Round 2: Technical depth | 25% | 8 | — | As above |
| Round 2: Risks | 25% | 5 → 8 if prepared | — | Name them first: mis-grading (and show the C1 fix and the eval), ASR on code-mix, minors' data, cost per session, connectivity, the Studio as a single point of failure, the Piper Hindi voice being non-commercial (CC BY-NC-SA) |

## What the winners did that Rewise should copy (03a §2.3)
- **Dấu / Pulse (OpenAI Build Week):** deterministic, auditable logic plus an LLM coach, and "try again" when evidence is weak. → Show the **evidence-quote check** on screen: "every verdict must quote your exact words; code checks the quote exists; no quote, no verdict". That is Rewise's Dấu moment. It also means C1 must be fixed, because today the check is what *causes* the all-missed failure.
- **HiveMind (TreeHacks Education):** "students struggling silently". → Rewise's line: "the gaps you don't know you have".
- **Dyscover (Wharton):** judges tired of "another student tutor". → "Rewise is the reverse of a tutor: you teach, it checks."
- **GibberLink:** one unforgettable moment. → A live Hinglish explanation with a planted misconception, caught and quoted back, then "ruko ruko" interrupting the tutor.

## Demo plan (3-4 minutes; REC)
1. **0:00-0:20, anchor.** "Rewise checks whether you actually understand a chapter by listening to you explain it out loud, in Hinglish or any Indian language mixed with English. For the 70% of Indian students who revise alone the night before." (Fix the brand pronunciation: "Re-wise".)
2. **0:20-1:30, live explanation** (Hinglish, 45 s, with one planted misconception and one "doubt"). Use earbuds. Show the level pulse, not words.
3. **1:30-2:15, report.** Point at one "Wrong" with "You said: …" and the Hinglish correction. One sentence on the evidence check.
4. **2:15-3:00, Talk it through.** Ask the doubt aloud, interrupt with "ruko, short mein batao", and show it stop.
5. **3:00-3:30, under the hood.** One diagram: deterministic vs LLM vs fallbacks. Name what breaks first and how it's handled.
6. **Backup.** A screen recording of steps 2-4 from that morning, a signed-in "golden" session already on the phone, and a hotspot.

## Pre-stage checklist (REC; mostly from 02a §5 plus my tests)
- [ ] Mac Studio: `caffeinate -dimsu`, tunnel as a service, `npm run smoke:live`, and one report through the live site 30 min before the slot.
- [ ] Workers AI Neurons left (resets 05:30 IST) and Deepgram balance.
- [ ] The demo phone has the Piper Hindi voice downloaded (open a recap once), is signed in, has a golden session, and has earbuds.
- [ ] Profile language on the demo account set to match the speaker (avoids Gujarati or Kannada script surprises).
- [ ] Don't paste Wikipedia or YouTube links on stage unless the User-Agent fix is deployed and re-tested.
- [ ] Never reload as a guest after a report (C-guest-reload), or demo signed in.
