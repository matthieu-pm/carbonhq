import { GitPullRequest, Globe } from "lucide-react";
import { siGithub, siGitlab, siVercel } from "simple-icons";
import type { ComponentProps } from "react";

import { openLink } from "@/lib/openLink";
import { cn } from "@/lib/utils";

function SourceMark({ href }: { href: string }) {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  const host = url.hostname;
  if (host === "github.com" && /^\/[^/]+\/[^/]+\/pull\/\d+(?:\/|$)/.test(url.pathname)) {
    return <GitPullRequest aria-hidden className="atom-source-mark" />;
  }
  const brand = host === "github.com" ? siGithub : host === "gitlab.com" ? siGitlab
    : host === "vercel.com" || host.endsWith(".vercel.app") ? siVercel : null;
  if (!brand) return <Globe aria-hidden className="atom-source-mark" />;
  return <svg aria-hidden className="atom-source-mark" viewBox="0 0 24 24" fill={brand === siGitlab ? "#" + brand.hex : "currentColor"}><path d={brand.path} /></svg>;
}

export default function AtomLink({ href, children, className, ...props }: ComponentProps<"a">) {
  return (
    <a {...props} href={href} className={cn(className, "atom-link")} onClick={event => {
      if (!href) return;
      event.preventDefault();
      openLink(href, event);
    }}>
      {href && <SourceMark href={href} />}{children}
    </a>
  );
}
