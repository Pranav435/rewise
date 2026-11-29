import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { useMaterialState } from "../../session/context";
import { IconDoc, IconStudio } from "../icons";
import { ThemeButton } from "../ThemeButton";

/**
 * The workspace shell, after NotebookLM: Sources | main | Studio.
 * Wide screens show all three panels side by side. Phones show one panel at a time with a bottom tab bar.
 * DOM order is main, Sources, Studio, so the page's h1 comes first for screen readers and heading checks;
 * CSS grid areas put Sources on the left on wide screens.
 */
export type PanelId = "sources" | "main" | "studio";

interface WorkspaceApi {
  show: (panel: PanelId) => void;
}
const WorkspaceContext = createContext<WorkspaceApi>({ show: () => undefined });
/** Lets panel content switch the visible panel on phones (no effect on wide screens, where all show). */
export const useWorkspace = () => useContext(WorkspaceContext);

interface Props {
  /** Left side of the top bar: the wordmark (h1 on home) or a breadcrumb. */
  brand: ReactNode;
  /** Right side of the top bar, before the theme control. */
  actions?: ReactNode;
  main: ReactNode;
  /** Label of the main tab on phones: "Session" on home, "Report" on a report. */
  mainLabel: string;
  mainIcon: ReactNode;
  sources: ReactNode;
  studio: ReactNode;
  /** Pinned under the main panel: the Start bar on home, Share and Done on a report. */
  dock?: ReactNode;
  /** Phones: keep the dock on every tab (home's Start) or only on the main tab (report's Done). */
  dockOnAllTabs?: boolean;
  /** Phones: show the Sources tab while notes upload; on a report, return to the report once they are read. */
  followMaterial: "home" | "report";
  className?: string;
}

export function Workspace({
  brand,
  actions,
  main,
  mainLabel,
  mainIcon,
  sources,
  studio,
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
    if (material.status === "uploading" || material.status === "error") setActive("sources");
    else if (material.status === "ready") setActive(followMaterial === "home" ? "sources" : "main");
  }

  const tabs: Array<{ id: PanelId; label: string; icon: ReactNode }> = [
    { id: "sources", label: "Sources", icon: <IconDoc /> },
    { id: "main", label: mainLabel, icon: mainIcon },
    { id: "studio", label: "Studio", icon: <IconStudio /> },
  ];
  const panelId = (p: PanelId) => `${id}-${p}`;
  const showDock = dock && (dockOnAllTabs || active === "main");

  return (
    <WorkspaceContext.Provider value={{ show: setActive }}>
      <div className={`ws${className ? ` ${className}` : ""}`} data-active={active}>
        <header className="ws-top">
          <div className="ws-top__brand">{brand}</div>
          <div className="ws-top__actions">
            {actions}
            <ThemeButton />
          </div>
        </header>
        <main className="ws-grid">
          <div id={panelId("main")} className="ws-panel ws-panel--main" data-active={active === "main"}>
            {main}
          </div>
          <section
            id={panelId("sources")}
            className="ws-panel ws-panel--sources"
            data-active={active === "sources"}
            aria-label="Sources"
          >
            {sources}
          </section>
          <section
            id={panelId("studio")}
            className="ws-panel ws-panel--studio"
            data-active={active === "studio"}
            aria-label="Studio"
          >
            {studio}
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
                setActive(t.id);
                window.scrollTo({ top: 0 });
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

/** The app mark: a speech bubble with voice bars, drawn as one flat glyph. */
export function LogoMark() {
  return (
    <svg className="logo-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" className="logo-mark__bg" />
      <path d="M8 9.5a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7.5L9.5 24v-3.6A3 3 0 0 1 8 17.5z" className="logo-mark__bubble" />
      <path d="M12 12.5v3M14.7 11v6M17.3 10.5v7M20 12.5v3" className="logo-mark__bars" />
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
