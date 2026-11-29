import { useState, type ComponentType, type SVGProps } from "react";
import type { Level } from "@shared/level";
import type { KeyPoint, Report, Topic } from "@shared/report";
import { BAND_NAMES } from "@shared/meter";
import {
  IconAnswer,
  IconHeadphones,
  IconPaperclip,
  IconPen,
  IconPractice,
  IconShare,
  IconStudio,
  VerdictIcon,
} from "../icons";
import { Sheet } from "../Sheet";
import { shareReportAsText } from "../share/ShareReportButton";
import { SOURCE_FILE_INPUT_ID } from "./SourcesPanel";
import { PanelHead, useWorkspace } from "./Workspace";

type ResourceSpec = import("../ResourceSheet").ResourceSpec;
type ToolKey = "recap" | "exam" | "practice" | "gaps" | "notes" | "share";

interface Tool {
  key: ToolKey;
  /** Distinct from the in-report buttons ("Exam-ready answer: …", "Fix this gap", …) so names never clash. */
  label: string;
  tone: "blue" | "pink" | "green" | "orange" | "teal" | "violet";
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
}
const TOOLS: Tool[] = [
  { key: "recap", label: "Audio recap", tone: "blue", Icon: IconHeadphones },
  { key: "exam", label: "Exam answer", tone: "pink", Icon: IconAnswer },
  { key: "practice", label: "Practice quiz", tone: "green", Icon: IconPractice },
  { key: "gaps", label: "Gap fixes", tone: "orange", Icon: IconPen },
  { key: "notes", label: "Notes check", tone: "teal", Icon: IconPaperclip },
  { key: "share", label: "Share", tone: "violet", Icon: IconShare },
];

interface Props {
  /** A complete report, or null on home and while a report is still being made. */
  report: Report | null;
  canRecap?: boolean;
  canCheckNotes?: boolean;
  level?: Level;
  onOpen?: (spec: ResourceSpec, trigger: HTMLButtonElement) => void;
}

interface Choice {
  key: string;
  label: string;
  meta: string;
  spec: ResourceSpec;
  verdict?: KeyPoint["verdict"];
}

/**
 * Studio, after NotebookLM: one tile per study tool made from the report. Tools that work on one topic
 * (exam answer, practice quiz, gap fix) open straight away when there is one choice, and ask otherwise.
 */
export function StudioPanel({ report, canRecap = false, canCheckNotes = false, level, onOpen }: Props) {
  const ws = useWorkspace();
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
      })),
  );
  const topicChoices = (list: Topic[], kind: "exam-answer" | "practice"): Choice[] =>
    list.map((t) => ({
      key: t.id,
      label: t.title,
      meta: BAND_NAMES[t.band],
      spec: { kind, topic: t } as ResourceSpec,
    }));

  const enabled: Record<ToolKey, boolean> = {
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
    switch (key) {
      case "recap":
        onOpen?.({ kind: "recap", report }, trigger);
        return;
      case "exam":
        pick("Exam answer", topicChoices(topics, "exam-answer"), trigger);
        return;
      case "practice":
        pick("Practice quiz", topicChoices(gapTopics, "practice"), trigger);
        return;
      case "gaps":
        pick("Gap fixes", gapChoices, trigger);
        return;
      case "notes":
        ws.show("sources");
        window.setTimeout(() => document.getElementById(SOURCE_FILE_INPUT_ID)?.focus(), 0);
        return;
      case "share":
        shareReportAsText(report, level);
        return;
    }
  }

  return (
    <div className="panel">
      <PanelHead title="Studio" id="studio-h" />
      <p className="studio-banner">
        Fixes and recaps come back in your own mix of <span lang="hi">हिन्दी</span> and English
      </p>
      <div className="tiles">
        {TOOLS.map(({ key, label, tone, Icon }) =>
          report ? (
            <button
              key={key}
              type="button"
              className={`tile tile--${tone}`}
              disabled={!enabled[key]}
              onClick={(e) => run(key, e.currentTarget)}
            >
              <span className="tile__icon" aria-hidden="true">
                <Icon />
              </span>
              {label}
            </button>
          ) : (
            <div key={key} className={`tile tile--${tone} tile--idle`}>
              <span className="tile__icon" aria-hidden="true">
                <Icon />
              </span>
              {label}
            </div>
          ),
        )}
      </div>
      {!report && (
        <div className="empty">
          <IconStudio className="empty__icon" />
          <p className="empty__title">Studio output will appear here</p>
          <p className="small muted">
            After a session, turn your report into an audio recap, an exam-ready answer, a practice quiz or a gap fix.
          </p>
        </div>
      )}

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
                  <span className="choice__meta">{c.meta}</span>
                </span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}
