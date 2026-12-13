# 03b: Competitors, voice-first patterns, learning science, India context

Research date: 2026-12-13. Each claim is tagged **RESEARCHED FACT (url)** or **INFERENCE**. **NOT FOUND** means I searched and found no reliable source. Most product facts come from vendor pages or press coverage. Few are independently verified, and I say where a source is weak (a competitor's blog, an app-store listing, a single undated report).

---

## 0. Bottom line

- **INFERENCE:** No major player ships Rewise's core loop: the student explains a topic aloud, unprompted, in Hinglish or another code-mixed language, and gets a per-topic verdict checked against the Indian board syllabus. The big labs' "study modes" all run the other way. The AI asks and the student answers short turns (Socratic tutoring). Indian edtech AI is mostly doubt-solving, where the student asks and the AI answers.
- **INFERENCE:** The closest direct competitors are small iOS "Feynman" and "blurt" apps (§1.5). They are English-first, have no syllabus grounding, and are thinly evidenced. The closest adjacent threats are free general tutors: ChatGPT Go was free in India for a year, Gemini Guided Learning is free, and NotebookLM is free. A student could get a rough "explain it back" from any of them with a prompt. Rewise's moat has to be the specific loop and the India fit, not the LLM.
- **INFERENCE:** The learning science backs the core loop strongly, retrieval most of all, and explaining without notes is what triggers retrieval. The biggest missing piece is **spacing**: scheduled re-explanation of the topics marked "missed" or "wrong".

---

## 1. Edtech competitors

### 1.1 Big-lab "study modes" (Socratic tutors; the AI asks, the student answers)

**ChatGPT Study Mode** (OpenAI)
- RESEARCHED FACT (https://techcrunch.com/2025/07/29/openai-launches-study-mode-in-chatgpt): launched 29 Jul 2025 for Free, Plus, Pro and Team users. It is built on custom system instructions, not a separate model. Students can switch back to normal ChatGPT, and parents cannot lock the mode on.
- RESEARCHED FACT (https://techcrunch.com/2025/10/27/openai-offers-free-chatgpt-go-for-one-year-to-all-users-in-india): ChatGPT Go was offered free for 12 months to users in India from 4 Nov 2025. NOT FOUND: whether the offer is still running in Dec 2026.
- RESEARCHED FACT (https://techcrunch.com/2025/11/25/chatgpts-voice-mode-is-no-longer-a-separate-interface/; https://www.digit.in/news/general/chatgpt-voice-now-works-right-inside-chats-with-live-transcripts-check-details.html): Voice moved into the main chat on 25 Nov 2025, with a live transcript in the thread. The old separate mode is still an option.
- Competes with Rewise's core? **Partly.** INFERENCE: a motivated student can prompt "I'll explain X, grade me". Nothing in the product guides them through the loop, keeps a syllabus, holds per-topic memory or parks doubts.

**Gemini Guided Learning and Gemini Live** (Google)
- RESEARCHED FACT (https://blog.google/outreach-initiatives/education/guided-learning/; https://techcrunch.com/2025/08/06/google-takes-on-chatgpts-study-mode-with-new-guided-learning-tool-in-gemini/): launched 6 Aug 2025 and runs on LearnLM. It breaks problems into steps and checks in along the way. Quizzes, flashcards and study guides were limited to users 18+ at launch.
- RESEARCHED FACT (https://workspaceupdates.googleblog.com/2026/11/educators-can-now-add-guided-learning-to-assignments-in-Google-Classroom-to-help-students-get-extra-support.html): since 4 Nov 2026, teachers can attach Guided Learning to Google Classroom assignments.
- RESEARCHED FACT (https://support.google.com/gemini/answer/15274899; https://9to5google.com/2025/04/07/gemini-live-camera-screen-sharing/): Gemini Live lets you interrupt mid-answer to add detail or change topic, and it can share your camera or screen. RESEARCHED FACT (https://gemini.google/in/overview/gemini-live): available in 45+ languages.
- RESEARCHED FACT (https://blog.google/intl/en-in/products/start-the-academic-year-with-one-year-of-gemini-on-us/): Indian college students (18+) get a free year of Google AI Plus. This does not cover school students.
- Competes? **Partly**, same reasoning as ChatGPT. INFERENCE: once Classroom integration reaches Indian schools, Gemini becomes the default "AI tutor that's already there".

**NotebookLM** (Google)
- RESEARCHED FACT (https://blog.google/technology/google-labs/notebooklm-new-features-december-2024/; https://support.google.com/notebooklm/answer/16212820): Audio Overviews have an Interactive mode where you tap "Join", a host calls on you, and you ask a question. It is English only, works only on newly generated overviews, and Google warns of speaker-switch glitches and a delay after tapping Join.
- RESEARCHED FACT (https://blog.google/technology/google-labs/notebooklm-student-features/): Sep 2025 added flashcards and quizzes with an "explain" button for wrong answers, plus a "Learning Guide" chat style that asks probing, open-ended questions.
- What it does exceptionally well: grounding in *your* sources, with citations. INFERENCE: Rewise's "check against your own notes" is the same idea, and NotebookLM sets the bar for showing citations.
- Competes? **Adjacent.** The student consumes the material. NotebookLM never asks the student to produce a free explanation and grades it.

**Learn Your Way, Learn About and LearnLM** (Google)
- RESEARCHED FACT (https://research.google/blog/learn-your-way-reimagining-textbooks-with-generative-ai/; https://arxiv.org/abs/2509.13348v4): Learn Your Way turns textbook chapters into personalized text, section quizzes, slides with narration, audio lessons and mind maps. In Google's own RCT, it scored 11 percentage points higher than a standard digital reader on a long-term recall test.
- RESEARCHED FACT (https://blog.google/outreach-initiatives/education/learning-in-the-ai-era/): Learn About is a Labs conversational learning companion built on LearnLM, with interactive guides and quizzes. Google said it would open it to teens and add uploads of your own documents.
- INFERENCE: the lesson for Rewise is "multiple representations of the same content". Rewise already has the report, the audio recap and practice questions, so adding more formats is not the priority.

**Claude learning mode** (Anthropic)
- RESEARCHED FACT (https://www.anthropic.com/news/introducing-claude-for-education): announced 2 Apr 2025 for universities. It asks students questions like "How would you approach this problem?" instead of giving answers. RESEARCHED FACT (https://www.engadget.com/ai/anthropic-brings-claudes-learning-mode-to-regular-users-and-devs-170018471.html): later opened to all Claude.ai users as a style.
- Competes? **No.** It is aimed at university students, is text-first, and is not in the Indian K-12 market.

**Khanmigo** (Khan Academy)
- RESEARCHED FACT (https://blog.khanacademy.org/teachers-in-44-countries-now-get-free-access-to-khanmigo-in-english-thanks-to-microsoft-support): Khanmigo for Teachers is free and available in India in Hindi and English (Nov 2024 update).
- RESEARCHED FACT (https://khanmigo.ai/pricing; https://support.khanacademy.org/hc/tr/articles/25921448458893): the learner and parent plans cost $4/month and are available only in the United States.
- RESEARCHED FACT (https://support.khanacademy.org/hc/da/community/posts/38569868648205-Bring-Khanmigo-to-Indian-Students): an Indian student's forum post asks for India-appropriate pricing.
- Strongest feature: the tutor is built into Khan's own exercise content. Competes? **Not today in India.** Indian students have no student access.

### 1.2 Speaking-practice apps (strongest voice interaction design; language learning only)

**Duolingo Max: Video Call with Lily**
- RESEARCHED FACT (https://blog.duolingo.com/video-call): Lily picks up and opens the conversation. Calls last about 1 minute early in the course and up to 3 minutes later. Learners can say "What? I don't understand" or ask her to repeat or slow down. She adjusts to the learner's level and **does not correct grammar during the call**.
- RESEARCHED FACT (https://investors.duolingo.com/news-releases/news-release-details/duolingo-launches-ai-powered-video-call-android): **after** the call, learners get AI feedback on the accuracy and complexity of their answers, plus tips.
- RESEARCHED FACT (https://entrepreneur.com/en-in/news-and-trends/duolingo-to-launch-generative-ai-video-calling-feature-in/483016): Max was reported "starting at INR 99/month" in India. This is a single, undated report.
- What it does exceptionally well: it separates fluency from accuracy. The learner speaks without interruption and the corrections come afterwards. INFERENCE: this is exactly Rewise's "explain freely, report on stop" pattern, which suggests Rewise has the right instinct.

**Speak**
- RESEARCHED FACT (https://speak.com/blog/live-roleplays): Live Roleplays run on OpenAI's Realtime API, and the tutor "responds as fast or faster than a human partner would". Speak says audio-native models can assess pronunciation and prosody, not just the transcript.
- RESEARCHED FACT (https://androidauthority.com/speak-ai-tutor-call-3725246): Oct 2026 AI Tutor Calls run about 8 to 10 minutes, Spanish and English only, on the Premium Plus tier.

**Praktika**
- RESEARCHED FACT (https://techcrunch.com/2024/05/22/praktika-raises-35-5m-to-use-ai-avatars-to-make-learning-languages-feel-more-natural): avatar tutors, a $35.5M Series A, 1.2M monthly active users and about $20M revenue in the prior 12 months.
- INFERENCE: proof that people will pay for spoken AI practice. The avatars are not relevant to Rewise.

**ELSA Speak**
- RESEARCHED FACT (https://educationworld.in/?p=38170): offers Hindi, Bengali, Punjabi, Telugu and Tamil as "mother tongue" settings, to tune pronunciation feedback to first-language influence.
- Weak source (competitor blog, https://engvarta.com/tag/english-pronunciation-apps-2026/): its scoring is criticised as too strict on accents.
- INFERENCE: a warning for Rewise. Never grade Indian-accented English or code-mixing as an error. Grade the content only.

### 1.3 Study and flashcard tools

**StudyFetch (Spark.E)**
- RESEARCHED FACT (https://apps.apple.com/us/app/6663574866): makes flashcards, quizzes and notes from uploads, and Spark.E is a voice-to-voice tutor. The same listing sells "Call Spark.E 1 Hour" as a $7.49 add-on.
- RESEARCHED FACT (https://claude.com/customers/studyfetch): StudyFetch uses Claude.
- Competes? **Adjacent.** The tutor is grounded in your uploads, but it is still a Q&A tutor, not "you explain, it grades".

**Quizlet**
- RESEARCHED FACT (https://prnewswire.com/news-releases/quizlet-launches-q-chat-ai-tutor-built-with-openai-api-301759014.html): Q-Chat launched Mar 2023 as an AI tutor built on the ChatGPT API.
- Weak source (competitor blog, https://quizgecko.com/blog/best-q-chat-alternative): Q-Chat was retired around June 2025. NOT FOUND: a primary Quizlet notice.
- INFERENCE: a cautionary tale. A bolted-on chat tutor did not last, while the structured Learn mode did.

**Anki, RemNote, Knowt**
- RESEARCHED FACT (https://docs.ankiweb.net/faqs/what-spaced-repetition-algorithm): Anki offers FSRS, which needs fewer reviews for the same retention and lets users set a target retention.
- RESEARCHED FACT (https://knowt.com/teachers/free-quizlet-alternative): Knowt offers free Learn, Matching and Spaced Repetition modes.
- RemNote: only competitor comparison pages found (https://www.remnote.com/knowt). NOT FOUND: a useful primary feature review.
- Competes? **No.** These are recognition and cued-recall tools. Their lesson for Rewise is the **scheduler**, not the content (§3).

### 1.4 Indian edtech

**PhysicsWallah (Alakh AI, AI Guru, Gyan Guru)**
- RESEARCHED FACT (https://inc42.com/buzz/physics-wallah-rolls-out-ai-education-suite-garners-1-5-mn-users): launched Dec 2023. AI Guru takes doubts as text, image or speech, and the suite reached 1.5M users in under 2 months.
- RESEARCHED FACT (https://microsoft.com/en-in/aifirstmovers/physicswallah): "Gyan Guru" is described as RAG over PW's own content using Azure OpenAI.
- RESEARCHED FACT (https://www.pw.live/school-prep/exams/pw-udaan-2027-class-10-highlights): the Udaan 2027 CBSE Class 10 batch costs about ₹2,799 for a full year.
- Competes? **Adjacent, and the most dangerous Indian player.** PW has distribution, trust, syllabus-mapped content and a voice input already. INFERENCE: if PW added "explain it back to AI Guru", it would reach far more students than Rewise. Rewise's angle is to be the habit students use *between* PW lectures, and for any board.

**BYJU'S (WIZ: BADRI, MathGPT, TeacherGPT)**
- RESEARCHED FACT (https://byjus.com/press/byjus-launches-byjus-wiz-a-suite-of-cutting-edge-ai-models-for-hyper-personalized-learning): announced Jun 2023. BADRI models per-student "forgetting curves", and TeacherGPT grades student answers and nudges toward the correct answer.
- RESEARCHED FACT (https://inc42.com/buzz/byjus-app-goes-offline-on-play-store): BYJU'S is in insolvency, and its main app was pulled from the Play Store in May 2025 over unpaid AWS bills.
- INFERENCE: not a live competitor. Its legacy is that Indian parents are wary of expensive edtech, which favours a cheap, low-commitment product.

**Vedantu**
- RESEARCHED FACT (https://www.vedantu.com/online-course/class-10-online-courses): Class 10 CBSE/ICSE "Pro Lite" for 2026-27 lists at ₹34,900. NOT FOUND: details of a current AI doubt-solving product.

**Doubtnut and Toppr**
- Weak source (https://www.wikipedia.org/wiki/Doubtnut): Doubtnut was acquired by Allen in late 2023. Its model is photo-a-question → pre-recorded video solution.
- NOT FOUND: a primary source on current Toppr AI features.
- Competes? **No.** These are answer-delivery services, the opposite of Rewise's retrieval-first loop.

**Embibe / Jio Embibe, Smartail**
- RESEARCHED FACT (https://www.jio.com/business/solution/jio-smart-school/teacher/): Jio Embibe has an AI Doubt Bot and test creation.
- RESEARCHED FACT (https://shaastramag.iitm.ac.in/special-feature/mark): Smartail's DeepGrade grades *descriptive written answers* against a rubric and is used in 18 schools, with educators "treading with caution".
- INFERENCE: DeepGrade is the nearest Indian analogue to Rewise's grader, but it is aimed at teachers and grades written answers. The rubric-first design is worth copying.

**Sarvam AI and Bodhan AI**
- RESEARCHED FACT (https://www.sarvam.ai/stories/iim-udaipur; https://news.careers360.com/vit-vellore-institute-of-technology-b-tech-courses-sarvam-ai-translation-hindi-tamil-telugu-mother-tongue-engineering-students): Sarvam's education work is institutional: bilingual curricula and lecture dubbing.
- NOT FOUND: a Sarvam K-12 student tutor.
- RESEARCHED FACT (https://news.careers360.com/iit-madras-bodhan-ai-ai4bharat-launches-four-open-models-indian-languages-digital-public-goods-sovereign-ai-student-teacher-bot): Bodhan AI (incubated at IIT Madras, with AI4Bharat) released a Student Tutor Bot for Classes 6-12 that takes text or voice in 22 Indian languages, as a digital public good.
- INFERENCE: Bodhan is the most direct watch-item on language coverage. It answers questions; it does not grade explanations.

### 1.5 "Feynman" and "blurt" startups (direct competitors to the core)

- RESEARCHED FACT (https://apps.apple.com/us/app/feynmanstudy/id6753349250): FeynmanStudy records an explanation, gives feedback on gaps, asks Socratic follow-ups, then builds adaptive quizzes and spaced-repetition flashcards. Its US listing shows a premium yearly plan of $479.99.
- RESEARCHED FACT (https://apps.apple.com/us/app/feynman-ai-explain-to-learn/id6738237030): "Feynman AI: Explain to Learn": explain aloud or in writing and get feedback on clarity and examples.
- RESEARCHED FACT (https://apps.apple.com/us/app/id6739162816): Einstein AI: speak a topic, then answer voice quizzes.
- RESEARCHED FACT (https://apps.apple.com/us/app/id6745759423; https://apps.apple.com/app/id6747290884): Blurt and Blurtr: speak or type everything you remember, the app compares it with your uploaded material and scores completeness. Blurtr lets you fix transcription errors inline and turns missed points into flashcards.
- RESEARCHED FACT (https://apps.apple.com/tr/app/echopal/id6759845237): EchoPal: reads questions aloud, takes spoken answers and explains mistakes.
- NOT FOUND: any app branded "Teach-back" or "Rubber duck" for students; any funding, traction or efficacy data for the apps above; any of them targeting Indian boards or code-mixed speech.
- INFERENCE: the core idea is validated but commoditised on iOS. Rewise's differentiation has to come from four things: (a) Hinglish and Indian-language input, (b) syllabus-grounded checking, (c) the doubt-parking and memory loop, and (d) a free or very cheap Android PWA.

---

## 2. Voice-first interaction principles

**Latency numbers**
- RESEARCHED FACT (https://www.frontiersin.org/articles/10.3389/fpsyg.2015.00731/full): gaps between human conversational turns are about 200 ms, while planning an utterance takes 600 ms or more, so listeners predict when a turn will end. Most transitions fall between -100 and 500 ms.
- RESEARCHED FACT (https://pubmed.ncbi.nlm.nih.gov/19553212/; summary at https://www.nationalgeographic.com/science/article/pregnant-pauses-and-rapid-fire-how-do-different-cultures-take-turns-to-talk): across 10 languages, people avoid overlap and minimise silence. Mean gaps vary within about 250 ms of the cross-language mean.
- RESEARCHED FACT (https://openai.com/index/hello-gpt-4o/): GPT-4o responds to audio in as little as 232 ms (320 ms on average). The old voice pipeline averaged 2.8 s (GPT-3.5) and 5.4 s (GPT-4).
- RESEARCHED FACT (https://wisprflow.ai/post/technical-challenges): Wispr Flow's budget is transcription plus formatting within 700 ms of the user stopping, split as ASR <200 ms + LLM <200 ms + network <200 ms. "Users get impatient beyond that."
- RESEARCHED FACT (https://developers.deepgram.com/docs/flux/configuration; https://deepgram.com/learn/introducing-flux-conversational-speech-recognition): Deepgram Flux end-of-turn detection is about 260 ms at p50, about 1 s at p90 and about 1.5 s at p95. `eot_threshold` defaults to 0.7, and `EagerEndOfTurn` lets the app start the LLM early.
- RESEARCHED FACT (https://dev.hume.ai/docs/speech-to-speech-evi/configuration/turn-detection): Hume EVI's end-of-turn silence defaults to 800 ms (range 500-3,000 ms), with a separate `min_interruption_ms`. RESEARCHED FACT (https://dev.hume.ai/docs/speech-to-speech-evi/overview): Hume says the EVI API was sunset on 13 Nov 2026.
- INFERENCE: two targets for Rewise.
  - **Recording start/stop feedback:** under 100 ms, purely local.
  - **"Talk it through" replies:** first audio under about 800 ms to feel conversational. Over 1.5 s reads as broken.
  - The **report** is not conversational and can take longer if progress is visible. The repo's current "report within 100 s" bound is a ceiling, not a target.

**Turn-taking and silence**
- RESEARCHED FACT (https://developers.openai.com/api/docs/guides/realtime-vad): OpenAI's `semantic_vad` estimates *semantically* whether the user has finished and sets the timeout dynamically. `eagerness` takes low, medium, high or auto; low gives the user more time.
- RESEARCHED FACT (https://elevenlabs.io/docs/eleven-agents/customization/conversation-flow): ElevenLabs exposes a turn timeout (1-30 s) and "turn eagerness". It recommends **disabling interruptions** when completing the message matters.
- INFERENCE: for Rewise's *explain* phase, end-of-turn detection is the wrong model. Students pause for several seconds to think, and an agent that jumps in punishes retrieval effort. Keep explicit tap-to-stop (as Wispr does with hold or double-tap, https://wisprflow.ai/why-flow). Use low eagerness only in "Talk it through".

**Barge-in and backchannels**
- RESEARCHED FACT (https://support.google.com/gemini/answer/15274899): Gemini Live lets you interrupt to add detail or change topic.
- RESEARCHED FACT (https://elevenlabs.io/blog/interaction-models): short affirmations like "okay" or "mm-hmm" can pass through without triggering a full interruption.
- RESEARCHED FACT (https://deepgram.com/blog/backchannels-vs-interruptions-voice-agents): plain VAD treats "mm-hm" and "wait, stop" the same way.
- INFERENCE: in Rewise's tutor, a student's "haan", "ok" or "hmm" must not cut off the tutor. Only content words, or "ruko"/"stop"/"wait", should. Do **not** add synthetic AI backchannels while the student explains. They add risk (sounding pasted in or ill-timed) for little gain in a monologue task.

**Showing transcripts**
- RESEARCHED FACT (https://wisprflow.ai/post/designing-a-natural-and-useful-voice-interface): Wispr deliberately does **not** stream words while you speak: "often wrong and overstimulating and jarring". It waits, understands, then writes what you meant.
- RESEARCHED FACT (https://www.digit.in/news/general/chatgpt-voice-now-works-right-inside-chats-with-live-transcripts-check-details.html): ChatGPT shows a live transcript in the thread.
- INFERENCE: during the explanation, show a *liveness signal* (level meter, timer, doubt count), not a word-by-word Hinglish transcript. A live transcript invites students to read and self-correct, which breaks retrieval, and visible ASR errors erode trust. Show the cleaned transcript afterwards, in the report.

**Confirmation and error recovery**
- RESEARCHED FACT (https://wisprflow.ai/why-flow): Wispr resolves spoken self-corrections ("Tuesday, actually make that Wednesday" becomes "Wednesday").
- RESEARCHED FACT (https://apps.apple.com/app/id6747290884): Blurtr lets users fix transcription errors inline.
- RESEARCHED FACT (https://wisprflow.ai/post/technical-challenges): Wispr aims to flag *when and what to review* using calibrated uncertainty.
- INFERENCE: the most important error to recover from in Rewise is a **false "wrong" verdict caused by mis-transcription**. Each "wrong" item should show the student's quoted words, with a one-tap "that's not what I said". This matters more than any other polish.

**Personality and brevity**
- RESEARCHED FACT (https://www.businesswire.com/news/home/20230502006113/en/; https://fortune.com/2023/05/03/inflection-ai-deepmind-cofounder-mustafa-suleyman-pi-chatbot): Pi was trained to keep replies short, reflect back what it heard and ask follow-ups.
- RESEARCHED FACT (https://sesame.com/research): Sesame defines "voice presence" as emotional intelligence, natural timing and pauses, contextual tone, and a consistent personality.
- INFERENCE: the "Talk it through" tutor should speak in short turns, one question at a time, and reflect the student's own words back.

**Ambient capture**
- RESEARCHED FACT (https://www.granola.ai/ai-note-taker; https://techcrunch.com/2024/05/22/granola-debuts-an-ai-notepad-for-meetings): Granola enhances the user's own rough notes from the transcript and shows **AI text in grey and user text in black**.
- INFERENCE: worth copying in the report. Visually separate what the student said from what the AI added.
- NOT FOUND: Otter-specific interaction principles beyond generic transcription (not researched in depth).

---

## 3. Learning science

| Finding | Evidence | Rewise feature it supports | What it says is missing |
|---|---|---|---|
| **Retrieval practice / testing effect** | RESEARCHED FACT (https://pubmed.ncbi.nlm.nih.gov/16507066/; https://source.washu.edu/2006/03/repeated-testtaking-better-for-retention-than-repeated-studying-research-shows/): Roediger & Karpicke 2006. Recall tests beat restudy at 2 days and 1 week (61% vs 40% at 1 week), even though restudy made students *more confident*. RESEARCHED FACT (https://www.aft.org/ae/fall2013/dunlosky): Dunlosky et al. 2013 rate practice testing and distributed practice the only two "high utility" techniques; rereading and highlighting are low. | The whole core loop: explaining from memory is free recall. | Explaining *with notes open* removes the benefit (see the next row). The "check against your notes" feature must run **after** the explanation, never during it. |
| **Teaching benefits come largely from retrieval** | RESEARCHED FACT (https://bps.org.uk/research-digest/learning-teaching-others-extremely-effective): Koh, Lee & Lim 2018. Teaching *without notes* matched retrieval practice and beat teaching *with notes* at 1 week. Contested by later work (https://link.springer.com/article/10.1007/s10648-025-10097-1). | The "explain aloud, no script" design. | A gentle "notes closed?" nudge before recording. Do not let the student read the notes aloud. |
| **Self-explanation effect** | RESEARCHED FACT (https://pcl.sitehost.iu.edu/rgoldsto/courses/cogscilearning/chiselfexplanation.pdf): Chi et al. 1994. Students prompted to self-explain a circulatory-system text did better on recall and transfer than students who reread it. RESEARCHED FACT (https://www.aft.org/ae/fall2013/dunlosky): rated "moderate utility". | Explaining "why", the Talk-it-through tutor. | The tutor's follow-ups should ask *why/how* questions (elaboration), not just fill in facts. |
| **Learning by teaching / protégé effect** | RESEARCHED FACT (https://link.springer.com/doi/10.1007/s10956-009-9180-4): Chase et al. 2009. 8th and 5th graders put more effort into learning for a teachable agent than for themselves. RESEARCHED FACT (https://link.springer.com/article/10.3758%2Fs13421-014-0416-z and https://www.unh.edu/teaching-learning-resource-hub/sites/default/files/media/2023-06/itow-learning-by-teaching-fiorella.pdf): Fiorella & Mayer. *Expecting* to teach helps short-term (d≈.55). Actually teaching helps long-term. RESEARCHED FACT (https://dspace.library.uu.nl/bitstream/handle/1874/387444/1_s2.0_S0959475219301161_main.pdf?sequence=1): Hoogerheide et al. Teaching on video to a fictitious peer helped in some studies; results are mixed. | Framing the session as "explain it to someone". | INFERENCE: framing it as "explain to a Class 8 junior" may add effort at no build cost. Do **not** build an animated protégé character (bloat). |
| **Generation effect** | RESEARCHED FACT (https://pubmed.ncbi.nlm.nih.gov/17645161/): Bertsch et al. 2007 meta-analysis, d≈0.40 for generating over reading. | Students produce the content; the exam-ready answer comes after. | INFERENCE: practice questions should make the student *produce* answers (spoken), not choose from options. |
| **Spacing** | RESEARCHED FACT (https://pubmed.ncbi.nlm.nih.gov/16719566/): Cepeda et al. 2006, 839 assessments. The optimal gap between study sessions grows with how long the material must be retained. RESEARCHED FACT (https://docs.ankiweb.net/faqs/what-spaced-repetition-algorithm): FSRS reaches the same retention with fewer reviews. | Per-student memory (it knows which topics were weak). | **The largest gap.** Rewise has no "re-explain this in 3 days" loop. See §5. |
| **Feedback** | RESEARCHED FACT (https://www.frontiersin.org/articles/10.3389/fpsyg.2019.03087/full): Wisniewski, Zierer & Hattie 2020, 435 studies. Feedback averages d=0.48, with high variance. Feedback rich in information works best; praise alone barely works. Results on timing were inconsistent. | The report's solid / missed / wrong items with corrections. | INFERENCE: keep each correction specific and tied to the syllabus point; drop generic encouragement. Delaying feedback to the end of the explanation is fine: the timing evidence is mixed, and Duolingo uses the same split (§1.2). |
| **Hypercorrection** | RESEARCHED FACT (https://pubmed.ncbi.nlm.nih.gov/21989771/; https://en.wikipedia.org/wiki/Hypercorrection_(psychology)): high-confidence errors are *more* likely to be corrected after feedback, including in children, but they can come back if the correction is forgotten. | "Wrong" items with corrections. | A **confidence rating** (a one-tap "how sure were you?" before the report) would point attention at confident errors. Re-test those errors later. |
| **Illusion of competence** | RESEARCHED FACT (https://en.wikipedia.org/wiki/Illusion_of_explanatory_depth; https://www.Gwern.net/doc/psychology/cognitive-bias/illusion-of-depth/2004-mills.pdf): Rozenblit & Keil 2002. People overrate their understanding until asked to explain; the illusion is present in 2nd and 4th graders too (Mills & Keil 2004). RESEARCHED FACT (https://pubmed.ncbi.nlm.nih.gov/19358016/): Karpicke et al. 2009. Students mostly reread; only about 11% reported practising retrieval. | **This is Rewise's pitch**: explaining exposes the illusion. | A before-and-after self-rating ("how well do you know this?", then the report) makes the illusion visible and is cheap to add. |
| **AI tutors can harm learning without guardrails** | RESEARCHED FACT (https://ideas.repec.org/a/nas/journl/v122y2025pe2422633122.html; https://knowledge.wharton.upenn.edu/article/without-guardrails-generative-ai-can-harm-education): Bastani et al., PNAS 2025, Turkish high school. Unrestricted GPT raised practice scores 48%, then lowered exam scores 17% once access was removed. A guarded tutor raised practice scores 127% with no exam harm. RESEARCHED FACT (https://pmc.ncbi.nlm.nih.gov/articles/PMC12179260/): Kestin et al. 2025, Harvard physics RCT. A tutor that reveals one step at a time beat in-class active learning. | The student-produces-first design. | The "exam-ready answer" is a crutch risk if students go straight to it. INFERENCE: show it only after an explanation attempt, which matches the current flow. Keep it that way. |

---

## 4. Indian market context

- **Scale:** RESEARCHED FACT (https://pib.gov.in/PressReleasePage.aspx?PRID=2161543): UDISE+ 2024-25 counts about 24.69 crore students in 14.71 lakh schools. RESEARCHED FACT (https://news.careers360.com/udise-plus-2024-2025-report-sharp-drop-sc-st-obc-enrolment-government-schools-5.9-lakh-education-ministry-data): private-school enrolment is about 9.59 crore. NOT FOUND: an exact Class 6-12 subtotal (INFERENCE: roughly half of total enrolment).
- **Board exams:** RESEARCHED FACT (https://news.careers360.com/cbse-board-exam-2026-begins-today-class-10-12-new-format-45-lakh-appear-admit-card-timings-question-paper-pdf-26-countries): CBSE 2026 had about 25.1 lakh Class 10 and 18.6 lakh Class 12 candidates. RESEARCHED FACT (https://www.businesstoday.in/education/exams/story/cbse-approves-board-exams-twice-a-year-from-2026-first-attempt-mandatory-second-optional-details-here-481794-2025-06-25): from 2026, Class 10 has two exams a year (Feb mandatory, May optional for up to 3 subjects). RESEARCHED FACT (https://news.careers360.com/cbse-class-10-second-board-exams-2026-over-6-lakh-to-appear-compartment-improvement-phase-2-may-exam/amp): 6.68 lakh registered for the second exam.
  - INFERENCE: two exam peaks a year mean two revision seasons, which is good for a revision tool's retention.
- **Devices:** RESEARCHED FACT (https://theprint.in/india/education/in-rural-india-82-2-teens-aged-14-16-know-how-to-use-smartphone-but-only-57-use-it-for-studies/2467560; https://www.deccanchronicle.com/news/smartphone-access-education-recovery-in-aser-2024-1857277): ASER 2024 (rural). About 90% of 14-16 year olds have a smartphone at home, but only about 27-38% of users own one (rising with age, lower for girls), and about 57% use it for study.
  - INFERENCE: design for a *shared parent phone*. That means short sessions, no assumption of a private device, quick resume, and per-student profiles on one device.
- **Data cost:** RESEARCHED FACT (https://www.angelone.in/news/economy/mobile-data-cost-in-india-falls-97-since-2014-internet-connections-cross-105-9-crore): about ₹7.87/GB in Dec 2025.
  - INFERENCE: streaming audio for a 3-minute explanation is a few MB. Data is not the barrier. Low-end Android CPU and RAM matter more for on-device Piper TTS and the local LLM.
- **Languages:** RESEARCHED FACT (https://www.thenewsminute.com/article/what-india-speaks-south-indian-languages-are-growing-not-fast-hindi-83823): Census 2011 counts 43.6% Hindi as mother tongue, a figure that groups many related languages under Hindi, and 26% bilingual.
  - RESEARCHED FACT (https://developers.deepgram.com/docs/multilingual-code-switching; https://deepgram.com/learn/nova-3-multilingual-major-wer-improvements-across-languages): Nova-3 handles real-time code-switching with `language=multi`, including Hindi.
  - RESEARCHED FACT (https://deepgram.com/blog/hinglish-voice-ai-speech-recognition): Deepgram's own Hinglish article reports WERs of 27-70% across models.
  - INFERENCE: expect high Hinglish word error rates. The grader must work at the level of *concepts*, not exact words.
- **Parents and paid tutoring:** RESEARCHED FACT (https://news.careers360.com/27-of-students-rely-on-private-coaching-urban-participation-higher-cms-education-survey-2025/amp): NSS CMS:E 2025. 27% of students take private coaching (30.7% urban), and urban higher-secondary coaching averages ₹9,950 a year.
  - INFERENCE: parents pay for outcomes and want proof of progress. The repo's own note V7 already flags that the report gives parents no measure of progress.
- **Competitor pricing in India:**
  - PW Udaan Class 10, about ₹2,799/yr: RESEARCHED FACT (https://www.pw.live/school-prep/exams/pw-udaan-2027-class-10-highlights)
  - Vedantu Pro Lite, ₹34,900: RESEARCHED FACT (https://www.vedantu.com/online-course/class-10-online-courses)
  - Duolingo Max, from ₹99/mo (weak, undated source): RESEARCHED FACT (https://entrepreneur.com/en-in/news-and-trends/duolingo-to-launch-generative-ai-video-calling-feature-in/483016)
  - ChatGPT Go, free for a year: RESEARCHED FACT (https://techcrunch.com/2025/10/27/openai-offers-free-chatgpt-go-for-one-year-to-all-users-in-india)
  - Khanmigo, not sold to Indian students: RESEARCHED FACT (https://khanmigo.ai/pricing)
  - INFERENCE: the price anchor for a single-purpose app is roughly ₹0-₹99/month. Above PW's ₹2,799/yr (about ₹233/month), Rewise would compete with full courses.

---

## 5. Synthesis: what to adapt

| Idea (from) | Why it works | Adapt? | How (or why not) |
|---|---|---|---|
| **Talk freely first, feedback after** (Duolingo Lily) | Keeps fluency and retrieval effort intact; feedback comes as one block. | **Yes, already done.** | Keep it. Never interrupt the explanation. |
| **Spaced re-explanation** (Anki FSRS, BADRI forgetting curves, Cepeda) | Spacing is one of only two "high utility" techniques. | **Yes, highest priority.** | When a topic has missed or wrong items, schedule "re-explain *only the gaps*" at about 1, 3 and 7 days, then before the exam date. Show a short "due today" list. A simple interval ladder is enough; skip full FSRS. |
| **Confidence rating** (hypercorrection; illusion of explanatory depth) | Confident errors get fixed best, and a before-and-after self-rating exposes the illusion. | **Yes, cheap.** | One tap before recording ("how well do you know this?"). The report shows predicted vs actual. Flag confident-wrong items and put them first in the re-test queue. |
| **Quote-backed verdicts and "I didn't say that"** (Wispr uncertainty flagging; Blurtr inline fix; Granola grey/black) | ASR errors on Hinglish are common (§4). A false "wrong" destroys trust. | **Yes.** | Every "wrong" or "missed" item cites the student's quoted words, with a one-tap dispute that re-grades the item. Show the student's words and AI additions in different styles. |
| **No live transcript while speaking** (Wispr) | Streaming mis-transcribed words distracts and invites reading instead of recalling. | **Yes.** | Show a meter, timer and doubt counter only. Show the transcript in the report. |
| **Hold the floor; low eagerness; "haan/ok" doesn't barge in** (OpenAI semantic VAD; ElevenLabs) | Thinking pauses are not turn ends. Backchannels are not interruptions. | **Yes, for "Talk it through".** | Explain mode stays tap-to-stop. In the tutor, ignore short affirmations and allow barge-in only on content or "ruko/stop". Target first audio under about 800 ms (§2). |
| **Notes closed during the explanation** (Koh et al. 2018) | The benefit comes from retrieval. | **Yes (UX copy only).** | A one-line nudge. "Check against notes" stays after the explanation. |
| **Rubric/syllabus-first grading** (Smartail DeepGrade; board marking schemes) | Makes verdicts defensible to students and parents. | **Yes.** | Grade against explicit syllabus points per topic, not free-form LLM judgement. Show "X of Y key points" to answer the parent-progress gap (V7) without a vague score. |
| **"Explain to a junior" framing** (protégé effect) | Adds effort and care at zero cost. | **Maybe.** | A copy change only, then A/B test it. No character or avatar. |
| **Parent-visible progress** (Khanmigo parent plan; India coaching spend) | Parents pay. | **Maybe, minimal.** | A weekly shareable summary (topics covered, gaps closed). No parent dashboard product. |
| **Interactive podcast / two-host Audio Overview** (NotebookLM) | Engaging passive review. | **No.** | Rewise's 2-minute recap already does this. Two-host banter is passive consumption and does not fit a retrieval-first product. |
| **Avatars and video calls** (Praktika, Lily video) | Engagement in language learning. | **No.** | Costly, heavy on low-end phones, and adds nothing for content recall. |
| **Flashcard decks / Learn mode** (Quizlet, Knowt) | Cued recall. | **No.** | Rewise's re-explain queue is a stronger retrieval format. Q-Chat's retirement is a warning against bolting on modes. |
| **Image-of-question → solution video / doubt bot** (Doubtnut, PW AI Guru, Jio Embibe) | Instant answers. | **No.** | It is the "crutch" pattern (Bastani et al.) and puts Rewise head-on against PW's distribution. Parked doubts answered *after* the explanation are the right scope. |
| **Gamified streaks and leaderboards** (Duolingo-style) | Habit. | **Maybe later, only streaks tied to due re-explanations.** | Not leaderboards: they pressure students already under board-exam stress, which is an INFERENCE. |
| **Pronunciation/accent scoring** (ELSA, Speak) | Language learning. | **No.** | Grade content only. Accent scoring would penalise Indian English and code-mixing. |
