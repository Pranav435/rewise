# Rewise handoff

Written to be read with a screen reader: headings for each part, short paragraphs, no tables in the parts you need on the phone.

## How to run it

The build was not deployed (you asked to build and test only). To use it on your phone over HTTPS from this Mac:

1. In a terminal in the project folder: `npm install` (once), then `npm run serve:https`.
2. On the phone, on the same Wi-Fi, open `https://<this Mac's address>:8787` (the address printed by the command, for example `https://10.1.16.163:8787`). The certificate is self-signed: accept the warning once.
3. For a public HTTPS address instead, with no account: in a second terminal run `npx cloudflared tunnel --url https://localhost:8787 --no-tls-verify` and open the `trycloudflare.com` address it prints.

Real reports need no key: they run on Cloudflare Workers AI (log in once with `npx wrangler login`). For real speech, put a free Deepgram key in `.env` as `DEEPGRAM_API_KEY` (signup gives free credit). Without keys, speech is simulated and the home screen says so.

## Two things about this Mac

### Sound
Near the end of the run, this Mac's audio system (Core Audio) stopped responding. A short sound played with `afplay` never finished, and Chrome's audio clock stayed at zero, so the Chrome microphone tests could not run. You restarted the Mac at 11:11, and that fixed it. After the restart, every test ran and passed on both browsers (see the run log). If sound on the Mac, VoiceOver speech included, ever goes silent or stuck again, restart the Mac or type `sudo killall coreaudiod` in Terminal. Then run `npm run verify`, which runs the type check, lint, unit tests and every browser test on both browsers.

### iCloud
This project is inside Documents, which iCloud Drive syncs. Builds and test runs write thousands of files (`node_modules`, `dist`, test traces), and during the run and again after the restart, iCloud's file service sat at full CPU. Before the restart, Playwright's WebKit also slowed until it could not load a page; after the restart it was fine. Moving the project out of Documents, for example to a `~/code` folder, avoids the sync either way.

## What each screen looks like

