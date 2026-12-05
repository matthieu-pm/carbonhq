"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import { AppleGlyph } from "@/components/AppleGlyph";
import { SiteLinks, type SitePage } from "./SiteLinks";
import styles from "./marketing-nav.module.css";

/// The site's top bar, transparent over the same progressive blur the homepage
/// draws under its nav, so every page's edge reads alike. Over the white footer
/// it takes the light look, as the homepage's nav does.
/// `tone="light"` is for a page that is light whatever the scheme and has no
/// footer to switch over.
export function MarketingNav({ currentPage, tone }: { currentPage?: SitePage; tone?: "light" }) {
  const header = useRef<HTMLElement>(null);

  useEffect(() => {
    const nav = header.current;
    const footer = document.getElementById("footer");
    if (!nav || !footer) return;
    const tone = () => {
      nav.dataset.tone = footer.getBoundingClientRect().top <= nav.offsetHeight ? "light" : "dark";
    };
    tone();
    addEventListener("scroll", tone, { passive: true });
    addEventListener("resize", tone);
    return () => {
      removeEventListener("scroll", tone);
      removeEventListener("resize", tone);
    };
  }, []);

  return (
    <header ref={header} data-tone={tone} className="group sticky top-0 z-50 grid h-[68px] grid-cols-[1fr_auto_1fr] items-center px-[clamp(20px,3vw,40px)] text-[#f2f2ef] max-[760px]:h-24 max-[760px]:grid-cols-[1fr_auto] max-[760px]:grid-rows-[52px_44px] light:text-[#0e0e0e] data-[tone=light]:text-[#0e0e0e]">
      <div aria-hidden="true" className={`${styles.edge} bg-linear-to-b from-black/55 to-black/0 light:from-white/55 light:to-white/0 group-data-[tone=light]:from-white/55 group-data-[tone=light]:to-white/0`}>
        <i /><i /><i />
      </div>
      <a href="/" aria-label="Carbon home" className="flex min-h-11 items-center justify-self-start">
        <Image
          src="/design-proposals/carbon-for-designers/wordmark.svg"
          width={1320}
          height={240}
          alt=""
          className="h-[22px] w-auto invert light:invert-0 group-data-[tone=light]:invert-0"
        />
      </a>
      <nav aria-label="Main" className="flex gap-7 text-[15px] max-[760px]:col-span-2 max-[760px]:justify-center max-[760px]:gap-[clamp(14px,6vw,28px)] [&>a]:flex [&>a]:min-h-11 [&>a]:items-center [&>a]:opacity-70 [&>a]:transition-opacity [&>a:hover]:opacity-100 [&>a[aria-current=page]]:opacity-100">
        <SiteLinks currentPage={currentPage} />
      </nav>
      <a href="/download" className="inline-flex h-10 items-center justify-self-end gap-2 rounded-full bg-[#f2f2ef] px-[18px] text-[15px] leading-none font-medium text-[#0e0e0e] max-[760px]:col-start-2 max-[760px]:row-start-1 max-[760px]:h-11 light:bg-[#0e0e0e] light:text-white group-data-[tone=light]:bg-[#0e0e0e] group-data-[tone=light]:text-white">
        <AppleGlyph className="size-4 shrink-0" />
        Download
      </a>
    </header>
  );
}
