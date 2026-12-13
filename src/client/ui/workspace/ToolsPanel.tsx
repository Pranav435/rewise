import { useId, useState, type ComponentType, type SVGProps } from "react";
import type { Level } from "@shared/level";
import type { KeyPoint, Report, Topic } from "@shared/report";
import { BAND_NAMES } from "@shared/meter";
import {
  IconAnswer,
  IconHeadphones,
  IconLock,
  IconPaperclip,
  IconPen,
  IconPractice,
  IconShare,
  IconTalk,
  VerdictIcon,
} from "../icons";
import { Sheet } from "../Sheet";
import { shareReportAsText } from "../share/share-report";
import { NOTES_FILE_INPUT_ID } from "./NotesPanel";
import { PanelHead, useWorkspace } from "./Workspace";
import { useToolStatuses, type ToolStatus } from "../resources/use-tools";
import { toolKeyOf } from "@shared/study-tools";

type ResourceSpec = import("../ResourceSheet").ResourceSpec;
type ToolKey = "talk" | "recap" | "exam" | "practice" | "gaps" | "notes" | "share";

interface Tool {
  key: ToolKey;
  /** The tool's name, and the title of the sheet it opens. */
  label: string;
  desc: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
}
const TOOLS: Tool[] = [
  { key: "talk", label: "Talk it through", desc: "Ask your doubts out loud; Rewise talks back", Icon: IconTalk },
  { key: "recap", label: "2-minute recap", desc: "Your session, read aloud", Icon: IconHeadphones },
  { key: "exam", label: "Exam-ready answer", desc: "Your explanation, written for the exam", Icon: IconAnswer },
  { key: "practice", label: "Practice questions", desc: "Questions on your gaps only", Icon: IconPractice },
  { key: "gaps", label: "Gap fixes", desc: "A short fix for each gap", Icon: IconPen },
  { key: "notes", label: "Notes check", desc: "Re-check with your notes", Icon: IconPaperclip },
  { key: "share", label: "Share report", desc: "Send the report as text", Icon: IconShare },
];

interface Props {
  /** A complete report, or null on home and while a report is still being made. */
  report: Report | null;
  canRecap?: boolean;
  canCheckNotes?: boolean;
  /** Talk it through: a complete report of the student's own (never the sample). */
  canTalk?: boolean;
  level?: Level;
  /** The report's session: its study tools show whether they are being made or ready. */
  sessionId?: string | null;
  onOpen?: (spec: ResourceSpec, trigger: HTMLButtonElement) => void;
  /** Opens Talk it through. Called inside the tap (iOS: the voice and microphone are primed there). */
  onTalk?: (trigger: HTMLButtonElement) => void;
}

interface Choice {
  key: string;
  label: string;
  meta: string;
  spec: ResourceSpec;
  /** Where the tool it opens is kept (toolKeyOf). */
  toolKey: string;
  verdict?: KeyPoint["verdict"];
}

/**
 * Study tools made from a report. The report itself only marks what you said; everything you can do with
 * it lives here. Tools that work on one topic or one gap (exam answer, practice, gap fix) open straight
 * away when there is one choice, and ask otherwise.
 */
