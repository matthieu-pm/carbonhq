import { LINKEDIN, REPO, X_PROFILE } from "@/lib/links";
import { FooterWordmark } from "./FooterWordmark";
import styles from "./marketing-footer.module.css";

const LINKS = [
  { label: "Docs", href: "/docs" },
  { label: "Changelog", href: "/changelog" },
  { label: "Roadmap", href: "/roadmap" },
  { label: "Font", href: "/font" },
  { label: "llms.txt", href: "/llms.txt" },
  { label: "GitHub", href: REPO },
];

export function MarketingFooter() {
  return (
    <footer id="footer" data-page-part="footer" className={styles.footer}>
      <div className={styles.top}>
        <div className={styles.social}>
          <h2>Keep up with Carbon</h2>
          <nav className={styles.pills} aria-label="Social links">
            <a href={LINKEDIN}>LinkedIn <span aria-hidden="true">↗</span></a>
            <a href={X_PROFILE}>X <span aria-hidden="true">↗</span></a>
          </nav>
        </div>
        <nav className={styles.links} aria-label="Footer">
          {LINKS.map(({ label, href }) => <a key={href} href={href}>{label}</a>)}
        </nav>
      </div>
      <div className={styles.mark}><FooterWordmark /></div>
      <div className={styles.bottom}>
        <span>©{new Date().getFullYear()} — Carbon</span>
        <span>build what&apos;s next</span>
        <span>Free and open source</span>
      </div>
    </footer>
  );
}
