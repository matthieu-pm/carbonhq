import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { loadChangelog } from "@/lib/changelog";
import { Evolution, type ReleaseCard } from "./Evolution";

export const metadata: Metadata = {
  title: "Carbon since Friday the 13th",
  description: "Three weeks of Carbon: the app, the website, the newsletter, the typeface, posters and films.",
  robots: { index: false, follow: false },
};

const EMAILS = [
  { file: "carbon-welcome-approved.html", label: "Welcome" },
  { file: "carbon-newsletter-dark.html", label: "Newsletter · Dark" },
  { file: "carbon-newsletter-light.html", label: "Newsletter · Light" },
];

/// A one-liner's bold run (`**Projects fold** when…`) names it; otherwise the
/// whole line stands, without its Markdown marks.
function lead(body: string) {
  return body.match(/^\*\*(.+?)\*\*/)?.[1] ?? body.replace(/\*\*|`/g, "");
}

/// The emails and releases are read at build time from the files that produce
/// them, so the deck can't drift from what was sent or shipped.
export default function EvolutionPage() {
  const emails = EMAILS.map(({ file, label }) => ({
    label,
    html: readFileSync(path.join(process.cwd(), "emails/generated", file), "utf8"),
  }));
  const releases: ReleaseCard[] = loadChangelog()
    .filter((release) => release.date && release.date >= "2026-11-13")
    .reverse()
    .map(({ version, date, sections }) => ({
      version,
      date: date!,
      highlights: sections.flatMap((section) => section.items)
        .map((item) => item.title ?? lead(item.body))
        .slice(0, 3),
    }));
  return <Evolution emails={emails} releases={releases} />;
}
