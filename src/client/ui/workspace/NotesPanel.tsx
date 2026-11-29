import { useRef } from "react";
import { useMaterialState, useSessionController } from "../../session/context";
import { LinkField } from "../LinkField";
import { IconLink, IconNotes, IconPaperclip } from "../icons";
import { PanelHead } from "./Workspace";

/** The one file input on a screen; the home step card opens it by id. */
export const NOTES_FILE_INPUT_ID = "notes-file";

interface Props {
  /** "home": notes for the next session. "report": check this report against notes. */
  mode: "home" | "report";
  /** Report mode: false for the sample report and while a report is still being made. */
  canAdd?: boolean;
}

/**
 * Your notes: a photo, a PDF or a link that Rewise checks the explanation against. One per session.
 * In the ink rail on wide screens, the Notes tab on phones.
 */
export function NotesPanel({ mode, canAdd = true }: Props) {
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

  // Home: one note per session, so the adder gives way to the attached note. Report: always offered,
  // since checking against different notes re-runs the report.
  const adder = canAdd && (mode === "report" || material.status !== "ready") && (
    <div className="notes__add">
      <label className="file-pick dropzone">
        <input
          ref={inputRef}
          id={NOTES_FILE_INPUT_ID}
          className="visually-hidden"
          type="file"
          accept="image/*,application/pdf"
          aria-disabled={uploading || undefined}
          onClick={(e) => {
            if (uploading) e.preventDefault();
          }}
          onChange={onChange}
        />
        <span className="dropzone__face">
          <IconPaperclip />
          {fileLabel}
        </span>
      </label>
      <LinkField retry={failedLink} disabled={uploading} />
    </div>
  );

  return (
    <div className="panel">
      <PanelHead title="Your notes" id="notes-h" />
      <p className="small muted">
        {mode === "report"
          ? canAdd
            ? "Add a photo or PDF of your notes, or a link, and Rewise checks this report against them."
            : "Notes you attach to a session show here."
          : "Rewise checks what you say against them. Optional."}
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
        <div className="note-list">
          <div className="note-item">
            <span className="note-item__icon" aria-hidden="true">
              {material.digest.kind === "link" ? <IconLink /> : <IconPaperclip />}
            </span>
            <span className="note-item__text">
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
            <IconNotes className="empty__icon" />
            <p className="empty__title">No notes yet</p>
            <p className="small muted">
              {mode === "home"
                ? "Snap a notebook page, add a chapter PDF, or paste a web page or YouTube link."
                : "This report was made from what you said alone."}
            </p>
          </div>
        )
      )}
    </div>
  );
}
