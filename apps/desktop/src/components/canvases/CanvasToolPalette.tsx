import { useCanvasWindowPart } from "@/lib/canvasWindow";
import { useRef, useState, type ReactNode } from "react";
import { GripVertical } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const origin = { x: 0.5, y: 0 };
const fraction = (offset: number, travel: number) => travel > 0 ? Math.max(0, Math.min(1, offset / travel)) : 0;

export function CanvasToolPalette({ children, hidden }: { children: ReactNode; hidden: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const grab = useRef<{ x: number; y: number } | null>(null);
  const [at, setAt] = useState(origin);

  useCanvasWindowPart("palette", ({ command }) => {
    if (command.group !== "view" || command.args.op !== "toolbar") throw Error("Choose a toolbar position.");
    const { x, y } = command.args;
    if (![x, y].every(v => v >= 0 && v <= 1)) throw Error("Use a position from 0 to 1.");
    setAt({ x, y });
  });

  function move(left: number, top: number) {
    const area = track.current!.getBoundingClientRect();
    const box = bar.current!.getBoundingClientRect();
    setAt({
      x: fraction(left - area.left, area.width - box.width),
      y: fraction(top - area.top, area.height - box.height),
    });
  }

  return (
    <div ref={track} className="ce-palette-track">
      <div ref={bar} className="ce-toolbar" role="toolbar" aria-label="Canvas tools"
        style={{ left: at.x * 100 + "%", top: at.y * 100 + "%", translate: `${-100 * at.x}% ${-100 * at.y}%`,
          visibility: hidden ? "hidden" : undefined }}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" className="ce-grip" aria-label="Move canvas tools"
              onPointerDown={e => {
                if (e.button !== 0 || !e.isPrimary) return;
                const box = bar.current!.getBoundingClientRect();
                grab.current = { x: e.clientX - box.left, y: e.clientY - box.top };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={e => {
                if (grab.current && e.currentTarget.hasPointerCapture(e.pointerId))
                  move(e.clientX - grab.current.x, e.clientY - grab.current.y);
              }}
              onLostPointerCapture={() => { grab.current = null; }}
              onDoubleClick={() => setAt(origin)}
              onKeyDown={e => {
                const step = 16;
                const box = bar.current!.getBoundingClientRect();
                switch (e.key) {
                  case "ArrowLeft": move(box.left - step, box.top); break;
                  case "ArrowRight": move(box.left + step, box.top); break;
                  case "ArrowUp": move(box.left, box.top - step); break;
                  case "ArrowDown": move(box.left, box.top + step); break;
                  case "Home": setAt(origin); break;
                  default: return;
                }
                e.preventDefault();
                e.stopPropagation();
              }}>
              <GripVertical size={16} />
            </button>
          </TooltipTrigger>
          <TooltipContent>Move tools · Arrow keys to move, Home to center</TooltipContent>
        </Tooltip>
        {children}
      </div>
    </div>
  );
}
