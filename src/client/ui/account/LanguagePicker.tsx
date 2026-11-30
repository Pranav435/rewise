import { useId, useRef } from "react";
import { SPEAKING_LANGUAGES, SPEAKING_LANGUAGE_IDS, cleanLanguages, type SpeakingLanguage } from "@shared/account";
import { announce } from "../announce";
import { MenuButton } from "../Menu";
import { IconClose, IconPlus } from "../icons";

/** "Tamil" from "Tamil (தமிழ்)": the English name, for spoken labels. */
const shortName = (lang: SpeakingLanguage): string => SPEAKING_LANGUAGES[lang].split(" (")[0]!;

/**
 * The languages a student speaks in sessions, as chips: each with its own remove button, and a plus at the end that
 * opens the list of the rest. Any number; none means Rewise listens for all of them.
 */
export function LanguagePicker({
  value,
  onChange,
}: {
  value: readonly SpeakingLanguage[];
  onChange: (next: SpeakingLanguage[]) => void;
}) {
  const id = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const chosen = cleanLanguages(value);
  const rest = SPEAKING_LANGUAGE_IDS.filter((l) => !chosen.includes(l));

  function remove(lang: SpeakingLanguage, index: number) {
    onChange(chosen.filter((l) => l !== lang));
    announce(`${shortName(lang)} removed.`);
    // Its button is gone: focus moves to the chip that took its place, else the one before, else the plus.
    window.setTimeout(() => {
      const box = boxRef.current;
      const buttons = Array.from(box?.querySelectorAll<HTMLElement>(".lang-chip__remove") ?? []);
      (buttons[index] ?? buttons[index - 1] ?? box?.querySelector<HTMLElement>(".lang-picker__add"))?.focus();
    }, 0);
  }

  function add(lang: SpeakingLanguage) {
    onChange(cleanLanguages([...chosen, lang]));
    announce(`${shortName(lang)} added.`);
    // The last one added: the plus is gone, so focus goes to the new chip's remove button.
    if (rest.length === 1)
      window.setTimeout(() => {
        const buttons = boxRef.current?.querySelectorAll<HTMLElement>(".lang-chip__remove");
        buttons?.[buttons.length - 1]?.focus();
      }, 0);
  }

  return (
    <div className="field field--wide">
      <span id={`${id}-label`} className="field__label">
        Languages you speak in sessions
      </span>
      <div ref={boxRef} className="lang-picker" role="group" aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`}>
        {chosen.map((lang, i) => (
          <span key={lang} className="lang-chip">
            <span className="lang-chip__name">{SPEAKING_LANGUAGES[lang]}</span>
            <button type="button" className="lang-chip__remove" aria-label={`Remove ${shortName(lang)}`} onClick={() => remove(lang, i)}>
              <IconClose />
            </button>
          </span>
        ))}
        {rest.length > 0 && (
          <MenuButton
            className="lang-picker__add"
            label={chosen.length ? "Add another language" : "Add a language"}
            items={rest.map((lang) => ({ label: SPEAKING_LANGUAGES[lang], onSelect: () => add(lang) }))}
          >
            <IconPlus />
          </MenuButton>
        )}
      </div>
      <p id={`${id}-hint`} className="field__hint">
        {chosen.length
          ? "Rewise listens for these, mixed however you talk."
          : "None chosen, so Rewise listens for all eight. Add the ones you speak to help it hear you."}
      </p>
    </div>
  );
}
