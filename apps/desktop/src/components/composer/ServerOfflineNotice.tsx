import { SignalSlashIcon } from "@heroicons/react/16/solid";

import Orb from "@/components/Orb";
import { Button } from "@/components/ui/button";
import { invoke, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { offlineNotice, useWakeFailures, wakeFailureOf } from "@/lib/wake";
import type { ServerInfo } from "@/types/events";

/// The open session's server is not connected. Rust reconnects on its own with
/// backoff, so this says that much and offers Try again, which skips the wait.
/// A machine being woken says so instead, since a send there waits rather than fails.
export default function ServerOfflineNotice({ server }: { server: ServerInfo }) {
  const { title, reason, busy } = offlineNotice(server, wakeFailureOf(server, useWakeFailures()));
  const waking = server.status === "waking";

  return (
    // Button height, so the row holds still as the two states trade places.
    <div className="mb-2 flex min-h-7 items-center gap-2 px-1">
      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
        {busy ? (
          <Orb state="searching" variant="lighthouse" speed={3} label={waking ? "Waking" : "Reconnecting"} />
        ) : (
          <SignalSlashIcon className="size-3.5" />
        )}
      </span>
      <p className="min-w-0 flex-1 truncate text-ui text-foreground">
        {title}
        {reason && <span className={cn("text-muted-foreground", waking && "font-mono text-code")}> · {reason}</span>}
      </p>
      {!busy && (
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          onClick={() => void invoke("set_server_on", { id: server.id, on: true }, LOCAL).catch(console.error)}
        >
          {server.on ? "Try again" : "Turn on"}
        </Button>
      )}
    </div>
  );
}
