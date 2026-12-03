import Link from "next/link";

import { PlayWhenVisible } from "@/components/home/PlayWhenVisible";
import { LINKEDIN, REPO, X_PROFILE } from "@/lib/links";
import styles from "./footer-walkers.module.css";

const LABEL = "font-mono text-[11px] leading-[14px] tracking-[0.06em] text-white/70 uppercase";

const LINKS = [
  { label: "Docs", href: "/docs" },
  { label: "Changelog", href: "/changelog" },
  { label: "Roadmap", href: "/roadmap" },
  { label: "Font", href: "/font" },
  { label: "llms.txt", href: "/llms.txt" },
  { label: "GitHub", href: REPO, out: true },
  { label: "X", href: X_PROFILE, out: true },
  { label: "LinkedIn", href: LINKEDIN, out: true },
];

export function SiteFooter({ className = "" }: { className?: string }) {
  return (
    <footer data-page-part="footer" id="footer" className={`relative px-5 sm:px-8 ${className}`}>
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-4 pb-[220px] sm:flex-row sm:items-center sm:justify-between lg:pb-[276px]">
        <p className={LABEL}>© {new Date().getFullYear()} Carbon</p>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
          {LINKS.map((link) => (
            <a
              key={link.label}
              href={link.href}
              {...(link.out ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              className={`${LABEL} transition-colors hover:text-white`}
            >
              {link.label}
            </a>
          ))}
        </nav>
        <p className={LABEL}>Free and open source</p>
      </div>
      <PlayWhenVisible className={styles.runway}>
        <Link href="/game" prefetch={false} aria-label="Play Tower Shift" className={`${styles.walker} ${styles.operator}`} />
        <Link href="/game" prefetch={false} aria-label="Play Tower Shift" className={`${styles.walker} ${styles.pi}`} />
      </PlayWhenVisible>
    </footer>
  );
}
