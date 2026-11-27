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

test("Escape closes only the top-most sheet and focus returns to its trigger", async () => {
  const user = userEvent.setup();
  function Stack() {
    const [a, setA] = useState(false);
    const [b, setB] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setA(true)}>
          Open A
        </button>
        {a && (
          <Sheet title="Sheet A" onClose={() => setA(false)}>
            <button type="button" onClick={() => setB(true)}>
              Open B
            </button>
          </Sheet>
        )}
        {b && (
          <Sheet title="Sheet B" onClose={() => setB(false)}>
            <p>B body</p>
          </Sheet>
        )}
      </>
    );
  }
  render(<Stack />);
  await user.click(screen.getByRole("button", { name: "Open A" }));
  const openB = screen.getByRole("button", { name: "Open B" });
  await user.click(openB);
  expect(screen.getByRole("dialog", { name: "Sheet B" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Sheet B" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Sheet A" })).toBeInTheDocument();
  expect(openB).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Open A" })).toHaveFocus();
});

test("background stays inert until the whole sheet stack is closed", async () => {
  const user = userEvent.setup();
  function Stack() {
    const [a, setA] = useState(false);
    const [b, setB] = useState(false);
    return (
      <>
        <main id="bg">
          <button type="button" onClick={() => setA(true)}>
            Open A
          </button>
          <button type="button" onClick={() => setB(true)}>
            Open B
          </button>
        </main>
        {a && (
          <Sheet title="A" onClose={() => setA(false)}>
            <p>a</p>
          </Sheet>
        )}
        {b && (
          <Sheet title="B" onClose={() => setB(false)}>
            <p>b</p>
          </Sheet>
        )}
      </>
    );
  }
  const { container } = render(<Stack />);
  const bg = container;
  const openA = screen.getByRole("button", { name: "Open A", hidden: true });
  await user.click(openA);
  expect(bg.hasAttribute("inert")).toBe(true);
  // open B programmatically (A's sheet is on top of the page, so the trigger is inert for the user)
  (screen.getByRole("button", { name: "Open B", hidden: true }) as HTMLButtonElement).click();
  await screen.findByRole("dialog", { name: "B" });
  // close A first (out of order): B still needs the background inert
  await user.click(screen.getAllByRole("button", { name: "Close" })[0]!);
  await screen.findByRole("dialog", { name: "B" });
  expect(screen.queryByRole("dialog", { name: "A" })).toBeNull();
  expect(bg.hasAttribute("inert")).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bg.hasAttribute("inert")).toBe(false);
});
