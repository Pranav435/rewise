import { useEffect, useId, useState } from "react";
import {
  BOARD_LABELS,
  NATIONAL_BOARDS,
  SCHOOL_MAX,
  SPEAKING_LANGUAGES,
  STATE_BOARDS,
  type BoardId,
  type SpeakingLanguage,
} from "@shared/account";
import { LEVELS, LEVEL_LABELS, type Level } from "@shared/level";
import type { SyllabusResponse } from "@shared/syllabus";
import { accountApi } from "../../account/api";

export interface StudyValues {
  level: Level | null;
  board: BoardId | null;
  speakingLanguage: SpeakingLanguage | null;
  school?: string | null;
}

/**
 * Class, board, speaking language (and school, on a profile). Every one optional; blank means "not set". The language
 * list is every language Rewise listens in (src/shared/account.ts SPEAKING_LANGUAGES). Two columns on wide screens.
 */
export function StudyFields({
  value,
  onChange,
  withSchool = false,
}: {
  value: StudyValues;
  onChange: (next: StudyValues) => void;
  withSchool?: boolean;
}) {
  const id = useId();
  return (
    <div className="fields">
      <div className="field">
        <label className="field__label" htmlFor={`${id}-level`}>
          Class
        </label>
        <select
          id={`${id}-level`}
          className="field__control"
          value={value.level ?? ""}
          onChange={(e) => onChange({ ...value, level: (e.target.value || null) as Level | null })}
        >
          <option value="">Not set</option>
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABELS[l]}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={`${id}-board`}>
          Board
        </label>
        <select
          id={`${id}-board`}
          className="field__control"
          value={value.board ?? ""}
          onChange={(e) => onChange({ ...value, board: (e.target.value || null) as BoardId | null })}
        >
          <option value="">Not set</option>
          <optgroup label="National and international">
            {(Object.keys(NATIONAL_BOARDS) as BoardId[]).map((b) => (
              <option key={b} value={b}>
                {BOARD_LABELS[b]}
              </option>
            ))}
          </optgroup>
          <optgroup label="State boards">
            {(Object.keys(STATE_BOARDS) as BoardId[]).map((b) => (
              <option key={b} value={b}>
                {BOARD_LABELS[b]}
              </option>
            ))}
          </optgroup>
          <option value="other">{BOARD_LABELS.other}</option>
        </select>
      </div>

      {/* The full row: its first choice is a long name that would be cut off in half a row. */}
      <div className="field field--wide">
        <label className="field__label" htmlFor={`${id}-lang`}>
          Language you speak in sessions
        </label>
        <select
          id={`${id}-lang`}
          className="field__control"
          value={value.speakingLanguage ?? "hinglish"}
          onChange={(e) => onChange({ ...value, speakingLanguage: e.target.value as SpeakingLanguage })}
        >
          {(Object.keys(SPEAKING_LANGUAGES) as SpeakingLanguage[]).map((l) => (
            <option key={l} value={l}>
              {SPEAKING_LANGUAGES[l]}
            </option>
          ))}
        </select>
      </div>

      {withSchool && (
        <div className="field field--wide">
          <label className="field__label" htmlFor={`${id}-school`}>
            School <span className="field__optional">(optional)</span>
          </label>
          <input
            id={`${id}-school`}
            className="field__control"
            type="text"
            autoComplete="organization"
            maxLength={SCHOOL_MAX}
            value={value.school ?? ""}
            onChange={(e) => onChange({ ...value, school: e.target.value || null })}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Which official syllabus sessions use, read from the board for the saved board and class. Shown on the profile and
 * in settings; asking also warms the server's cache, so the first session after setting a board can use it.
 */
export function SyllabusStatus({ board, level }: { board: BoardId | null; level: Level | null }) {
  // The answer for one board and class; any other key reads as loading until its own answer lands.
  const [state, setState] = useState<{ key: string; result: SyllabusResponse | "offline" } | null>(null);
  const key = board && level ? `${board}:${level}` : null;

  useEffect(() => {
    if (!board || !level || !key) return;
    let live = true;
    accountApi.syllabus(board, level).then(
      (result) => live && setState({ key, result }),
      () => live && setState({ key, result: "offline" }),
    );
    return () => {
      live = false;
    };
  }, [board, level, key]);

  if (!key) {
    return <p className="syllabus-status muted small">Set your class and board to use your board's official syllabus.</p>;
  }
  const result = state?.key === key ? state.result : "loading";
  if (result === "loading") {
    return (
      <div className="syllabus-status">
        <p className="status-line" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          Reading the {BOARD_LABELS[board!]} syllabus for {LEVEL_LABELS[level!]}…
        </p>
        <p className="small muted">The first time, Rewise reads the board's documents, which can take up to a minute.</p>
      </div>
    );
  }
  if (result === "offline") {
    return <p className="syllabus-status small muted">Couldn't check the syllabus right now. Rewise will try again later.</p>;
  }
  if (result.status === "unsupported") {
    return (
      <p className="syllabus-status small muted">
        Rewise doesn't have an official syllabus for {BOARD_LABELS[board!]}, {LEVEL_LABELS[level!]} yet, so it uses its
        general guide for your class.
      </p>
    );
  }
  if (result.status === "unavailable") {
    return (
      <p className="syllabus-status small muted">
        The board's syllabus couldn't be read just now. Sessions use the general guide for your class until it can.
      </p>
    );
  }
  const s = result.syllabus;
  const source = s.subjects[0]?.source;
  return (
    <div className="syllabus-status syllabus-status--ready">
      <p className="small">
        <strong>Using the official syllabus:</strong> {s.subjects.map((x) => x.subject).join(", ")}
      </p>
      {source && (
        <p className="small muted">
          From {new URL(source.url).hostname}
          {source.year ? `, ${source.year}` : ""}
        </p>
      )}
    </div>
  );
}
