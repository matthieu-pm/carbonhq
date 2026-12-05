import { useLayoutEffect } from "react";

import { setBrowserCut } from "@/lib/browser";

/// Keeps a popover that may land on the browser page cut out of it while
/// `open`, so it draws whole and the page stays live. Takes the element, not
/// a ref: a Radix portal mounts a render after `open` flips, so a ref read in
/// that commit is still empty. The popper is placed a moment after mount and
/// moves by restyling its wrapper, so that is watched as well as its size.
export function useBrowserCut(el: HTMLElement | null, open: boolean) {
  useLayoutEffect(() => {
    if (!el || !open) return;
    // Read at once rather than on a frame: the observers already run before
    // paint, and a frame never comes while the window is in the background.
    const report = () => {
      const r = el.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      setBrowserCut({ x: r.left, y: r.top, width: r.width, height: r.height, radius });
    };
    report();
    const resize = new ResizeObserver(report);
    resize.observe(el);
    const moved = new MutationObserver(report);
    if (el.parentElement) moved.observe(el.parentElement, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", report);
    return () => {
      resize.disconnect();
      moved.disconnect();
      window.removeEventListener("resize", report);
      setBrowserCut(null);
    };
  }, [el, open]);
}