export function ToolsPanel({ report, canRecap = false, canCheckNotes = false, canTalk = false, level, sessionId, onOpen, onTalk }: Props) {
  const ws = useWorkspace();
  const id = useId();
  const [chooser, setChooser] = useState<{ title: string; choices: Choice[]; trigger: HTMLButtonElement } | null>(
    null,
  );

  const topics: Topic[] = report?.topics ?? [];
  const gapTopics = topics.filter((t) => t.keyPoints.some((k) => k.verdict !== "solid"));
  const gapChoices: Choice[] = topics.flatMap((t) =>
    t.keyPoints
      .filter((k) => k.verdict !== "solid")
      .map((k) => ({
        key: `${t.id}-${k.id}`,
        label: k.statement,
        meta: t.title,
        verdict: k.verdict,
        spec: { kind: "gap-fix", topic: t, keyPoint: k } as ResourceSpec,
        toolKey: toolKeyOf("gap-fix", t.id, k.id),
      })),
  );
  const topicChoices = (list: Topic[], kind: "exam-answer" | "practice"): Choice[] =>
    list.map((t) => ({
      key: t.id,
      label: t.title,
      meta: BAND_NAMES[t.band],
      spec: { kind, topic: t } as ResourceSpec,
      toolKey: toolKeyOf(kind, t.id),
    }));

  // Tools made in the background (or kept from before): the list says which are being made and which are ready.
  const toolKeys: Partial<Record<ToolKey, string[]>> = report
    ? {
        recap: canRecap ? [toolKeyOf("recap")] : [],
        exam: topics.map((t) => toolKeyOf("exam-answer", t.id)),
        practice: gapTopics.map((t) => toolKeyOf("practice", t.id)),
        gaps: gapChoices.map((c) => c.toolKey),
      }
    : {};
  const statuses = useToolStatuses(report ? (sessionId ?? report.sessionId) : null, Object.values(toolKeys).flat());
  const statusLine = (key: ToolKey): string | null => {
    const keys = toolKeys[key] ?? [];
    if (keys.some((k) => statuses[k] === "making")) return "Making…";
    const ready = keys.filter((k) => statuses[k] === "ready").length;
    if (ready === 0) return null;
    if (key === "recap") return "Ready to listen";
    return ready === keys.length ? "Ready" : `${ready} of ${keys.length} ready`;
  };

  const enabled: Record<ToolKey, boolean> = {
    talk: !!report && canTalk && !!onTalk,
    recap: !!report && canRecap,
    exam: topics.length > 0,
    practice: gapTopics.length > 0,
    gaps: gapChoices.length > 0,
    notes: !!report && canCheckNotes,
    share: !!report,
  };

  function pick(title: string, choices: Choice[], trigger: HTMLButtonElement) {
    if (choices.length === 1) onOpen?.(choices[0]!.spec, trigger);
    else setChooser({ title, choices, trigger });
  }

  function run(key: ToolKey, trigger: HTMLButtonElement) {
    if (!report) return;
    // Safari does not focus a button on tap. The "Choose one" sheet returns focus to whatever had it when it
    // opened, and the sheet picked from it inherits that, so focus the tool first or it lands on the page.
    trigger.focus();
    switch (key) {
      case "talk":
        onTalk?.(trigger);
        return;
      case "recap":
        onOpen?.({ kind: "recap", report }, trigger);
        return;
      case "exam":
        pick("Exam-ready answer", topicChoices(topics, "exam-answer"), trigger);
        return;
      case "practice":
        pick("Practice questions", topicChoices(gapTopics, "practice"), trigger);
        return;
      case "gaps":
        pick("Gap fixes", gapChoices, trigger);
        return;
      case "notes":
        ws.show("notes");
        window.setTimeout(() => document.getElementById(NOTES_FILE_INPUT_ID)?.focus(), 0);
        return;
      case "share":
        shareReportAsText(report, level);
        return;
    }
  }

  return (
    <div className="panel">
      <PanelHead title="Study tools" id="tools-h">
        {!report && (
          <span className="locked-note">
            <IconLock />
            After your first report
          </span>
        )}
      </PanelHead>
      <ul className="tools" aria-labelledby="tools-h">
        {TOOLS.map(({ key, label, desc, Icon }) => {
          const labelId = `${id}-${key}`;
          const descId = `${id}-${key}-desc`;
          const status = enabled[key] ? statusLine(key) : null;
          const body = (
            <>
              <span className="tool__icon" aria-hidden="true">
                <Icon />
              </span>
              <span className="tool__text">
                <span className="tool__label" id={labelId}>
                  {label}
                </span>
                <span className="tool__desc" id={descId}>
                  {desc}
                  {status && <span className="tool__status">{status}</span>}
                </span>
              </span>
            </>
          );
          return (
            <li key={key}>
              {report ? (
                <button
                  type="button"
                  className="tool"
                  aria-labelledby={labelId}
                  aria-describedby={descId}
                  disabled={!enabled[key]}
                  onClick={(e) => run(key, e.currentTarget)}
                >
                  {body}
                </button>
              ) : (
                <div className="tool tool--locked">{body}</div>
              )}
            </li>
          );
        })}
      </ul>

      {chooser && (
        <Sheet title={chooser.title} subtitle="Choose one" onClose={() => setChooser(null)}>
          <div className="choices">
            {chooser.choices.map((c) => (
              <button
                key={c.key}
                type="button"
                className={`choice${c.verdict ? ` group--${c.verdict}` : ""}`}
                onClick={() => {
                  const { trigger } = chooser;
                  setChooser(null);
                  onOpen?.(c.spec, trigger);
                }}
              >
                {c.verdict && <VerdictIcon verdict={c.verdict} />}
                <span className="choice__text">
                  <span className="choice__label">{c.label}</span>
                  <span className="choice__meta">
                    {c.meta}
                    {choiceStatus(statuses[c.toolKey])}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}

function choiceStatus(status: ToolStatus | undefined): string {
  if (status === "making") return " · Making…";
  return status === "ready" ? " · Ready" : "";
}
