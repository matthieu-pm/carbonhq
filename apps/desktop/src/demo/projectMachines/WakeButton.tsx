import { Button } from "@/components/ui/button";

export type StudioControls = {
  studio: "asleep" | "waking" | "online";
  wake: () => void;
};

export default function WakeButton({ studio, wake }: StudioControls) {
  return (
    <Button type="button" variant="outline" size="xs" disabled={studio === "waking"} onClick={wake}
      className="h-[26px] min-w-14 rounded-full bg-card shadow-xs transition-[background-color,scale] duration-150 ease-out active:not-aria-[haspopup]:translate-y-0 motion-safe:active:scale-[0.96]">
      {studio === "waking" ? "Waking…" : "Wake"}
    </Button>
  );
}
