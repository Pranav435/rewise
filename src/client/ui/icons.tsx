import type { SVGProps } from "react";
import type { Verdict } from "@shared/report";

/** One line set: 24-unit grid drawn at 20px, 1.75 stroke, colour from the text role. */
type P = SVGProps<SVGSVGElement>;
const base = (p: P): P => ({
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.75,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
  ...p,
});

export const IconMic = (p: P) => (
  <svg {...base(p)}>
    <rect x="9" y="3" width="6" height="11.5" rx="3" />
    <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
  </svg>
);
export const IconStop = (p: P) => (
  <svg {...base(p)}>
    <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" />
  </svg>
);
export const IconClose = (p: P) => (
  <svg {...base(p)}>
    <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
  </svg>
);
export const IconPaperclip = (p: P) => (
  <svg {...base(p)}>
    <path d="M19.5 11.5l-7.6 7.6a4.8 4.8 0 0 1-6.8-6.8l8-8a3.2 3.2 0 0 1 4.6 4.6l-7.9 7.9a1.6 1.6 0 0 1-2.3-2.3l7.1-7.1" />
  </svg>
);
export const IconChevron = (p: P) => (
  <svg {...base(p)}>
    <path d="M9.5 6l6 6-6 6" />
  </svg>
);
export const IconBack = (p: P) => (
  <svg {...base(p)}>
    <path d="M19 12H5.5M11 6l-6 6 6 6" />
  </svg>
);
export const IconPlay = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />
  </svg>
);
export const IconPause = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 6v12M15 6v12" strokeWidth={2.5} />
  </svg>
);
export const IconHeadphones = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 15v-3a8 8 0 0 1 16 0v3" />
    <rect x="3.5" y="14" width="4.5" height="6.5" rx="1.5" />
    <rect x="16" y="14" width="4.5" height="6.5" rx="1.5" />
  </svg>
);
/** Exam-ready answer: a ruled answer sheet. */
export const IconAnswer = (p: P) => (
  <svg {...base(p)}>
    <path d="M6.5 3.5h8l4 4v12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" />
    <path d="M14.5 3.5v4h4M8.5 12h7M8.5 15.5h7M8.5 8.5h3" />
  </svg>
);
/** Practice questions: a question in a speech card. */
export const IconPractice = (p: P) => (
  <svg {...base(p)}>
    <path d="M4.5 5.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H11l-4.5 4v-4a2 2 0 0 1-2-2z" />
    <path d="M10 8.2a2.1 2.1 0 1 1 2.8 2c-.5.2-.8.6-.8 1.1v.4M12 14v.01" />
  </svg>
);
export const IconShare = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 15V3.5M7.5 8L12 3.5 16.5 8" />
    <path d="M5 12.5v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
  </svg>
);
export const IconTrash = (p: P) => (
  <svg {...base(p)}>
    <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.1a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7" />
  </svg>
);
/** Memory: a light bulb (what Rewise has learned). */
export const IconBulb = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 17.5h6M10 20.5h4M12 3.5a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2v1h5v-1c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3.5z" />
  </svg>
);
export const IconLink = (p: P) => (
  <svg {...base(p)}>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </svg>
);
export const IconCheck = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
export const IconPlus = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
/** Fix a gap: the teacher's pen. */
export const IconPen = (p: P) => (
  <svg {...base(p)}>
    <path d="M15.5 4.5l4 4L9 19l-5 1 1-5z" />
    <path d="M13.5 6.5l4 4" />
  </svg>
);
/** Sources tab and empty state: a page. */
export const IconDoc = (p: P) => (
  <svg {...base(p)}>
    <path d="M6.5 3.5h7l4 4v12a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" />
    <path d="M13.5 3.5v4h4M8.5 12.5h7M8.5 16h5" />
  </svg>
);
/** Studio tab: tools laid out on a tray. */
export const IconStudio = (p: P) => (
  <svg {...base(p)}>
    <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
    <path d="M17 13.5v7M13.5 17h7" />
  </svg>
);
/** Suggestion cards: the turn arrow used for "start this". */
export const IconTurn = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 5v6a4 4 0 0 0 4 4h10M15 11l4 4-4 4" />
  </svg>
);
export const IconClock = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="13" r="7.5" />
    <path d="M12 9.5V13l2.5 1.5M10 2.5h4" />
  </svg>
);
/** Notes tab: a spiral notebook. */
export const IconNotes = (p: P) => (
  <svg {...base(p)}>
    <rect x="5.5" y="3.5" width="14" height="17" rx="2" />
    <path d="M3.5 7.5h3M3.5 12h3M3.5 16.5h3M10 8h6M10 11.5h6M10 15h4" />
  </svg>
);
/** Tools tab: a small stack of study cards. */
export const IconTools = (p: P) => (
  <svg {...base(p)}>
    <rect x="3.5" y="7.5" width="13" height="13" rx="2.5" />
    <path d="M7.5 4.5h10a3 3 0 0 1 3 3v10" />
    <path d="M7 14l2 2 4-4.5" />
  </svg>
);
export const IconLock = (p: P) => (
  <svg {...base(p)}>
    <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
    <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
  </svg>
);

/*
 * Illustrations for the three steps of a session. Flat shapes in the page's own colours (classes in
 * global.css), drawn for this product: a voice, a parked doubt, a page marked by a teacher.
 */
