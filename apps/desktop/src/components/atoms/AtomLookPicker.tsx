import { useState } from "react";
import { Check } from "lucide-react";

import previews from "@/assets/atom-look-previews.webp";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { ATOM_LOOKS, atomLook, type AtomLook } from "./looks";

export default function AtomLookPicker({ look, onPick, onClose }: {
  look: string;
  onPick: (model: AtomLook) => Promise<void>;
  onClose: () => void;
}) {
  const current = atomLook(look);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function pick(model: AtomLook) {
    if (model === current) return onClose();
    setSaving(true);
    setError("");
    try {
      await onPick(model);
      onClose();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-w-md" aria-describedby={undefined} dismissible={!saving} showClose={!saving}>
        <DialogTitle>Choose look</DialogTitle>
        <div className="grid grid-cols-4 gap-1">
          {ATOM_LOOKS.map((model, index) => (
            <button type="button" key={model} aria-pressed={model === current} disabled={saving}
              onClick={() => void pick(model)} className={cn(
                "relative flex flex-col items-center rounded-lg border border-transparent py-2 text-xs capitalize hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                model === current && "border-border bg-muted",
              )}>
              <span aria-hidden className="atom-avatar block size-14" style={{
                backgroundImage: `url(${previews})`, backgroundSize: "400% 300%",
                backgroundPosition: `${index % 4 * 100 / 3}% ${Math.floor(index / 4) * 50}%`,
              }} />
              {model}
              {model === current && <Check aria-hidden className="absolute right-1.5 top-1.5 size-3" />}
            </button>
          ))}
        </div>
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
