export const GENERATION_DISCLOSURE = "This starts a normal task with the selected agent, using its usual tools and permissions in this project, just as if you started it yourself. The agent’s plan usage or connected provider charges apply.";

/** A successful preflight alone never counts as a submitted or saved image. */
export async function submitCanvasGeneration(
  sessionId: string,
  preflight: () => Promise<{ status: string; prompt: string }>,
  send: (text: string) => Promise<void>,
) {
  const ready = await preflight();
  if (ready.status !== "ready" || !ready.prompt?.trim())
    throw Error("The server did not prepare a generation task. Update Carbon before retrying.");
  await send(ready.prompt);
  return { status: "submitted", submitted: true, saved: false, sessionId };
}
