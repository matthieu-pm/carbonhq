import type { Metadata } from "next";

import { Closing } from "@/components/home/Closing";
import { MarketingFooter } from "@/components/home/MarketingFooter";
import { MarketingNav } from "@/components/home/MarketingNav";
import { macosDownload } from "@/lib/download";

import { PlatformDownloads } from "./client";
import { linuxDownloads } from "@/lib/linux-download";

export const metadata: Metadata = {
  title: "Download - Carbon",
  description: "Choose a Carbon desktop download for your platform.",
};

export default async function Download() {
  const [url, linux] = await Promise.all([macosDownload(), linuxDownloads()]);

  return (
    <div
      data-home
      className="min-h-screen overflow-x-clip bg-black font-sans text-white antialiased light:bg-[#F4F4F2] light:text-[#0A0A0A]"
    >
      <MarketingNav />
      <header className="px-5 pb-[120px] sm:px-8">
        <div className="mx-auto w-full max-w-[960px]">
          <div data-page-part="intro" className="lg:ml-[102px] lg:max-w-[756px]">
            <h1 className="pt-16 font-sans text-[28px] leading-[32px] font-normal tracking-[-0.03em] text-balance sm:pt-[101px] sm:text-[36px] sm:leading-[40px]">
              Download Carbon.
            </h1>
            <PlatformDownloads macos={url} linux={linux} />
          </div>
        </div>
      </header>
      <Closing />
      <MarketingFooter />
    </div>
  );
}