const art = { viewBox: "0 0 96 64", "aria-hidden": true, focusable: false } as const;
const BARS = [12, 24, 36, 20, 42, 28, 16, 32, 22, 12];
export function ArtSpeak() {
  return (
    <svg className="art" {...art}>
      <rect x="10" y="10" width="18" height="30" rx="9" className="art-ink-fill" />
      <path d="M6 32a13 13 0 0 0 26 0M19 45v8M13 53h12" className="art-ink-line" />
      {BARS.map((h, i) => (
        <path key={i} d={`M${40 + i * 5.2} ${32 - h / 2}v${h}`} className="art-brand-line" />
      ))}
    </svg>
  );
}
export function ArtDoubt() {
  return (
    <svg className="art" {...art}>
      <path d="M14 10h56a8 8 0 0 1 8 8v20a8 8 0 0 1-8 8H40l-12 10V46H14a8 8 0 0 1-8-8V18a8 8 0 0 1 8-8z" className="art-sky-fill" />
      <path d="M36.5 22a5.5 5.5 0 1 1 7.6 5.1c-1.4.6-2.1 1.6-2.1 3V31M42 37v.5" className="art-sky-line" />
      <rect x="54" y="20" width="16" height="6" rx="3" className="art-sky-line-fill" />
      <rect x="54" y="30" width="10" height="6" rx="3" className="art-sky-line-fill" />
      <circle cx="84" cy="12" r="6" className="art-brand-fill" />
    </svg>
  );
}
export function ArtMarks() {
  return (
    <svg className="art" {...art}>
      <rect x="18" y="4" width="62" height="56" rx="6" className="art-page" />
      <path d="M38 18h32M38 32h28M38 46h30" className="art-rule" />
      <path d="M24 18.5c1.4 1 2.6 2.4 3.6 4.2 2-4.2 4.8-7.6 8.8-10.6" className="art-solid" />
      <path d="M31 27.5c-4-.5-7.3 2-7.4 5.6-.1 3.4 2.6 6 6 6 3.4.1 6-2.5 6-5.7 0-3-2.2-5.2-5.2-5.8" className="art-missed" />
      <path d="M25 41.5l9 9.5M34 41.5l-9 9.5" className="art-wrong" />
    </svg>
  );
}
/** A voice note's waveform: fixed bars, drawn once (decorative, not live). */
export function ArtWave({ bars = 28 }: { bars?: number }) {
  const hs = Array.from({ length: bars }, (_, i) => 6 + Math.round(Math.abs(Math.sin(i * 1.7) * 14 + Math.cos(i * 0.6) * 6)));
  return (
    <svg className="art-wave" viewBox={`0 0 ${bars * 6} 40`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {hs.map((h, i) => (
        <path key={i} d={`M${i * 6 + 3} ${20 - h / 2}v${h}`} />
      ))}
    </svg>
  );
}

export const IconSettings = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);
export const IconUser = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
  </svg>
);

export const IconSun = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
  </svg>
);
export const IconMoon = (p: P) => (
  <svg {...base(p)}>
    <path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z" />
  </svg>
);
export const IconMonitor = (p: P) => (
  <svg {...base(p)}>
    <rect x="3" y="4.5" width="18" height="12" rx="2" />
    <path d="M9 20h6M12 16.5V20" />
  </svg>
);

/*
 * Verdict marks: a teacher's checking pen. Drawn as single loose strokes so they read as handwriting,
 * and they differ by shape (tick, half tick, circle, cross), never by colour alone.
 */
const pen = (p: P): P => ({ ...base(p), strokeWidth: 2.1 });

/** Solid: a tick. */
export const IconSolid = (p: P) => (
  <svg {...pen(p)}>
    <path d="M4.2 12.9c1.7 1.2 3.2 2.9 4.5 5 2.4-5.1 6-9.6 11.1-13.1" />
  </svg>
);
/** Partial: a tick with a cut through it, the half-mark. */
export const IconPartial = (p: P) => (
  <svg {...pen(p)}>
    <path d="M4.2 12.9c1.7 1.2 3.2 2.9 4.5 5 2.4-5.1 6-9.6 11.1-13.1" />
    <path d="M11.2 8.4c1.4 1.3 3 3 4.4 4.9" />
  </svg>
);
/** Missed: the circle a teacher draws round what is not there. */
export const IconMissed = (p: P) => (
  <svg {...pen(p)}>
    <path d="M13.4 4.3c-4.7-.6-9 2.7-9.2 7.3-.2 4.4 3.3 7.9 7.8 8 4.4.1 7.9-3.2 7.9-7.4 0-3.9-2.9-6.9-6.8-7.6-1.5-.3-3 .1-4.1.8" />
  </svg>
);
/** Wrong: a cross. */
export const IconWrong = (p: P) => (
  <svg {...pen(p)}>
    <path d="M5.8 5.4c4 4.1 8.2 8.7 12.6 13.6" />
    <path d="M18.6 5.6c-4.6 3.9-8.9 8.4-12.9 13.2" />
  </svg>
);

export function VerdictIcon({ verdict }: { verdict: Verdict }) {
  switch (verdict) {
    case "solid":
      return <IconSolid />;
    case "partial":
      return <IconPartial />;
    case "missed":
      return <IconMissed />;
    case "wrong":
      return <IconWrong />;
  }
}

/** The signature pen underline under one phrase of the home headline. Decorative. */
export function PenUnderline() {
  return (
    <svg className="pen-underline" viewBox="0 0 200 14" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d="M3 9.5C46 4.6 104 3.4 197 6.2" />
      <path d="M28 12c42-2.6 92-3.1 136-1.9" />
    </svg>
  );
}
