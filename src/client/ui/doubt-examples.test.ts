import { describe, expect, it } from "vitest";
import { detectParkedDoubts } from "../../core/doubt";
import { DOUBT_EXAMPLES } from "./doubt-examples";

const say = (text: string) => [{ id: "s1", seq: 0, text, startMs: 0, endMs: 4000 }];

describe("the doubt examples shown to students", () => {
  it.each(DOUBT_EXAMPLES)("%s is parked by the live detector", (example) => {
    expect(detectParkedDoubts(say(example))).toHaveLength(1);
  });

  it("the plain word still parks a question", () => {
    expect(detectParkedDoubts(say("Doubt: why do leaves look green?"))).toHaveLength(1);
  });
});
