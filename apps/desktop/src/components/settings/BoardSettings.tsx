import { useCallback, useEffect, useId, useState } from "react";
import SecretRequests from "@/components/chat/SecretRequests";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import SettingRow from "@/components/settings/SettingRow";
import { Button } from "@/components/ui/button";
import { Input, inputClassName } from "@/components/ui/input";
import Spinner from "@/components/ui/spinner";
import { BOARD_SETTINGS_SESSION as SETTINGS_SESSION } from "@/lib/secrets";
import { serverName, useServers } from "@/lib/servers";
import { forgetSessionServer, invoke, listen, LOCAL, noteSession } from "@/lib/transport";


type Target = { kind: "team"; team: string; board: string | null } | { kind: "url"; url: string };
type Status = {
  signedIn: boolean;
  connection: { target: Target; teamName: string | null; boardName: string | null; handle: string | null } | null;
  healthy: boolean | null;
  error: string | null;
  following: number;
  working: number;
};
type Team = { id: string; slug: string; name: string };
type Listed = { boards: { id: string; name: string; visibility?: string }[]; defaultBoardId: string | null };

function describe(status: Status) {
  const c = status.connection!;
  const where = c.target.kind === "url" ? c.target.url : `${c.teamName ?? c.target.team} / ${c.boardName ?? c.target.board ?? "default board"}`;
  const who = c.handle ? `, as @${c.handle}` : "";
  const health = status.healthy === false ? ` · Not answering: ${status.error}` : status.healthy ? " · Answering" : "";
  const running = status.following + status.working;
  const load = running ? ` · ${status.following} listening, ${status.working} working` : "";
  return where + who + health + load;
}

/// Vercel Board, connected per Carbon server: sign in through the secret card,
/// pick a team and board (or a local board's URL), and disconnect.
export default function BoardRow() {
  const id = useId();
  const remotes = useServers();
  const [server, setServer] = useState(LOCAL);
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [local, setLocal] = useState(false);

  const refresh = useCallback(
    async (check: boolean) => {
      try {
        setStatus(await invoke<Status>("board_status", { check }, server));
      } catch (e) {
        setError(String(e));
      }
    },
    [server],
  );
  useEffect(() => {
    setStatus(undefined);
    setError("");
    // The card answers on the server it came from; a stale remote route would send it elsewhere.
    if (server === LOCAL) forgetSessionServer(SETTINGS_SESSION);
    else noteSession(SETTINGS_SESSION, server);
    void refresh(true);
    const off = listen("board_changed", ({ server: from }) => {
      if (from === server) void refresh(false);
    });
    return () => void off.then((f) => f());
  }, [server, refresh]);

  const run = async (command: string, args: Record<string, unknown> = {}) => {
    setBusy(true);
    setError("");
    try {
      await invoke(command, args, server);
      await refresh(true);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const machine = remotes.length > 0 && (
    <select aria-label="Machine" className={inputClassName} value={server} onChange={(e) => setServer(e.target.value)}>
      <option value={LOCAL}>{serverName(LOCAL)}</option>
      {remotes.map((s) => (
        <option key={s.id} value={s.id} disabled={s.status !== "connected"}>
          {s.name}
        </option>
      ))}
    </select>
  );

  const description = !status
    ? "Checking…"
    : status.connection
      ? confirming
        ? "Carbon stops listening, gives back the tasks it holds and forgets the token. Board automations wait until you connect again."
        : describe(status)
      : status.signedIn
        ? "Signed in to Vercel. Pick the board to connect."
        : "Start automations from Board messages and work its tasks. Board is experimental.";

  return (
    <div className="flex flex-col gap-3">
      <SettingRow id={id} label="Vercel Board" description={description} trailing={machine}>
        {!status ? (
          <Spinner className="size-4 text-muted-foreground" />
        ) : status.connection ? (
          confirming ? (
            <CancelOrConfirm
              verb="Disconnect"
              busy={busy}
              onCancel={() => setConfirming(false)}
              onConfirm={async () => {
                if (await run("board_disconnect")) setConfirming(false);
              }}
            />
          ) : (
            <Button id={id} variant="outline" size="sm" onClick={() => setConfirming(true)}>
              Disconnect
            </Button>
          )
        ) : (
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => setLocal((v) => !v)}>
              {local ? "Use Vercel" : "Local board"}
            </Button>
            {!status.signedIn && !local && (
              <Button id={id} variant="outline" size="sm" disabled={busy} onClick={() => void run("board_sign_in")}>
                Sign in
              </Button>
            )}
          </div>
        )}
      </SettingRow>
      {status && !status.connection && !status.signedIn && !local && (
        <SecretRequests sessionId={SETTINGS_SESSION} active />
      )}
      {status && !status.connection && local && <LocalForm busy={busy} onConnect={(url) => run("board_connect", { target: { kind: "url", url } })} />}
      {status && !status.connection && status.signedIn && !local && (
        <TeamForm server={server} busy={busy} onConnect={(args) => run("board_connect", args)} />
      )}
      {error && <p className="text-ui text-destructive">{error}</p>}
    </div>
  );
}

function LocalForm({ busy, onConnect }: { busy: boolean; onConnect: (url: string) => void }) {
  const [url, setUrl] = useState("http://127.0.0.1:4100/api/board");
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onConnect(url.trim());
      }}
    >
      <Input aria-label="Board URL" value={url} onChange={(e) => setUrl(e.target.value)} />
      <Button size="sm" disabled={busy || !url.trim()}>
        Connect
      </Button>
    </form>
  );
}

function TeamForm({
  server,
  busy,
  onConnect,
}: {
  server: string;
  busy: boolean;
  onConnect: (args: { target: Target; teamName: string; boardName: string | null }) => void;
}) {
  const [teams, setTeams] = useState<Team[]>();
  const [team, setTeam] = useState("");
  const [listed, setListed] = useState<Listed>();
  const [board, setBoard] = useState<string>("");
  const [error, setError] = useState("");
  useEffect(() => {
    void invoke<Team[]>("board_teams", {}, server).then(
      (rows) => {
        setTeams(rows);
        setTeam((t) => t || rows[0]?.id || "");
      },
      (e) => setError(String(e)),
    );
  }, [server]);
  useEffect(() => {
    if (!team) return;
    setListed(undefined);
    setError("");
    void invoke<Listed>("board_boards", { team }, server).then(
      (l) => {
        setListed(l);
        setBoard(l.boards.find((b) => b.id === l.defaultBoardId)?.name ?? l.boards[0]?.name ?? "");
      },
      (e) => setError(String(e)),
    );
  }, [team, server]);
  const teamName = teams?.find((t) => t.id === team)?.name ?? team;
  return (
    <form
      className="grid grid-cols-[1fr_1fr_auto] items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onConnect({ target: { kind: "team", team, board: board || null }, teamName, boardName: board || null });
      }}
    >
      <select aria-label="Team" className={inputClassName} value={team} onChange={(e) => setTeam(e.target.value)}>
        {!teams && <option value="">Loading teams…</option>}
        {teams?.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      <select aria-label="Board" className={inputClassName} value={board} onChange={(e) => setBoard(e.target.value)}>
        {!listed && <option value="">Loading boards…</option>}
        {listed?.boards.length === 0 && <option value="">The team's default board</option>}
        {listed?.boards.map((b) => (
          <option key={b.id} value={b.name}>
            {b.name}
            {b.visibility === "private" ? " (private)" : ""}
          </option>
        ))}
      </select>
      <Button size="sm" disabled={busy || !team}>
        Connect
      </Button>
      {error && <p className="col-span-3 text-ui text-destructive">{error}</p>}
    </form>
  );
}
