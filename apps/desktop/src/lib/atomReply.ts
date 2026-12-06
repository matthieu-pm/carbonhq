const heading = "Replying to:\n";

export function formatAtomReply(quote: string, message: string) {
  return heading + quote.split("\n").map(line => "> " + line).join("\n") + "\n\n" + message;
}

export function parseAtomReply(text: string) {
  if (!text.startsWith(heading)) return null;
  const end = text.indexOf("\n\n", heading.length);
  if (end === -1) return null;
  const lines = text.slice(heading.length, end).split("\n");
  if (!lines.every(line => line.startsWith("> "))) return null;
  return { quote: lines.map(line => line.slice(2)).join("\n"), message: text.slice(end + 2) };
}
