import { useMemo } from "react";
import type { Layer } from "./document";
import { compileReact } from "./reactCompile";
import { describeCompileError } from "./ReactFrame";
import { useFrameStatus } from "./reactStatus";

/** Read-only: agents write a React layer's code through `carbon canvas layer code`. */
export function InspectorReact({ layer }: { layer: Layer }) {
  const compiled = useMemo(() => compileReact(layer.code ?? ""), [layer.code]);
  const status = useFrameStatus(layer.id);
  const error = compiled.ok ? (status?.state === "loading" ? undefined : status?.error) : describeCompileError(compiled.error);
  const state = !compiled.ok
    ? "Compile error"
    : !status
      ? "Off screen"
      : status.state === "loading"
        ? "Loading…"
        : status.state === "failed"
          ? "Crashed"
          : "Running";
  return (
    <section className="ce-section ce-react-section">
      <h3>Component</h3>
      <p className="ce-react-status" data-state={error ? "error" : "ok"}>{state}</p>
      {error && <pre className="ce-react-message" role="status">{error}</pre>}
      {compiled.ok && compiled.packages.length > 0 && (
        <p className="ce-react-note">From npm: {compiled.packages.join(", ")}</p>
      )}
      <p className="ce-react-note">Double-click the layer or press Enter to use it. Ask the agent to change its code.</p>
      <details>
        <summary>Source</summary>
        <pre className="ce-react-source">{layer.code}</pre>
        {layer.css && <pre className="ce-react-source">{layer.css}</pre>}
      </details>
    </section>
  );
}
