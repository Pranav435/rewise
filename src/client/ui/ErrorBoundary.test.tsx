// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

function Broken(): never {
  throw new Error("a screen that throws, or a chunk that failed to download");
}

test("a screen that throws shows a way back, not a blank page", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined); // React and the boundary both report it
  render(
    <ErrorBoundary>
      <Broken />
    </ErrorBoundary>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Rewise couldn't show this screen.");
  expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reload Rewise" })).toBeInTheDocument();
  vi.restoreAllMocks();
});
