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

## Autonomous decisions
- T+0:13 Q1 answered free-text: treated as 'first prototype, quality-first, stable and visually polished'.
- T+0:13 Spend cap is $0 (owner). Live analysis + evals go through Claude Code CLI (`claude -p`) on the owner's subscription; cap ~8 full eval runs.
- T+0:13 Speech switched Soniox -> Deepgram by owner after Soniox free credit ended (https://soniox.com/blog/2025-10-27-free-credits-update-for-soniox-api). Deepgram Nova-3 multi includes Hindi code-switching (https://deepgram.com/changelog/nova-3-multilingual-ga).
- T+0:13 No deploy this run (owner). G1  'served over HTTPS at the chosen host' becomes local HTTPS (vite preview + basic-ssl / cloudflared quick tunnel). `wrangler deploy --dry-run` kept green.
- T+0:13 Decision 19 'Open': no access code, no rate limits; session cap and upload caps kept.
- T+0:13 Audio recap uses device speechSynthesis (free).

## Spend
| When | What | Est. cost |
|---|---|---|

## Skills missing
