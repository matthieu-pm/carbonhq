import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { loadChangelog } from "@/lib/changelog";
import { Evolution, type ReleaseCard } from "./Evolution";

export const metadata: Metadata = {
  title: "Carbon since Friday the 13th",
  description: "Nineteen days of Carbon: the app, the website, the newsletter and the films.",
  robots: { index: false, follow: false },
};

const EMAILS = [
  { file: "carbon-welcome-approved.html", label: "Welcome" },
  { file: "carbon-newsletter-dark.html", label: "Newsletter · Dark" },
  { file: "carbon-newsletter-light.html", label: "Newsletter · Light" },
];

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
        .map((item) => item.title ?? item.body)
        .slice(0, 3),
    }));
  return <Evolution emails={emails} releases={releases} />;
}
