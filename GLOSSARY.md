# Rewise

A student studies out loud in whatever mix of languages they think in; Rewise listens silently and, when they stop, tells them what they explained well, what they skipped and what they got wrong.

## Studying

**Session**:
One continuous stretch of studying out loud, from the Start tap to the Stop tap (or the 30-minute cap).
_Avoid_: Recording, lesson, attempt

**Segment**:
A finalised piece of a session's transcript with start and end times.
_Avoid_: Chunk, utterance, line

**Transcript**:
All of a session's segments in order, as text.
_Avoid_: Recording, notes

**Gap**:
A stretch of a session where listening was interrupted for longer than Rewise could cover, so nothing was heard.
_Avoid_: Dropout, silence

**Listening problem**:
Something wrong with listening that the listening screen shows while it lasts: no internet, the recogniser's connection dropped, or a faint voice. Shown, never announced while the microphone is open.
_Avoid_: Error, warning, alert

**No voice detected**:
Listening paused because nothing at all was made out in the first 15 seconds: Rewise pings, lets go of the microphone and asks whether the student is speaking.
_Avoid_: Silence timeout

**Doubt**:
A question the student parks mid-session by saying "doubt", or by saying in their own words that they don't know or understand something (decision 27), answered in the report.
_Avoid_: Query, question (on its own), flag

**Language mix**:
Which languages a student speaks in a session and in what proportion, measured from the transcript (`LanguageProfile` in code). Every explanation Rewise writes for them uses the same mix.
_Avoid_: Dialect, locale

**Level**:
The student's class (Class 6 to 12) or College, which sets how deep a complete explanation must go.
_Avoid_: Grade, standard, difficulty

## Your sessions

**Library**:
How a student organises their sessions: their categories, which category each session is in, which are pinned, and names they gave sessions. Shown as "Your sessions", where the app opens. Kept per owner on the phone and, signed in, in their account. It never changes a session or its report.
_Avoid_: Folders, collection, history (that is the list itself)

**Category**:
A named group of sessions the student makes: a subject, a class, a test, anything. A session is in one category or in none ("Uncategorised"). Deleting a category deletes no session.
_Avoid_: Folder, tag, subject (a category need not be one)

**Pinned**:
A session the student put at the top of "Your sessions". It shows there only, with the name of its category.
_Avoid_: Starred, favourite

## The report

**Report**:
What the student gets after a session: per-topic meters, verdicts on key points, and answers to doubts.
_Avoid_: Result, score, feedback, analysis

**Topic**:
One subject the student explained in a session, such as photosynthesis.
_Avoid_: Chapter, concept, subject

**Key point**:
One thing a complete explanation of a topic at the student's level includes.
_Avoid_: Fact, criterion, rubric item

**Verdict**:
How the student's explanation handled one key point: solid, partial, missed or wrong.
_Avoid_: Grade, mark, score

**Solid**:
The verdict for a key point the student explained correctly and completely, in any wording or language mix.

**Partial**:
The verdict for a key point the student touched on but left incomplete or ambiguous.

**Missed**:
The verdict for a key point the student never mentioned.
_Avoid_: Skipped, absent

**Wrong**:
The verdict for a key point where the student asserted something that contradicts the reference.
_Avoid_: Incorrect, error, mistake

**Need**:
One idea a key point needs a full-marks answer at the student's level to state. Each is judged on its own (stated, vague, absent or contradicted), and the verdict is worked out from them (decision 34).
_Avoid_: Criterion, sub-point, rubric item

**Evidence**:
The student's own words, quoted exactly from the transcript, that a verdict rests on.
_Avoid_: Proof, citation

**Correction**:
The right version of a key point the student got wrong.

**Meter**:
A topic's measure of understanding, worked out from its verdicts and shown as a fill bar, never as a number.
_Avoid_: Score, percentage, marks

**Band**:
One of four named levels of the meter: Starting out, Getting there, Strong, Exam ready.
_Avoid_: Grade, level, tier

**Not enough to assess**:
An honest report for a session too short or too quiet to judge.
_Avoid_: Error, empty report

## Resources and material

**Resource**:
Something extra the student opens on tap from the study tools beside a report (the Tools tab on a phone): an exam-ready answer, a gap fix, practice questions or an audio recap. The report itself does not repeat these buttons.
_Avoid_: Extra, tool, add-on

**Exam-ready answer**:
The student's own explanation of a topic rewritten as a written exam answer in English, with gaps filled and wrong parts corrected.
_Avoid_: Model answer, summary

**Gap fix**:
A short explanation of one missed, partial or wrong key point, in the student's own language mix.
_Avoid_: Correction (that is the one-line right version), tip

**Practice questions**:
A few questions on only the key points the student missed or got wrong.
_Avoid_: Quiz, test

**Audio recap**:
A spoken two-minute run-through of the report, read by a neural voice that runs on the phone (or the phone's own voice) from a speech script written entirely in the voice's script: Hindi, and the English terms in it, in Devanagari; a Tamil recap and its English terms in Tamil script; and so on.
_Avoid_: Summary, podcast

**Material**:
What the student uploads to check their explanation against: one photo or one PDF of their notes or textbook.
_Avoid_: Document, file, source, notes (on its own)

## Talking it through

**Conversation**:
A spoken back-and-forth with Rewise about one report ("Talk it through"): Rewise opens with an offer built from the report, then the student asks, explains back or cuts in, and Rewise answers aloud in the languages and mix of that session (never their usual mix from other sessions) and their way of talking. Kept on the phone with its session, never on the server.
_Avoid_: Chat, call, tutoring session (a session is the studying out loud)

**Turn**:
One go at talking in a conversation: the student's words up to a pause, or one reply from Rewise.
_Avoid_: Message, utterance

**Cut in**:
The student talking while Rewise speaks, which stops it at once. Rewise keeps its whole reply on screen, marked where they cut in (the rest stays there to read, unsaid); if nothing real was said, it carries on. Sending a typed turn, or the Interrupt button, does the same on purpose. Another tab or window in front never cuts Rewise off.
_Avoid_: Barge-in (the code's word), interruption (that is the phone taking the microphone away)

## Memory

**Memory**:
What Rewise knows about one student across sessions, kept on the phone (and, signed in, in their account; the student sees it on its own page, "What Rewise knows about you"), and the switch that turns learning on or off. Also one item of it ("a memory"): a short fact about how the student talks, explains or studies, learned from their sessions or written by the student. Each has a kind: how you talk, words you use, how you explain, what you're studying, your world, what you do well, what trips you up, words Rewise mishears, what you told Rewise. The prompts call them notes.
_Avoid_: Note (the Notes area is the student's study material), profile, personalisation, history (that is the list of sessions)

**Talk marker**:
A small word that shows how someone talks rather than what they know: a filler or connective ("basically", "matlab"), a friendly word ("yaar", "aiyo"), or a command to the listener whose form says which "you" they use ("dekh", "dekhiye"). Code counts them in a session and gives them to the learning call as hints.
_Avoid_: Filler (only one sort of marker), slang

**Usual mix**:
A student's language mix across their recent sessions, measured, never a memory. Prompts fall back on it when a session has too little speech; the memory page shows it as "How you speak".
_Avoid_: Usual language (the field name), default language

**Owner**:
Whose notes they are. Today always this device; once sign-in exists (planned, optional), an account.
_Avoid_: User, profile

**Last time**:
A topic's band in the student's most recent earlier report on the same topic, shown under the topic's band.
_Avoid_: Previous score, progress