### The workspace (home and report)
Rewise looks like a student's desk: warm notebook paper, deep ink-indigo and a marigold yellow for the main action. Headings use a bold rounded typeface; everything else uses Atkinson Hyperlegible, a typeface made to be easy to read. Home and the report share one layout with three areas: your notes, the main area (the session or the report) and your study tools. On a phone you see one area at a time and switch with three tabs on a dark bar at the bottom: Notes, Session (Report on a report) and Tools; the open tab is marked in marigold. On a computer or large tablet a dark ink rail runs down the left with the Rewise name, your notes and your recent sessions, the main area sits on paper in the middle, and the study tools have their own column on the right. The phone's top bar is dark too, and holds the Rewise name (the home screen's heading), your class as a small button, for example "Class 10", which reopens the class picker, and a theme button. The theme button opens "Appearance" with three choices, Light, Dark and System default; the choice is remembered on this phone.

### Home
The main area opens with a lined, notebook-paper card: "What are you explaining today?" and one sentence on what Rewise does. Below it, three illustrated steps: Explain out loud (a microphone and a voice wave), Say "doubt" (a speech bubble with a question mark) and Get marked (a page with a tick, a circle and a cross). Until you have sessions, a dark preview card shows the sample report (Photosynthesis, Getting there, three marks) and opens it. "Your sessions" shows the three newest, each a card with when and how long, the topic and its band names as small labels, plus a bin button to delete it; on a phone it sits under the steps, on a computer in the left rail. "See all sessions" opens the full list. After your first session a short card "What Rewise knows about you" says how many things Rewise remembers about you, with a button "See what Rewise knows" (before anything is learned, "Memory settings"). The large marigold Start session button sits at the bottom of the screen on every tab, above the tab bar, in thumb reach. On first launch a small card explains in two lines what is recorded: Rewise listens only while a session runs; your voice becomes text and is not kept; transcripts, reports and what Rewise learns about you stay on this phone. Then the class picker (Class 6 to 12, or College) as a two-column grid of large options.

Your notes: a dashed box, "Add a photo or PDF", or paste a web or YouTube link. Attached notes show as a row with their name and a Remove button; with none, the area says "No notes yet". When you add notes, the Notes tab opens on its own so you can see them being read.

Study tools: six pastel cards, each with a line saying what it does: Audio recap (two minutes, read aloud), Exam answer, Practice quiz (questions on your gaps only), Gap fixes, Notes check and Share. On home they are dimmed, with a lock and "After your first report".

### Microphone explanation
Before the browser first asks for the microphone, a single screen explains it: put the phone on the desk, explain in English, your own language, or a mix of both, Rewise stays silent until you stop, say "doubt" to park a question. One button, "Allow microphone". If the microphone is blocked, the screen changes to exact steps for iPhone Safari, the iPhone home-screen app, Android Chrome and the installed Android app.

### Listening
True black, almost empty, readable from a metre away. The word "Listening" is the screen's heading, in a small pill with a dot: green while listening, amber when paused. A marigold ring with a microphone in its centre grows and shrinks with your voice to prove the microphone is live, then a large timer, and once you park a doubt, a quiet line such as "1 doubt parked" (Android also gives a short buzz). Until then a reminder sits above Stop: Say "doubt" to park a question. A "Peek" button shows the last few lines of transcript only if you want them. The Stop button is large, off-white with a red square, and sits at the bottom in a rounded recorder panel. Nothing is spoken or announced while you study. If listening is interrupted, a calm banner says "Listening paused. Tap Resume."

### Report
The top bar shows the topic name and a chip with the session's length. The report opens on a lined paper card: heading "Your report" with a small marked-page drawing, a line with the length and number of topics, and the teacher's tally, for example 1 solid, 1 missed, 1 wrong. While it is being made, a short line says what Rewise is doing (finding your topics, checking each topic, answering your doubts), topic names appear first and their details fill in behind grey placeholders. Each topic is its own card: its name, the band name in words in a coloured label (Starting out in rose, Getting there in amber, Strong in blue, Exam ready in green) and a fill bar in the same colour with small notches where the bands change, never a number. Then the key points under headings Solid, Partial, Missed and Wrong, each marked like a teacher's pen (a tick, a half tick, a circle, a cross), your own words quoted ("You said: …"), and for wrong points the correction in a tinted box. Under each missed, partial or wrong point a "Fix this gap" button; at the foot of the card "Exam-ready answer" and "Practice questions". Near the top, "Listen to a 2-minute recap" looks like a voice note: a dark bar with a marigold play button and a drawn sound wave. Then "Your doubts" with each question and its answer. If part of the session was not heard for 3 seconds or more, a plain line says which minutes. Key points taken from your notes carry a small "From your notes" label. Under your notes, "Check against my notes" lets you add a photo, PDF, web page or YouTube link and re-check. The six study tools are live: each opens its sheet straight away, or first asks which topic or which gap when there is more than one. At the bottom, side by side, "Share report" (it uses the phone's share sheet, or copies the report as text, or saves a text file) and "Done", which goes home. If a report takes longer than 20 seconds, a quiet line says it is saved and offers "Back to home"; it finishes in the background. A session too short to judge gets "Not enough to assess yet"; a session that could not be analysed shows "Your session is saved" with "Try again", and it is analysed automatically when you are back online.

### What Rewise knows about you
A sheet with that title. A line on what Rewise remembers and why, then a switch "Learn from my sessions" (on by default) with one line saying what on or off means. A heading with how many things it remembers ("12 memories"), then the memories in groups, each group under its own heading: What you told Rewise, How you talk, How you explain, What you're studying, Your world, What you do well, What trips you up, Words Rewise mishears. Each shows how many sessions it came from (or "You added this") and a Forget button whose name includes it, so a screen reader says "Forget: You use cricket in your examples". Forgetting moves focus to the next Forget button. Below: "Tell Rewise something about how you study", a text field with a "Remember this" button. Last, "Forget everything": it asks "Forget all 12 memories? This can't be undone." and puts focus on "Keep them", the safe choice. The report ends with "What Rewise learned": what this session added ("New") or showed again ("Seen again"), each with Forget, or one plain line while it is still working, when you are offline, or when there was nothing new. A topic you studied before shows "Last time, yesterday: Getting there" under its band.

### Sheets
Exam-ready answers, gap fixes, practice questions, the recap and confirmations slide up from the bottom. Their titles are short ("Exam-ready answer", "Fix this gap", "Practice questions", "2-minute recap") with the topic as a subtitle. Practice questions are numbered cards, each hiding its answer behind a "Show answer" button. The recap shows the text and has Play, Pause and Stop; it reads one sentence at a time and highlights the sentence being read. They can be dragged down, closed with the Close button, Escape or the back gesture, and focus returns to the button you came from.

