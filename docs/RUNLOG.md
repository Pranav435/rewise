# Rewise run log

T0: Fri Nov 27 03:47:23 IST 2026 (orchestrator: claude-opus-5-5)

## Toolchain at T0
- node v25.5.0, npm 11.8.0, git 2.49.0
- wrangler 4.168.0 via npx, not authenticated (`wrangler deploy --temporary` exists as fallback)
- no `.env`, folder not a git repo yet

## Gates
| Gate | Time | Elapsed | Result |
|---|---|---|---|
| Kickoff | 04:00 IST | T+0:13 | Owner confirmed; decisions in docs/SPEC.md; .env written (both keys blank) |
| G2 | 05:44 IST | T+1:57 | GREEN (with 2 logged exceptions). Keys: none present, so live = Claude subscription via CLI/bridge. AC1 pass webkit; chromium blocked by environment (headless audio getUserMedia hangs). AC2 pass both. AC3 mock exact replay pass both; live waits on DEEPGRAM_API_KEY. AC4 pass both. AC5 six cases pass both (webkit retry flake). AC6 pass both + eval g01 exact. AC7 mock pass both; live 144 words, first token 3.2 s. AC8 mock pass both (PDF, image ≤ 2000 px, oversize); live eval g11 source=material pass. AC9 pass both incl. offline. AC10 manifest/SW/offline + sample no mic pass. AC11 Lighthouse mobile Perf 100, A11y 100, BP 100, LCP 0.75 s, CLS 0, TBT 0, entry 112 KB gz; latency first content 10-12 s. AC12 check:secrets OK, .env ignored. Evals pass (55/57, 56/57). e2e last full run: 64 pass, 4 skip, 3 flaky (webkit, passed on retry), 1 fail (AC1 chromium env). |
| G1 | 04:51 IST | T+1:04 | GREEN: mock-mode tracer (Start → fake speech → Stop → /api/analyse NDJSON → report) passes on pixel-chromium and iphone-webkit; production build served over HTTPS (`npm run serve:https`, https://localhost:8787 and LAN 10.1.16.163:8787): /api/health, /api/config, manifest, NDJSON analyse all OK. Full e2e: 55 pass, 4 skip (WebKit SW, by design), 2 fail (AC1 chromium env, AC7 webkit install-sheet stacking). Keys in .env: none. |
| G0 | 04:07 IST | T+0:20 | GREEN: typecheck, lint, test (1), build, deploy:dry, e2e smoke (4) all pass; contracts committed (b32e0f9) |

## Autonomous decisions
- T+0:13 Q1 answered free-text: treated as 'first prototype, quality-first, stable and visually polished'.
- T+0:13 Spend cap is $0 (owner). Live analysis + evals go through Claude Code CLI (`claude -p`) on the owner's subscription; cap ~8 full eval runs.
- T+0:13 Speech switched Soniox -> Deepgram by owner after Soniox free credit ended (https://soniox.com/blog/2025-10-27-free-credits-update-for-soniox-api). Deepgram Nova-3 multi includes Hindi code-switching (https://deepgram.com/changelog/nova-3-multilingual-ga).
- T+0:13 No deploy this run (owner). G1  'served over HTTPS at the chosen host' becomes local HTTPS (vite preview + basic-ssl / cloudflared quick tunnel). `wrangler deploy --dry-run` kept green.
- T+0:13 Decision 19 'Open': no access code, no rate limits; session cap and upload caps kept.
- T+0:13 Audio recap uses device speechSynthesis (free).
- T+0:20 Key points per topic: boundary schema accepts 1-8 (prompt targets 3-8) so a borderline model answer never loses a session (invariant 3).
- T+0:20 Insufficient rule is word-based only (< 20 words): fixture 1 itself is ~11 s of speech, so a 15 s rule would wrongly reject the reference session.
- T+0:25 WP-A added "doubt tha/thi/the/doubts the" negations; orchestrator removed "doubt the"/"doubts the" (collides with English "Doubt: the …") and added a regression test.
- T+0:27 tsconfig includes extended to src/core (and node project to src/server/analysis, src/server/llm, src/node) — integration fix.
- T+0:28 claude -p must not use --bare (it forces ANTHROPIC_API_KEY auth, bypassing the subscription).
- T+0:30 Goldens: 15 fixtures, 57 expected key points; noWrong gate applied to informal-correct AND transcription-error/devanagari fixtures (stricter than prompt's bar, because a false wrong is the costliest error).
- T+0:33 Review WP-A/WP-C1: PASS both. Fixed by orchestrator: SEGMENT during `stopping` now kept (final flush; invariant 3) + contract row; exact evidence now stores the transcript's own span (expectation changed because 'verbatim substring' must hold literally, not only after normalisation); triggers + डाउट्स/डौट. Kept 'doubt tha' negation (needed for g15 negation fixture; counter-only). Logged, not fixed: 'doubt clear karna hai' false negative (counter only; report overrides); bag-of-words repair accepts reordered claims (repair only applies after exact fails, risk low).
- T+0:35 EVAL (cli, g01+g03, ~8 calls): g03 4/4; g01 'wrong oxygen' expectation matched the model's correct 'oxygen is a by-product' (solid) key point while the model ALSO produced 'oxygen leaves through stomata' = wrong. Expectation was wrong (match too loose); changed to [[oxygen],[stomata]]. Model behaviour was correct.
- T+0:35 WP-C1 dropped View Transitions to fix a stale-frame bug; to restore with flushSync inside startViewTransition in the polish round.
- T+0:40 EVAL RUN 1 (cli, 15/15 fixtures, ~50 CLI calls, ~2.5 min at concurrency 3): GATE PASSED. Agreement 53/57 = 0.930; zero false wrong on noWrong fixtures; all doubts found; zero false doubts; g01 exact; g11 material sourcing ok.
- T+0:41 Expectation fixes after diagnosis (model output was correct in both): g05 ROM match ["rom"] hit the model's 'ROM is non-volatile' point (correctly missed) instead of its 'ROM stores BIOS/startup' point → match now bios/startup/boot/firmware. g08 income match ["income"] hit the ceteris-paribus point ('…income, tastes…') while the model had also produced 'income shifts the curve' = wrong → match now [[income],[shift]]. Re-scored saved run without new calls: 56/57 = 0.982. Remaining miss g09 'background' is a real granularity difference (model merged it into 'launched 1920 after Jallianwala/Khilafat'); expectation kept.
- T+0:42 Review WP-C2: FAIL (1 high: session clock drift after in-place audio recovery) → fix round 2 sent with 11 mediums/lows.
- T+0:42 Review WP-B1: PASS; fix round 1 sent (retry-path, abort propagation, PDF page count, SDK maxRetries 0, evidence repair CPU cap, fallback text, bridge cancel, fetch timeout, image magic bytes). Insufficient-with-parked-doubts still answers the doubts with one LLM call (better for the student); SPEC wording aligned.
- T+0:45 LIVE (cli) material digest of fixtures/material/elodea-lab-notes.pdf: 10 facts incl. class-specific readings, 6.6 s. PDF via stream-json works.
- T+0:46 LIVE (cli) exam-answer fixture 1: first token 2.0 s (budget 10 s), total 6.0 s, but 205 words (limit 200) and drifted beyond the key points → prompt revised (target 100–160, only listed key points); code guard requested from WP-B1.
- T+0:47 LIVE (cli) exam-answer after prompt revision: 144 words, covers chlorophyll + stomata correction, first token 3.2 s. AC7 live: pass.
- T+0:44 WP-C2 fix round 2 committed (486a01b); WP-B1 fix round 1 committed (ea3e2a8). 286 unit tests green.
- T+0:45 LIVE bridge path (scripts/bridge.ts + src/server/llm/bridge.ts + pipeline, fixture g15): outline 4.2 s (first report content), doubt answer 9.6 s (Hinglish Roman), topic + done 13.8 s. Within Stop→first content ≤ 15 s.
- T+0:47 WP-F committed (092cffe) + SW wired in main.tsx by orchestrator. Review WP-F: PASS. Fixed: iOS status-bar style → default. Accepted (platform limit): manifest has one theme/background colour (light) so dark-mode Android splash is cream. Queued for polish: install-host .catch, aria-disabled on Install, iOS hint only in Safari, precache only g01 fixture, SW update check on visibilitychange, restore View Transitions.
- T+1:03 AC1 on pixel-chromium: getUserMedia({audio}) never resolves in this machine's headless Chromium (bare localhost page, fake-device flags, several --disable-features variants; video works; the browser then hangs on close). Environment, not app. WebKit runs the real capture pipeline (AudioContext + worklet + frames) on its mock mic and AC1 passes there. Chromium WAV-fed capture is reported as blocked by the environment.
- T+1:03 AC7 on iphone-webkit: install-offer sheet opens over an open exam-answer sheet; Escape then fails → app fix in polish package.
- T+1:10 EVAL RUN 2 (cli, 15/15, no prompt changes since run 1 except exam-answer): GATE PASSED, 55/57 = 0.965; zero false wrong; doubts all found, none false; g01 exact. Misses: g09 background (granularity, same as run 1); g04 Lakshmibai partial (model bundled several leaders into one key point; partial is defensible). Stable across runs.
- T+1:08 PERF AUDIT (Lighthouse mobile, 3 runs, home, vite preview uncompressed): Perf 91, A11y 100, BP 100, CLS 0, TBT 0, entry JS 115.8 KB gz — PASS; LCP 3.49 s — FAIL (client-rendered privacy blurb waits for 373 KB uncompressed bundle). Installability: manifest, SW control, offline shell PASS. Fix package (code-split engine, defer SW registration, static first-paint shell) queued after WP-D2 because it shares App.tsx/vite.config.ts.
- T+1:20 Full e2e after WP-D2: 66 pass, 4 skip, 2 fail (AC1 chromium env; a11y report-screen webkit).
- T+1:31 DIAGNOSIS webkit Start-tap hang: Playwright 'performing click action' never completes on the Start button, ~2/12 and 1/16 runs, only in full flows. Bare WebKit page (AudioContext + getUserMedia in click, 4 parallel browsers × 3 rounds) never hangs (12/12 ok); instrumented app Start click never hangs (44/44). Hypothesis 1 (audio stack) refuted; hypothesis 2 (View Transition freezing render) refuted (still 1/16 after removing VT on session transitions). Kept the VT change anyway (Start must never wait on an animation: invariant 1) + skipTransition on fallback. Decision: webkit project retries: 1 so flakes show as 'flaky', logged as an open medium issue for a real-iPhone check. Not a test-expectation change.
- T+1:36 LATENCY (cli, synthetic 1103-word 7.7-min multi-topic session, 2 runs): Stop→first report content 12.3 s / 10.1 s (budget median ≤ 15 s, p95 ≤ 30 s: PASS); full 6-topic report 43.5 s / 44.3 s. Watch: a full 10-min session's outline may approach 15 s on the CLI path (each CLI call has ~3 s process overhead; the API path is faster).
- T+1:37 Review WP-D2: PASS. Mediums queued for after WP-P (file overlap): stale notes digest attaching to the next session after CLOSE (engine generation guard); CLOSE during re-analysis loses it (mark pending on REANALYSE); notes announcements unreliable. Lows: fresh-report marker only from listening/stopping→analysing; inert ref-count; transition .catch; follow-up change during a pending transition.
- T+2:03 LIVE (cli) P1 resource prompts on fixture 1: gap-fix 122 words natural Hinglish, correct + memory line (6.8 s); practice 5 questions with answers, only on gaps (6.2 s); recap 276 words speakable Hinglish, no symbols (12.7 s). No prompt changes needed.
- T+2:03 Phase 4 started: WP-D3 (engine fixes + sample canned resources + history.delete), WP-P1A (gap fix, practice, recap UI), WP-P1B (session history) in parallel.
- T+2:06 WP-P1A committed (9476c73); review PASS with mediums → fix round 1 sent (silent Play after Pause+Stop, endless skeleton on empty stream, unannounced errors, duplicate accessible names, brittle practice parser, voices).
- T+2:06 WP-D3 committed (b0787b4). Test change: AC8c used getByText(/over 10 MB/) expecting one element; by design the engine now mirrors the error into the hidden #rewise-announcer, so the expectation was wrong; scoped to `main`.
- T+2:10 P1 items 1, 2, 4 (gap fixes, practice, recap) done + fix round; P1 item 3 (history) done (7829704). P1 item 5 (links/YouTube) contracts written by orchestrator (material kind link, /api/material/link with SSRF rules, attachLink) and dispatched as WP-P1C. Review of D3 + P1B dispatched.
- T+2:20 Review D3 + P1B: PASS both. Queued fix package (after WP-P1C, file overlap): sample never hits network for unmapped requests; materialGen bump on OPEN_REPORT/screen change; saveReport only when session exists + delete aborts in-flight analysis; clear `deleted` on failure; pending rows with an old report stay openable; back closes the home delete sheet first; history band cache refresh on notify; delete announcement guarded to idle; same-minute open-button names; date guard + relative format.
- T+2:19 WP-P1C committed (bd739c3). All P1 items done at T+2:19 (freeze is T+5:30). Entry 114.6 KB gz.
- T+2:22 LIVE link check: readLink(en.wikipedia.org/wiki/Photosynthesis) 0.9 s, 970 KB → 40,000 chars (cap); digest (cli) 53 accurate facts, 30 s total. Low: extractor keeps Wikipedia's language menu (inside <main>) as noise; model ignored it. Real YouTube captions untested (no known-good video id; Cloudflare-IP blocking is a known risk).
- T+2:22 WP-D4 dispatched (review fixes). Hardening QA (phase 5) to start after D4 lands.
- T+2:38 WP-D4 committed. Two test expectations changed, both because behaviour changed by design (not to make a failure pass): engine 'unmapped sample request goes to the API' → now a plain error (sample must never touch the network); idb saveReport test now creates the session row first (a report without its session is no longer written, closing the delete race).
- T+2:30 QA a11y (axe WCAG 2.2 AA, light+dark, 360×640): no high. Invariant 2 verified (0 announcer writes between Start and Stop). Mediums: recap controls and sheet header Close overflow at 200% text; duplicate 'Fix this gap: <topic>' names (my fix-round instruction swapped statement for topic: wrong call, reverting to a statement-based name). DECISION: no 'Listening paused' announcement on interruption — §8 says nothing is announced between start and stop; the report shows the unheard minutes; flagged for the owner.
- T+2:38 Full e2e (post-P1): 81 pass, 4 skip, 3 flaky (webkit, retried), 2 fail: AC1 chromium (env) and p1-history chromium. p1-history expectation was wrong: it assumed both sessions fall in the same minute to get a '(1 of 2)' name; they straddled 6:14/6:15. Fixed by selecting the older row by position; 4/4 pass.
- T+2:40 QA break-ui: 3 high (sheet header unbroken title hides Close; 200% text long title leaves ~67 px body; recap controls overflow at 200%), 2 medium (notes card title unclamped; session title clamp without full text), lows. No horizontal scroll anywhere at 360 px; targets ≥ 48 px; no digits near meter.
- T+2:50 WP-H1 committed. Orchestrator verified the 200% fixes in Chromium + WebKit at 360 px: recap Play/Pause/Stop on-screen (wrap), exam sheet Close visible, body 257/563 px, no horizontal overflow.
- T+2:55 QA click-through (iPhone WebKit + Pixel Chromium, light + dark, 188 screenshots): no high; 9/10 flows pass on all profiles (max-length skipped). Medium: stalled capture start leaves 'Listening' ticking with no audio (report marks the gap honestly). Low: WebKit headless mock mic outputs exact zeros → silence detector pauses after ~3 s; real-device risk in quiet rooms with noise suppression → threshold raised to 20 s + auto-resume (WP-H2). Low: class choice lost on reload within ~1 s of Save. Polish items. Dispatched WP-H2.
- T+3:00 QA perf: first visit PASS on both servers (Perf 100, LCP 0.75-0.91 s, CLS 0, TBT ≤ 19 ms, A11y 100, BP 100); first-load JS 125.8 KB gz (≤ 150 PASS); memory flat over 3 min (+0.12 MB/min, 43 DOM nodes). Returning-user Lighthouse: CLS 0.144 (div.hero shifts 24 px) in 4/4 runs, Perf median ~84 — not reproduced in Playwright with throttling; to investigate and fix in WP-H3 after H2. Escape keydown on a sheet 632 ms (INP risk). History list, link field not code-split (home features; acceptable) — recap to verify.
- T+2:48 DIAGNOSIS returning-user CLS 0.144: HomeScreen's first render decided to show the privacy note from the mere existence of #shell-note (always in the DOM, hidden by .note-seen for returning users), so React rendered the note and removed it once settings loaded, shifting .hero 24 px. Fix (orchestrator, 1 statement): also require !html.note-seen.
- T+2:55 WP-H2 committed. Accepted trade-off: the 3 s start watchdog is skipped in demo mode (speech mock), because this machine's headless Chromium fake mic delivers no frames; real-speech mode is covered. Silence gap starts when the pause fires (first 20 s of zeros are treated as silence, not a gap).

## Packages
| Package | Owner files | Status |
|---|---|---|
| WP0 scaffold | config, placeholders | done, gates green (T+0:19) |
| WP-A core (meter, doubt, evidence, integrity, reducer) | src/core, reducer.ts | done T+0:26, 86 tests; review pending |
| WP-C1 UI shell + screens | src/client/ui, styles, App, index.html | done T+0:29; entry 98.7 KB gz; review pending |
| WP-C2 engine/capture/speech/storage/api | src/client/{session/engine,capture,speech,storage,api}, main.tsx | running |
| WP-B1 Worker API + pipeline + LLM adapters | src/server (not prompts) | running |
| WP-B2 CLI adapter, bridge, eval runner, smoke, fixture audio | src/node, scripts, evals/{load,score,run}.ts | running |

## Spend
| When | What | Est. cost |
|---|---|---|

## Skills missing
