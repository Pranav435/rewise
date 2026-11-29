import { useRef } from "react";
import { useMaterialState, useSessionController } from "../../session/context";
import { LinkField } from "../LinkField";
import { IconDoc, IconLink, IconPaperclip, IconPlus } from "../icons";
import { PanelHead } from "./Workspace";

/** The one file input on a screen; the home suggestion card opens it by id. */
export const SOURCE_FILE_INPUT_ID = "source-file";

interface Props {
  /** "home": notes for the next session. "report": check this report against notes. */
  mode: "home" | "report";
  /** Report mode: false for the sample report and while a report is still being made. */
  canAdd?: boolean;
}

/**
 * Sources panel, after NotebookLM: add buttons, a link box, the attached source as a row, and an empty
 * state that says what goes here. Rewise holds one source per session (a photo, a PDF or a link).
 */
export function SourcesPanel({ mode, canAdd = true }: Props) {
  const controller = useSessionController();
  const material = useMaterialState();
  const inputRef = useRef<HTMLInputElement>(null);
  const uploading = material.status === "uploading";

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file && !uploading) void controller.attachMaterial(file);
  }

  // A failed link is told apart by its label (links are labelled by their address, files by their name).
  const failedLink = material.status === "error" && /^https?:\/\//i.test(material.fileName);
  const fileLabel =
    mode === "report"
      ? "Check against my notes"
      : material.status === "error" && !failedLink
        ? "Try another file"
        : "Add a photo or PDF";

  // Home: one source per session, so the adder gives way to the attached row. Report: always offered,
  // since checking against different notes re-runs the report.
  const adder = canAdd && (mode === "report" || material.status !== "ready") && (
    <div className="sources__add">
      <label className="file-pick">
        <input
          ref={inputRef}
          id={SOURCE_FILE_INPUT_ID}
          className="visually-hidden"
          type="file"
          accept="image/*,application/pdf"
          aria-disabled={uploading || undefined}
          onClick={(e) => {
            if (uploading) e.preventDefault();
          }}
          onChange={onChange}
        />
        <span className="btn btn--soft">
          {mode === "report" ? <IconPaperclip /> : <IconPlus />}
          {fileLabel}
        </span>
      </label>
      <LinkField retry={failedLink} disabled={uploading} />
    </div>
  );

  return (
    <div className="panel">
      <PanelHead title="Sources" id="sources-h" />
      <p className="small muted">
        {mode === "report"
          ? canAdd
            ? "Add a photo or PDF of your notes, or a link, and Rewise checks this report against them."
            : "Notes you attach to a session show here."
          : "Add your notes. Rewise checks what you say against them."}
      </p>
      {adder}

      {material.status === "error" && (
        <p className="notice notice--error">
          Couldn't use {material.fileName}. {material.message}
        </p>
      )}
      {uploading && (
        <p className="status-line" aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          Reading {material.fileName}…
        </p>
      )}

      {material.status === "ready" ? (
        <div className="source-list">
          <div className="source-item">
            <span className="source-item__icon" aria-hidden="true">
              {material.digest.kind === "link" ? <IconLink /> : <IconPaperclip />}
            </span>
            <span className="source-item__text">
              <span className="small muted">{material.digest.kind === "link" ? "From a link" : "Notes attached"}</span>
              <span
                className="card__title"
                title={material.digest.kind === "link" ? material.digest.title : material.digest.fileName}
              >
                {material.digest.kind === "link" ? material.digest.title : material.digest.fileName}
              </span>
            </span>
          </div>
          {mode === "home" && (
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => {
                controller.clearMaterial();
                window.setTimeout(() => inputRef.current?.focus(), 0);
              }}
            >
              Remove
            </button>
          )}
        </div>
      ) : (
        !uploading && (
          <div className="empty">
            <IconDoc className="empty__icon" />
            <p className="empty__title">Saved sources will appear here</p>
            <p className="small muted">
              {mode === "home"
                ? "A photo of your notebook, a chapter PDF, a web page or a YouTube video."
                : "This report was made from what you said alone."}
            </p>
          </div>
        )
      )}
    </div>
  );
}
