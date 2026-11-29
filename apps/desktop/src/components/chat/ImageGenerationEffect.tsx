import { ImageGeneration, loadImage, type ImageGenerationHandle } from "img-fx";
import { useEffect, useRef, useState } from "react";

export default function ImageGenerationEffect({ src, onFinish }: {
  src?: string | null;
  onFinish: () => void;
}) {
  const effect = useRef<ImageGenerationHandle>(null);
  const [size, setSize] = useState({ width: 320, height: 320 });

  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    let frame = 0;
    // Offscreen canvases can stop ticking before the library reports 'visible'.
    const timeout = window.setTimeout(onFinish, 5000);
    loadImage(src).then((image) => {
      if (cancelled) return;
      const scale = Math.min(320 / image.naturalHeight, 1);
      setSize({ width: image.naturalWidth * scale, height: image.naturalHeight * scale });
      frame = requestAnimationFrame(() => effect.current?.triggerReveal({ hold: "manual" }));
    }).catch(() => { if (!cancelled) onFinish(); });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
    };
  }, [src, onFinish]);

  return (
    <ImageGeneration
      ref={effect}
      preset="pixels-organic"
      images={src || undefined}
      onCycle={({ phase }) => { if (phase === "visible") onFinish(); }}
      role="status"
      aria-label={src ? "Revealing generated image" : "Generating image"}
      className="max-w-full self-start"
      style={{ width: size.width, aspectRatio: size.width / size.height }}
    >
      <div className="rounded-md" />
    </ImageGeneration>
  );
}
