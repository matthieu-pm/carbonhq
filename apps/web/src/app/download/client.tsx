"use client";

import { useEffect, useState } from "react";
import type { LinuxDownloads } from "@/lib/linux-download";

/// Leave the architecture choice explicit: browser user agents often hide ARM hardware.
export function PlatformDownloads({ macos, linux }: { macos: string; linux: LinuxDownloads }) {
  const [platform, setPlatform] = useState("macos");
  useEffect(() => {
    if (/Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent)) setPlatform("linux");
  }, []);
  const link = "text-white underline decoration-white/30 underline-offset-4 light:text-[#0A0A0A] light:decoration-black/30";
  return (
    <div className="mt-6 space-y-5 text-[16px]">
      <label className="flex items-center gap-3">
        Platform
        <select value={platform} onChange={event => setPlatform(event.target.value)} className="rounded border border-current bg-black px-3 py-2 text-white light:bg-white light:text-black">
          <option value="macos">macOS</option>
          <option value="linux">Linux</option>
        </select>
      </label>
      {platform === "macos" ? (
        <p><a className={link} href={macos}>Download for macOS</a> · Apple silicon and Intel</p>
      ) : (
        <div className="space-y-3">
          <p>Linux desktop</p>
          {([['x86_64', 'Intel / AMD (x86_64)'], ['aarch64', 'ARM64 (aarch64)']] as const).map(([arch, label]) => (
            <div key={arch} className="space-y-2">
              <p>{label}</p>
              {([['appimage', 'AppImage'], ['deb', 'Debian / Ubuntu (.deb)'], ['rpm', 'Fedora / RPM (.rpm)']] as const).map(([format, title]) => (
                <p key={format}>{linux[arch]?.[format] ? <a className={link} href={`/download/linux/${arch}?format=${format}`}>Download {title}</a> : <span>{title}: no signed release available.</span>}</p>
              ))}
            </div>
          ))}
          <p>Only published packages with a matching release signature appear here.</p>
        </div>
      )}
      <p><a className={link} href="/docs/get-started/install">Installation instructions</a></p>
    </div>
  );
}
