import { useEffect, useMemo, useRef, useState } from "react";
import type { Layer } from "./document";
import { sizingOf } from "./layoutModel";
import { compileReact, type CompileError } from "./reactCompile";
import { frameDocument, isFrameMessage } from "./reactFrameDocument";
import { setFrameStatus } from "./reactStatus";

export function describeCompileError(error: CompileError) {
  return error.line ? `Line ${error.line}${error.column ? ":" + error.column : ""}: ${error.message}` : error.message;
}

/**
 * Runs a React layer in an opaque-origin frame, so code from a canvas file can
 * reach neither Carbon's IPC nor its storage. Input reaches it only while `live`.
 */
export function ReactFrame({ layer, live, exit }: { layer: Layer; live: boolean; exit: () => void }) {
  const hugWidth = sizingOf(layer, "width", undefined) === "hug";
  const hugHeight = sizingOf(layer, "height", undefined) === "hug";
  const compiled = useMemo(() => compileReact(layer.code ?? ""), [layer.code]);
  const srcdoc = useMemo(
    () => (compiled.ok ? frameDocument(compiled, layer.css ?? "", { width: hugWidth, height: hugHeight }) : null),
    [compiled, layer.css, hugWidth, hugHeight],
  );
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const exitRef = useRef(exit);
  exitRef.current = exit;

  useEffect(() => {
    const error = compiled.ok ? null : describeCompileError(compiled.error);
    setFailure(error);
    setFrameStatus(layer.id, error ? { state: "failed", error } : { state: "loading" });
  }, [layer.id, compiled, srcdoc]);
  useEffect(() => () => setFrameStatus(layer.id, null), [layer.id]);

  useEffect(() => {
    const receive = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow || !isFrameMessage(e.data)) return;
      const message = e.data;
      switch (message.type) {
        case "ready":
          setFrameStatus(layer.id, { state: "running" });
          break;
        case "size":
          if (Number.isFinite(message.width) && Number.isFinite(message.height))
            setSize((prev) =>
              prev?.width === message.width && prev.height === message.height
                ? prev
                : { width: message.width, height: message.height },
            );
          break;
        case "error": {
          const text = String(message.message).slice(0, 2000);
          if (message.fatal) setFailure(text);
          setFrameStatus(layer.id, message.fatal ? { state: "failed", error: text } : { state: "running", error: text });
          break;
        }
        case "escape":
          exitRef.current();
          break;
      }
    };
    addEventListener("message", receive);
    return () => removeEventListener("message", receive);
  }, [layer.id]);

  useEffect(() => {
    if (live) frame.current?.focus();
  }, [live]);

  const hugged = hugWidth || hugHeight;
  return (
    <>
      {srcdoc && (
        <iframe
          ref={frame}
          className="ce-react-frame"
          title={layer.name}
          srcDoc={srcdoc}
          // No allow-same-origin: the frame keeps an opaque origin whatever the layer's code does.
          // WKWebView still hands it webkit.messageHandlers.ipc; Tauri refuses those posts for want of
          // the invoke key, which lives in the parent's context the frame cannot read.
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          tabIndex={live ? 0 : -1}
          data-live={live}
          hidden={hugged && !!failure}
          style={{
            width: hugWidth ? (size?.width ?? 0) : "100%",
            height: hugHeight ? (size?.height ?? 0) : "100%",
          }}
        />
      )}
      {failure && (
        <div className="ce-react-error" data-hug={hugged} role="status">
          {failure}
        </div>
      )}
    </>
  );
}
