import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMaterialState } from "../../session/context";
import { IconNotes, IconTools } from "../icons";

/**
 * The workspace shell: Notes | main | Study tools.
 * Wide screens: an ink rail on the left (the name, your notes, your recent sessions), the main area on
 * paper, and the study tools in their own column. Phones: one area at a time, switched by a bottom tab bar.
 * DOM order is main, recents, notes, tools, so the page's h1 comes first for screen readers and heading
 * checks; CSS grid places them on wide screens.
 */
export type PanelId = "notes" | "main" | "tools";

interface WorkspaceApi {
  show: (panel: PanelId) => void;
}
const WorkspaceContext = createContext<WorkspaceApi>({ show: () => undefined });
/** Lets panel content switch the visible panel on phones (no effect on wide screens, where all show). */
export const useWorkspace = () => useContext(WorkspaceContext);

interface Props {
  /** The rail's head (the top bar's left on phones): the way back. */
  brand: ReactNode;
  /** Top right: the class, the profile and Settings. */
  actions?: ReactNode;
  main: ReactNode;
  /** Label of the main tab on phones: "Session" on home, "Report" on a report. */
  mainLabel: string;
  mainIcon: ReactNode;
  notes: ReactNode;
  tools: ReactNode;
  /** Recent sessions: in the rail on wide screens, under the main area on phones. */
  recents?: ReactNode;
  /** Pinned under the main area: the Start bar on home, Share and Done on a report. */
  dock?: ReactNode;
  /** Phones: keep the dock on every tab (home's Start) or only on the main tab (report's Done). */
  dockOnAllTabs?: boolean;
  /** Phones: show the Notes tab while notes upload; on a report, return to the report once they are read. */
  followMaterial: "home" | "report";
  className?: string;
}

export function Workspace({
  brand,
  actions,
  main,
  mainLabel,
  mainIcon,
  notes,
  tools,
  recents,
  dock,
  dockOnAllTabs = false,
  followMaterial,
  className,
}: Props) {
  const [active, setActive] = useState<PanelId>("main");
  const id = useId();
  const material = useMaterialState();
  // Follow the notes as they upload: adjust state while rendering when the status changes (React's pattern
  // for state derived from a changing input), so the right panel shows in the same frame.
  const [seenStatus, setSeenStatus] = useState(material.status);
  if (seenStatus !== material.status) {
    setSeenStatus(material.status);
    if (material.status === "uploading" || material.status === "error") setActive("notes");
    else if (material.status === "ready") setActive(followMaterial === "home" ? "notes" : "main");
  }

  // Phones scroll the page, not the panel: each tab keeps its own place, so a look at the tools and back does not
  // lose where you were in the report.
  const places = useRef<Partial<Record<PanelId, number>>>({});
  const shownTab = useRef(active);
  useLayoutEffect(() => {
    if (shownTab.current === active) return;
    shownTab.current = active;
    if (document.scrollingElement) document.scrollingElement.scrollTop = places.current[active] ?? 0;
  }, [active]);
  const show = (next: PanelId) => {
    if (next !== active) places.current[active] = document.scrollingElement?.scrollTop ?? 0;
    setActive(next);
  };

  const tabs: Array<{ id: PanelId; label: string; icon: ReactNode }> = [
    { id: "notes", label: "Notes", icon: <IconNotes /> },
    { id: "main", label: mainLabel, icon: mainIcon },
    { id: "tools", label: "Tools", icon: <IconTools /> },
  ];
  const panelId = (p: PanelId) => `${id}-${p}`;
  const showDock = dock && (dockOnAllTabs || active === "main");

  return (
    <WorkspaceContext.Provider value={{ show }}>
      <div className={`ws${className ? ` ${className}` : ""}`} data-active={active}>
        <header className="ws-top">
          <div className="ws-top__brand">{brand}</div>
          <div className="ws-top__actions">{actions}</div>
        </header>
        <main className="ws-grid">
          <div id={panelId("main")} className="ws-panel ws-panel--main" data-active={active === "main"}>
            {main}
          </div>
          {recents && <div className="ws-recents">{recents}</div>}
          <section
            id={panelId("notes")}
            className="ws-panel ws-panel--notes"
            data-active={active === "notes"}
            aria-label="Notes"
          >
            {notes}
          </section>
          <section
            id={panelId("tools")}
            className="ws-panel ws-panel--tools"
            data-active={active === "tools"}
            aria-label="Study tools"
          >
            {tools}
          </section>
          {dock && (
            <div className="ws-dock" data-shown={showDock ? "true" : "false"}>
              {dock}
            </div>
          )}
        </main>
        <div className="ws-tabs" role="tablist" aria-label="Panels">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              className="ws-tab"
              aria-selected={active === t.id}
              aria-controls={panelId(t.id)}
              onClick={() => {
                // Tapping the tab you are on goes to its top, as apps do.
                if (t.id === active && document.scrollingElement) document.scrollingElement.scrollTop = 0;
                show(t.id);
              }}
            >
              <span className="ws-tab__icon" aria-hidden="true">
                {t.icon}
              </span>
              <span className="ws-tab__label">{t.label}</span>
            </button>
          ))}
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}

/** The app mark: a marigold speech bubble with ink voice bars. */
export function LogoMark() {
  return (
    <svg className="logo-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path
        d="M5 10a5 5 0 0 1 5-5h12a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5h-8.5L8 27.5V22.6A5 5 0 0 1 5 18z"
        className="logo-mark__bubble"
      />
      <path d="M11 12v4M14 10v8M17 11v6M20 13v2" className="logo-mark__bars" />
    </svg>
  );
}

/** Section head inside a panel: title on the left, optional control on the right. */
export function PanelHead({ title, id, children }: { title: string; id?: string; children?: ReactNode }) {
  return (
    <div className="panel-head">
      <h2 id={id}>{title}</h2>
      {children}
    </div>
  );
}
