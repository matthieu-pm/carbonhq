import { describe, expect, it } from "vitest";
import { formatAtomReply, parseAtomReply } from "./atomReply";

describe("Atom replies", () => {
  it.each(["Can you expand on that?", "", "First line\n\n> my own quote"])("keeps a multiline quote separate from the reply %j", message => {
    const quote = "First paragraph\n\n> nested Markdown\n\nLast paragraph";
    expect(parseAtomReply(formatAtomReply(quote, message))).toEqual({ quote, message });
  });

  it.each(["Ordinary prompt", "> An ordinary blockquote\n\nContinue", "Replying to:\nplain text\n\nContinue"])("preserves ordinary prompt text %j", text => {
    expect(parseAtomReply(text)).toBeNull();
  });
});
