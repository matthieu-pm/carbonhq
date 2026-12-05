export type SitePage = "changelog" | "roadmap" | "showcase";

export function SiteLinks({ currentPage }: { currentPage?: SitePage } = {}) {
  return (
    <>
      <a href="/docs">Docs</a>
      <a href="/changelog" aria-current={currentPage === "changelog" ? "page" : undefined}>Changelog</a>
      <a href="/roadmap" aria-current={currentPage === "roadmap" ? "page" : undefined}>Roadmap</a>
      <a href="/showcase" aria-current={currentPage === "showcase" ? "page" : undefined}>Showcase</a>
    </>
  );
}
