import PermissionRequest from "@/components/chat/PermissionRequest";
import QuestionRequest from "@/components/chat/QuestionRequest";
import SecretRequest from "@/components/chat/SecretRequest";
import { secretView } from "@/components/chat/SecretRequests";
import { deliverAnswer, useAskClaimed } from "@/lib/askClaims";
import type { BoardAsk } from "@/lib/board/types";
import { denySecret, submitSecret, useSecretRequests } from "@/lib/secrets";
import { toolArgument } from "@/lib/tools";
import { invoke, LOCAL } from "@/lib/transport";
import type { PermissionOption, Question } from "@/types/events";
import type { JsonValue } from "@/types/serde_json/JsonValue";

/// What `board_answer_ask` says became of an answer.
type Answered = { outcome: "sent" | "closed" } | { outcome: "already"; how: string };

/// Sends one answer to the card posted as `postId`. It goes through the same
/// claim the session's own cards take, so the task's copy and the Atom's copy
/// grey out at once; the server's own claim keeps a reply on Board from
/// answering twice.
async function answer(postId: string, ask: BoardAsk, body: Record<string, unknown>, onError: (error: unknown) => void) {
  return deliverAnswer(ask.sessionId, ask.requestId, () => invoke<Answered>("board_answer_ask", { id: postId, ...body }, LOCAL), onError);
}

/// An Atom's ask drawn in its Board channel, with the controls the session's
/// own card has (#367). Secrets use Carbon's secret card, so a value never
/// becomes a message.
export function BoardAskCard({ postId, ask, onOpenSession, onError }: {
  postId: string;
  ask: BoardAsk;
  onOpenSession?: (sessionId: string) => void;
  onError: (error: unknown) => void;
}) {
  const claimed = useAskClaimed(ask.sessionId, ask.requestId);
  const answered = claimed || ask.status.state === "answering";
  const from = ask.task
    ? <p className="text-ui text-muted-foreground">From{" "}
      {onOpenSession
        ? <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => onOpenSession(ask.sessionId)}>{ask.task}</button>
        : <span className="font-medium text-foreground">{ask.task}</span>}
    </p>
    : null;
  const body = ask.ask;
  if (ask.kind === "secret") return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">{from}<BoardSecret ask={ask} /></div>;
  if (ask.kind === "question") {
    return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">{from}<QuestionRequest
      requestId={`board-${postId}`}
      questions={(body.questions ?? []) as Question[]}
      autoFocus={false}
      answered={answered}
      onAnswer={(answers) => answer(postId, ask, { answers }, onError)}
    /></div>;
  }
  const plan = ask.kind === "plan" ? String((body.input as { plan?: unknown } | undefined)?.plan ?? "") : null;
  const description = plan ?? String(body.description ?? body.title ?? body.displayName ?? body.toolName ?? "A tool call");
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">{from}<PermissionRequest
    description={description}
    argument={plan === null ? toolArgument(body.input as JsonValue) : null}
    options={(body.options ?? []) as PermissionOption[]}
    onViewPlan={plan !== null ? () => onOpenSession?.(ask.sessionId) : undefined}
    answered={answered}
    onRespond={(optionId) => answer(postId, ask, { optionId }, onError)}
  /></div>;
}

/// The session's own secret card, read from Carbon's hand-off. The values go
/// to `answer_secret_request` as they do in the task, never to Board.
function BoardSecret({ ask }: { ask: BoardAsk }) {
  const requests = useSecretRequests(ask.sessionId);
  const request = requests.find((r) => r.id === ask.requestId);
  if (!request) return null;
  return <SecretRequest
    request={secretView(request)}
    autoFocus={false}
    onSubmit={(values, { keepFile }) => submitSecret(request, values, keepFile)}
    onDeny={() => { void denySecret(request); }}
  />;
}
