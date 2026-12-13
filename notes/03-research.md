# 03 — Research synthesis

The detailed, URL-cited research is in two files written by research subagents. I read both in full:
- **notes/03a-research-hackathon.md**: the official hackathon facts, the Education track, judging frameworks, 7 winning projects and what each teaches.
- **notes/03b-research-competitors.md**: about 25 competitors, voice-first interaction principles with latency numbers, learning science, Indian market context, and a table of what to adapt.

Every bullet below is tagged **FACT** (from a cited source in those files) or **REC** (my recommendation).

## A. Where Rewise stands in the market
- FACT: none of the big study modes runs Rewise's loop: ChatGPT Study Mode, Gemini Guided Learning (in Google Classroom since 4 Nov 2026), Claude learning mode and NotebookLM's Learning Guide. In all of them the AI asks and the student answers short turns. Indian edtech AI (PW AI Guru, Doubtnut, Jio Embibe, Bodhan AI) mostly *answers doubts*.
- FACT: the "explain it back" idea itself already exists in small English-only iOS apps: FeynmanStudy ($479.99/yr premium), Feynman AI, Blurt and Blurtr, EchoPal. They have no syllabus grounding, no code-mixed input, and no traction data.
- REC: **the moat is not the LLM**. It is the combination of:
  - (a) messy Hinglish and Indian-language speech in;
  - (b) quote-backed, verifiable verdicts;
  - (c) board and syllabus alignment;
  - (d) per-student memory and doubt parking;
  - (e) a free or cheap Android PWA.

  (b) and (a) are where Rewise is strongest today, and also where the live audit found the most damaging bug (C1). Fix C1 and the moat story holds.
- FACT: the biggest distribution threat is PhysicsWallah (about ₹2,799/yr for Class 10, voice doubts already, 1.5M AI users in 2 months). REC: position Rewise as the habit *between* lectures, for any board. Don't compete on content.

## B. What the voice-first leaders teach (and how Rewise measures up, TESTED in notes/01)
| Principle (FACT source in 03b) | Rewise today | REC |
|---|---|---|
| Keep explaining uninterrupted, give feedback after (Duolingo Lily, which doesn't correct during the call) | ✅ tap-to-stop, report after | Keep it |
| Don't stream a live transcript while the user speaks (Wispr) | ✅ hidden behind Peek | Keep Peek hidden by default. The video's 40 s black screen needs a level meter or "hearing you" pulse, not words |
| Backchannels ("haan", "mm-hmm") must not interrupt (ElevenLabs, Deepgram) | ✅ "हम्म" ignored in Talk | — |
| Barge-in on content or "stop" (Gemini Live) | ✅ "रुको रुको" stopped Rewise mid-sentence | — |
| **First audio under about 800 ms**; human turn gaps about 200 ms; Wispr budgets 700 ms in total | ❌ **median about 7 s** (4.3-14.8 s) to Rewise's first word; the 0.5-1.4 s chime helps | Critical, see REPORT §Talk latency |
| Flag what to review using uncertainty (Wispr) | ❌ "MP" heard as "MT", answered as "MLC" with full confidence | Use Deepgram word confidence: "Did you mean MP?" |
| Fix transcription inline (Blurtr) / quote the user (Granola grey vs black) | ✅ "You said: …" quotes. ❌ no "that's not what I said" | High value (trust) |

## C. Learning science (FACT in 03b §3) mapped to Rewise
- **Retrieval practice** and **self-explanation** are the core loop. ✅ This is Rewise's scientific foundation and should be the first line of the pitch ("explaining from memory is the #1-rated study technique; rereading is the lowest").
- **Illusion of explanatory depth** (Rozenblit & Keil; also in children): explaining exposes what you don't know. ✅ It is the product's reason to exist.
- **Bastani et al., PNAS 2025**: an unguarded AI tutor raised practice scores by 48% but *lowered* exam scores by 17%. ✅ Rewise makes the student produce first; the exam-ready answer comes only after. Keep it that way, and say so in Q&A.
- **Spacing** is the biggest gap. ❌ There is no "re-explain the gaps in 3 days" loop. The "Pick up where you left off" card is a start. REC: post-finale, a voice "re-explain only these gaps" session.
- **Confidence before feedback** (hypercorrection): ❌ none. REC: optional, a one-tap "how sure are you?".
- **Notes closed while explaining** (Koh et al. 2018). REC: the notes check stays *after* the explanation. Rewise attaches notes before, but only for checking, which is fine; add a one-line "keep your notes closed while you explain".

## D. India context (FACT in 03b §4)
- 24.7 crore school students; about 44 lakh CBSE Class 10/12 candidates in 2026; **two Class 10 board exams a year from 2026**, so two revision seasons.
- About 90% of rural teens have a smartphone at home, but only 27-38% own one, so **design for a shared parent phone**. TESTED: sign-out hides the data in the UI but leaves it in local storage.
- Price anchor for a single-purpose app: ₹0-99/month. Wispr's own India learning: small top-ups, "products that just work… even my father can do it".
- Deepgram's own Hinglish article reports a 27-70% WER range. My tests on TTS Hinglish were far better, but real recordings were worse. Grading must be concept-level, and Rewise's evidence design must tolerate script and tagging quirks (C1).

## E. Recommendations *against* (REC, backed by 03b §5)
Each would bloat the product or work against its learning model:
- two-host podcast or Audio Overview;
- avatars or video calls;
- flashcard decks;
- leaderboards;
- accent or pronunciation scoring;
- a photo-a-question doubt solver;
- a live transcript while explaining;
- more tools in the Tools tab.
