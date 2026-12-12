import { useEffect, useRef } from "react";
import { useSessionController, useSessionState } from "../session/context";
import { DOUBT_EXAMPLES } from "./doubt-examples";
import { IconMic } from "./icons";
import { TopBar } from "./TopBar";

type Platform = "ios-safari" | "ios-app" | "android-chrome" | "android-app";

export function detectPlatform(ua: string, standalone: boolean): Platform | null {
  if (/iPhone|iPad|iPod/i.test(ua)) return standalone ? "ios-app" : "ios-safari";
  if (/Android/i.test(ua)) return standalone ? "android-app" : "android-chrome";
  return null;
}

const GUIDES: Record<Platform, { title: string; steps: string[] }> = {
  "ios-safari": {
    title: "iPhone, in Safari",
    steps: ["Tap aA in the address bar.", "Tap Website Settings.", "Tap Microphone, then Allow.", "Reload the page."],
  },
  "ios-app": {
    title: "iPhone, Rewise on your Home Screen",
    steps: ["Open the Settings app.", "Tap Apps, then Safari.", "Tap Microphone, then Allow.", "Reopen Rewise."],
  },
  "android-chrome": {
    title: "Android, in Chrome",
    steps: [
      "Tap the icon to the left of the address.",
      "Tap Permissions.",
      "Tap Microphone, then Allow.",
      "Reload the page.",
    ],
  },
  "android-app": {
    title: "Android, Rewise installed as an app",
    steps: [
      "Long-press the Rewise icon.",
      "Tap App info.",
      "Tap Permissions.",
      "Tap Microphone, then Allow.",
    ],
  },
};
const ORDER: Platform[] = ["ios-safari", "ios-app", "android-chrome", "android-app"];

function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches)
  );
}

export default function PrimingScreen() {
  const controller = useSessionController();
  const { permission } = useSessionState();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const denied = permission === "denied";
  const mine = detectPlatform(navigator.userAgent, isStandalone());
  const ordered = mine ? [mine, ...ORDER.filter((p) => p !== mine)] : ORDER;

  useEffect(() => {
    // The blocked-microphone steps replace the tips in place: start them at the top.
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, [denied]);

  return (
    <div className="page">
      <TopBar onBack={() => controller.dispatch({ type: "PRIME_CANCEL" })} />
      <main className="screen">
        <div className="screen__body">
          {denied ? (
            <>
              <div className="stack">
                <h1 ref={headingRef} tabIndex={-1}>
                  Microphone is blocked
                </h1>
                <p className="lede">Rewise can't hear you until the microphone is allowed. Follow the steps for your phone.</p>
              </div>
              {ordered.map((p, i) => (
                <section key={p} className="card platform" aria-labelledby={`guide-${p}`}>
                  <h2 id={`guide-${p}`}>{GUIDES[p].title}</h2>
                  {mine && i === 0 && <p className="tag">Most likely your phone</p>}
                  <ol className="steps">
                    {GUIDES[p].steps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                </section>
              ))}
            </>
          ) : (
            <>
              <h1 ref={headingRef} tabIndex={-1}>
                Rewise needs your microphone
              </h1>
              <ul className="tips">
                <li>Put the phone on the desk.</li>
                <li>Explain in English, your own language, or a mix of both.</li>
                <li>Rewise stays silent until you stop.</li>
                <li>
                  <strong>Unsure about something? Say what it is.</strong> Rewise keeps the question and answers it in
                  your report. Saying “doubt” works too.
                  <ul className="examples" aria-label="Examples">
                    {DOUBT_EXAMPLES.map((e) => (
                      <li key={e}>
                        <q>{e}</q>
                      </li>
                    ))}
                  </ul>
                </li>
              </ul>
            </>
          )}
        </div>
        <div className="screen__actions">
          <button type="button" className="btn btn--primary" onClick={() => controller.dispatch({ type: "PRIME_CONTINUE" })}>
            <IconMic />
            {denied ? "Try again" : "Allow microphone"}
          </button>
          <button type="button" className="btn btn--quiet" onClick={() => controller.dispatch({ type: "PRIME_CANCEL" })}>
            Not now
          </button>
        </div>
      </main>
    </div>
  );
}
