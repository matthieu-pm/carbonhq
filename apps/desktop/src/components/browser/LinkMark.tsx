import { Link2 } from "lucide-react";
import type { SimpleIcon } from "simple-icons";

import Favicon from "@/components/browser/Favicon";
import { linkMark } from "@/lib/linkMark";

/// A service's mark, drawn in the text's colour unless `fill` says otherwise.
export function BrandMark({ icon, className, fill = "currentColor" }: { icon: SimpleIcon; className?: string; fill?: string }) {
  return <svg aria-hidden className={className} viewBox="0 0 24 24" fill={fill}><path d={icon.path} /></svg>;
}

/// The icon before a link: its service's mark, the site's favicon, or a link
/// glyph where the site has none ([linkMark]).
///
/// [linkMark]: ../../lib/linkMark.ts
export default function LinkMark({ href, className }: { href: string; className?: string }) {
  const mark = linkMark(href);
  const generic = <Link2 aria-hidden data-mark="generic" className={className} />;
  if (mark.kind === "brand") return <BrandMark icon={mark.icon} className={className} />;
  if (mark.kind === "favicon") return <Favicon tab={{ favicon: mark.src }} fallback={generic} className={className} />;
  return generic;
}
