export function SiteLinks({ currentPage }: { currentPage?: "changelog" | "roadmap" } = {}) {
  return (
    <>
      <a href="/docs">Docs</a>
      <a href="/changelog" aria-current={currentPage === "changelog" ? "page" : undefined}>Changelog</a>
      <a href="/roadmap" aria-current={currentPage === "roadmap" ? "page" : undefined}>Roadmap</a>
    </>
  );
}
