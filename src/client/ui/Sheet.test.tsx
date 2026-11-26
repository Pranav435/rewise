// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { Sheet } from "./Sheet";

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open sheet
      </button>
      {open && (
        <Sheet title="Demo sheet" onClose={() => setOpen(false)}>
          <button type="button">First</button>
          <button type="button">Last</button>
        </Sheet>
      )}
    </>
  );
}

test("sheet traps focus, closes on Escape and returns focus to the trigger", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const trigger = screen.getByRole("button", { name: "Open sheet" });
  await user.click(trigger);

  const dialog = screen.getByRole("dialog", { name: "Demo sheet" });
  expect(dialog).toHaveFocus();

  // Close, First, Last: Tab past the end wraps to the start and never leaves the dialog.
  for (let i = 0; i < 7; i++) {
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
  }
  await user.tab({ shift: true });
  expect(dialog.contains(document.activeElement)).toBe(true);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
});
