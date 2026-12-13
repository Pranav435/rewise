import { useId, useState } from "react";
import { isPlausibleLink } from "../api";
import { useSessionController } from "../session/context";

/**
 * `retry` (after a failed link) relabels the button "Try another link". "Or paste a link to a web page": a labelled URL
 * field plus an Add link button. YouTube is not offered: its captions could not be read (2026-12-13, not from this Mac
 * nor from the Worker), so the screen does not promise it.
 */
export function LinkField({ disabled = false, retry = false }: { disabled?: boolean; retry?: boolean }) {
  const controller = useSessionController();
  const id = useId();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (disabled) return;
    if (!isPlausibleLink(value)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void controller.attachLink(value.trim());
    setValue("");
  }

  return (
    <form className="link-field" onSubmit={submit} noValidate>
      <label htmlFor={`${id}-url`} className="link-field__label">
        or paste a link to a web page
      </label>
      <div className="link-field__row">
        <input
          id={`${id}-url`}
          className="link-field__input"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="https://"
          value={value}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-err` : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            if (invalid) setInvalid(false);
          }}
        />
        <button type="submit" className="btn btn--outline" aria-disabled={disabled || undefined}>
          {retry ? "Try another link" : "Add link"}
        </button>
      </div>
      {invalid && (
        <p id={`${id}-err`} className="link-field__error" role="alert">
          That doesn't look like a web link. Paste an address like https://example.com/notes.
        </p>
      )}
    </form>
  );
}