## 60-second demo script

1. (0:00) Open Rewise. "This is Rewise: you study out loud in Hinglish and it tells you what you really understood." Tap "See a sample report" if you have no keys, or Start session.
2. (0:10) With a session: put the phone on the desk and say, in your own mix: "Photosynthesis mein plant sunlight use karke CO2 aur paani se glucose banata hai, and the oxygen goes out through the roots. Doubt: stomata kya karte hain?" Point out that the screen stays black and silent; the doubt counter ticks.
3. (0:25) Tap Stop. The report streams in: topic first, then the details.
4. (0:35) Read the call-outs: Solid, inputs and outputs. Missed, chlorophyll. Wrong, oxygen leaves through the stomata, not the roots. Your doubt, answered: stomata are tiny pores that let gases in and out. The meter says "Getting there", no marks.
5. (0:45) Tap "Exam-ready answer": your own explanation, rewritten for the exam with chlorophyll added and the stomata corrected. Close it; tap "Fix this gap" on chlorophyll for a Hinglish explanation.
6. (0:55) "It works on your own notes too": show "Check against my notes".

## Install on your phone

### iPhone (Safari)
Open the Rewise address in Safari. Tap the Share button (on iOS 26 it may be under the "…" menu), then "Add to Home Screen", then "Add". Open Rewise from the new icon. Rewise also shows this hint after your first real report.

### Android (Chrome)
Open the Rewise address in Chrome. After your first real report Rewise offers "Keep Rewise on your home screen"; tap Install. Or use Chrome's menu, "Add to Home screen" or "Install app". The installed app has a "Start session" shortcut when you long-press the icon.

## Checks only a real device can do

1. A real microphone in a noisy room: background talk, a fan, a TV. Do Hinglish words come through, and does the doubt counter tick only on real doubts?
2. VoiceOver on iPhone and TalkBack on Android, alone, with no sight of the screen: start a session, stop it, read the whole report in heading order, open an exam-ready answer, attach notes, listen to the recap, delete a session.
3. Installing to the home screen on both phones, and opening from the icon (iPhone home-screen apps may ask for the microphone again on each launch: that is an iOS behaviour).
4. A 30-minute session with the phone on a desk and the screen on: does the screen stay awake, does listening survive, does the report come back within about 15 seconds of Stop for the first topics?
5. Lock the phone or switch apps mid-session: the session should pause with "Listening paused. Tap Resume" and the report should mark the unheard minutes.
6. The audio recap voice on each phone. First recap: the Hindi voice downloads once (about 64 MB; the sheet shows the percentage, and "Use the phone's voice now" works meanwhile); time it on mobile data. Then a Hinglish session should be read by the Hindi voice saying the Hindi and the English terms properly, an English-only session by the English voice; the highlighted sentence should follow the voice with no gaps between sentences on a mid-range phone; pause and resume should work, and the recap should be heard with the iPhone's ringer switch on silent. A second recap should start within a few seconds, with no download. With Data Saver on (Android), the phone's own voice reads it: check which Hindi voice it picks (Android: Google's; iPhone: download an Enhanced Hindi voice in Settings → Accessibility → Spoken Content).
7. Memory, with VoiceOver and TalkBack: after two or three real sessions, read "What Rewise learned" at the end of a report and the memory sheet in heading order; forget one and check where focus lands; turn the switch off and on; add one of your own; Forget everything, then Keep them. Then open a gap fix for a point you missed in an earlier session on the same topic: it should say, kindly and in your mix, that it came up last time too. Check that what it remembers reads as true about you, and say what feels wrong or creepy.
8. A real speaker of each new language (Bengali, Marathi, Gujarati, Tamil, Telugu, Kannada), mixing it with English: does the transcript (Peek) come out in that script, does "doubt" tick the counter, and do the report's corrections, doubt answers, gap fixes and recap read naturally in that language? Marathi matters most: it shares Devanagari with Hindi, so check the answers are not in Hindi. Synthetic voices could not test the spoken "doubt" for Tamil (the same clip came back "டவுத்" on one run and "தத்" on the next), Telugu (Deepgram heard "dot") or Marathi (only a Hindi voice was available), and there was no Gujarati voice at all.
9. On iPhone, the Start tap in the installed app: before the Mac restart, the automated WebKit tests showed a rare stall of the tap itself; after the restart it did not happen once. Check that Start always responds.
