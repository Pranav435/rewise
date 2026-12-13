import { useRef } from "react";
import { attachedMaterial } from "@shared/controller";
import { MAX_MATERIALS, materialParts } from "@shared/material";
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
 * Your notes: photos, PDFs and links that Rewise checks the explanation against, up to MAX_MATERIALS a session.
 * In the ink rail on wide screens, the Notes tab on phones.
 */
export function NotesPanel({ mode, canAdd = true }: Props) {
  const controller = useSessionController();
  const material = useMaterialState();
  const inputRef = useRef<HTMLInputElement>(null);
  const uploading = material.status === "uploading";
  const parts = materialParts(attachedMaterial(material));
  const room = parts.length < MAX_MATERIALS;

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (files.length > 0 && !uploading) void controller.attachMaterials(files);
  }

  // A failed link is told apart by its label (links are labelled by their address, files by their name).
  const failedLink = material.status === "error" && /^https?:\/\//i.test(material.fileName);
  const fileLabel =
    mode === "report"
      ? parts.length > 0
        ? "Add more notes"
        : "Check against my notes"
      : material.status === "error" && !failedLink
        ? "Try another file"
        : parts.length > 0
          ? "Add another photo or PDF"
          : "Add a photo or PDF";

  // Offered until the session has MAX_MATERIALS notes. On a report, more notes re-run the report against them all.
  const adder = canAdd && room && (
    <div className="notes__add">
      <label className="file-pick dropzone">
        <input
          ref={inputRef}
          id={NOTES_FILE_INPUT_ID}
          className="visually-hidden"
          type="file"
          accept="image/*,application/pdf"
          multiple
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
            ? "Add photos or PDFs of your notes, or links, and Rewise checks this report against them."
            : "Notes you attach to a session show here."
          : `Rewise checks what you say against them. Optional: up to ${MAX_MATERIALS} photos, PDFs or links.`}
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
          Reading {material.fileName}…{material.waiting > 0 && ` ${material.waiting} more after this.`}
        </p>
      )}

      {parts.length > 0 ? (
        <ul className="note-list" aria-label={`${parts.length} ${parts.length === 1 ? "note" : "notes"} attached`}>
          {parts.map((part) => {
            const name = part.kind === "link" ? part.title : part.fileName;
            return (
              <li className="note-item" key={part.id}>
                <span className="note-item__icon" aria-hidden="true">
                  {part.kind === "link" ? <IconLink /> : <IconPaperclip />}
                </span>
                <span className="note-item__text">
                  <span className="small muted">{part.kind === "link" ? "From a link" : "Notes attached"}</span>
                  <span className="card__title" title={name}>
                    {name}
                  </span>
                </span>
                {mode === "home" && (
                  <button
                    type="button"
                    className="btn btn--outline"
                    aria-label={`Remove ${name}`}
                    disabled={uploading}
                    onClick={() => {
                      controller.removeMaterial(part.id);
                      window.setTimeout(() => inputRef.current?.focus(), 0);
                    }}
                  >
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        !uploading && (
          <div className="empty">
            <IconNotes className="empty__icon" />
            <p className="empty__title">No notes yet</p>
            <p className="small muted">
              {mode === "home"
                ? "Snap a notebook page, add a chapter PDF, or paste a link to a web page."
                : "This report was made from what you said alone."}
            </p>
          </div>
        )
      )}
    </div>
  );
}
