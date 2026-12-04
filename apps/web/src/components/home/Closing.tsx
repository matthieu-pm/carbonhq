import type { ReactNode } from "react";
import { ClosingCards } from "@/components/home/ClosingCards";
import { Title } from "@/components/home/Section";
import { SiteFooter } from "@/components/home/SiteFooter";
import { Stripes } from "@/components/home/Stripes";

export function Closing({ footer }: { footer?: ReactNode } = {}) {
  return (
    <>
      <section data-scheme="dark" className={`relative flex flex-col overflow-clip bg-[#141414] px-5 pt-[120px] sm:px-8 ${footer ? "pb-[120px]" : "lg:min-h-[960px]"}`}>
        <Stripes />
        <div data-page-part="intro" className="relative mx-auto w-full max-w-[960px]">
          <Title lead="Your subscription, your favourite harness.">
            <span className="text-white sm:block">Mix and switch freely.</span>
          </Title>

          <div className="mt-10"><ClosingCards /></div>
        </div>

        {!footer && <SiteFooter className="-mx-5 mt-[120px] sm:-mx-8 lg:mt-auto" />}
      </section>
      {footer}
    </>
  );
}
