use super::{mapper::Mapper, rpc::RequestId, ReaderHandles};
use crate::events::{AgentEventPayload, PermissionBehavior, Question, QuestionOption};
use crate::harness::claude_code::permissions::{rpc_request_id, PendingRequest, Reply};
use anyhow::{ensure, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    turn_id: String,
    item_id: String,
    questions: Vec<InputQuestion>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputQuestion {
    id: String,
    header: String,
    question: String,
    options: Option<Vec<QuestionOption>>,
    #[serde(default)]
    is_other: bool,
    #[serde(default)]
    is_secret: bool,
}

/// Keeps Codex's question ids with the held request until the card is answered.
fn card(
    params: Value,
    rpc_id: RequestId,
    request_id: &str,
) -> Result<(PendingRequest, AgentEventPayload)> {
    let request: Request = serde_json::from_value(params)?;
    ensure!(
        !request.questions.is_empty(),
        "expected at least one question"
    );
    let mut questions = Vec::new();
    let mut question_ids = HashMap::new();
    let mut seen_ids = HashSet::new();
    for q in request.questions {
        ensure!(!q.is_secret, "the question card cannot collect a secret");
        ensure!(seen_ids.insert(q.id.clone()), "duplicate Codex question id");
        // The shared form keys by visible text, even when Codex repeats a prompt.
        let mut text = q.question.clone();
        let mut occurrence = 1;
        while question_ids.contains_key(&text) {
            occurrence += 1;
            text = format!("{} ({occurrence})", q.question);
        }
        question_ids.insert(text.clone(), q.id);
        let options = q.options.unwrap_or_default();
        questions.push(Question {
            header: Some(q.header),
            question: text,
            free_text: options.is_empty() || q.is_other,
            multi_select: false,
            options,
        });
    }
    Ok((
        PendingRequest {
            tool_use_id: request.item_id.clone(),
            tool_name: "request_user_input".into(),
            input: Value::Null,
            options: HashMap::new(),
            reply: Reply::CodexQuestions {
                turn_id: request.turn_id,
                rpc_id,
                question_ids,
            },
        },
        AgentEventPayload::QuestionsAsked {
            request_id: request_id.into(),
            tool_use_id: request.item_id,
            questions,
        },
    ))
}

/// Skipped questions stay absent, and even an answer containing a comma is one choice.
pub(crate) fn answer(
    question_ids: &HashMap<String, String>,
    answers: &HashMap<String, String>,
) -> Value {
    let by_id: HashMap<_, _> = answers
        .iter()
        .filter_map(|(question, value)| {
            Some((question_ids.get(question)?, json!({ "answers": [value] })))
        })
        .collect();
    json!({ "answers": by_id })
}

/// Register before emitting so an immediate answer can find the pending RPC.
pub(super) fn raise(
    handles: &ReaderHandles,
    mapper: &Mapper,
    id: RequestId,
    params: Value,
) -> Result<()> {
    let request_id = rpc_request_id();
    match card(params, id.clone(), &request_id) {
        Ok((pending, payload)) => {
            handles
                .pending
                .lock()
                .expect("pending permissions mutex poisoned")
                .insert(request_id, pending);
            handles.app.emit("agent_event", mapper.synthesize(payload))
        }
        Err(err) => handles.client.respond_err(id, -32602, &err.to_string()),
    }
}

/// Codex can withdraw a pending question before the reader submits the card.
pub(super) fn retire(
    handles: &ReaderHandles,
    mapper: &Mapper,
    matches_request: impl Fn(&RequestId, &str) -> bool,
) {
    let retired: Vec<_> = handles
        .pending
        .lock()
        .expect("pending permissions mutex poisoned")
        .extract_if(|_, pending| {
            matches!(&pending.reply,
            Reply::CodexQuestions { rpc_id, turn_id, .. } if matches_request(rpc_id, turn_id))
        })
        .collect();
    for (request_id, pending) in retired {
        let payload = AgentEventPayload::PermissionDecided {
            request_id,
            tool_use_id: pending.tool_use_id,
            behavior: PermissionBehavior::Deny,
            label: "Dismissed".into(),
            automatic: true,
        };
        let _ = handles.app.emit("agent_event", mapper.synthesize(payload));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choices_custom_answers_and_skips_use_codex_ids() {
        let params = json!({"turnId":"turn-1","itemId":"call-1","questions":[
            {"id":"indent","header":"Indentation","question":"Which style?","isOther":true,
             "options":[{"label":"Tabs","description":"Use tabs"}]},
            {"id":"layout","header":"Layout","question":"Which style?","options":null},
            {"id":"color","header":"Palette","question":"Which color?",
             "options":[{"label":"Blue","description":"Cool"}]}
        ]});
        let (pending, event) = card(params, 0.into(), "card-1").unwrap();
        let AgentEventPayload::QuestionsAsked { questions, .. } = event else {
            panic!()
        };
        assert_eq!(questions[0].options[0].label, "Tabs");
        assert!(questions[0].free_text && questions[1].free_text);
        assert!(!questions[2].free_text);
        let Reply::CodexQuestions { question_ids, .. } = pending.reply else {
            panic!()
        };
        let answers = HashMap::from([
            (questions[0].question.clone(), "Tabs".into()),
            (questions[1].question.clone(), "Wide, then narrow".into()),
        ]);
        assert_eq!(
            answer(&question_ids, &answers),
            json!({"answers":{
                "indent":{"answers":["Tabs"]}, "layout":{"answers":["Wide, then narrow"]}
            }})
        );
        assert_eq!(
            answer(&question_ids, &HashMap::new()),
            json!({"answers":{}})
        );
    }

    #[test]
    fn an_interrupted_turn_retires_only_its_unanswered_questions() {
        let (outbound, mut replies) = tokio::sync::mpsc::unbounded_channel();
        let (events_tx, mut events) = tokio::sync::mpsc::unbounded_channel();
        let handles = ReaderHandles {
            session_id: "session".into(),
            session_cwd: "/tmp".into(),
            client: super::super::rpc::RpcClient::over(outbound),
            pending: Default::default(),
            app: crate::sink::Sink::new(move |_, event| events_tx.send(event).unwrap()),
        };
        let mapper = Mapper::new(handles.session_id.clone(), Default::default());
        let mut cards = Vec::new();
        for (id, turn) in [(0, "first"), (1, "second")] {
            let params = json!({"turnId":turn, "itemId":turn, "questions":[
                {"id":"style","header":"Style","question":"Which style?"}
            ]});
            raise(&handles, &mapper, id.into(), params).unwrap();
            cards.push(events.try_recv().unwrap()["payload"]["requestId"].clone());
        }
        retire(&handles, &mapper, |_, turn| turn == "first");
        let decision = events.try_recv().unwrap();
        assert_eq!(decision["payload"]["requestId"], cards[0]);
        assert_eq!(decision["payload"]["automatic"], true);
        retire(&handles, &mapper, |id, _| *id == 0.into());
        assert!(events.try_recv().is_err());
        assert!(handles
            .pending
            .lock()
            .unwrap()
            .contains_key(cards[1].as_str().unwrap()));
        assert!(replies.try_recv().is_err());
    }

    #[test]
    fn secret_input_never_opens_a_plain_text_card() {
        let params = json!({"turnId":"turn-1","itemId":"call-1","questions":[
            {"id":"key","header":"Key","question":"Secret?","isSecret":true}
        ]});
        assert!(card(params, 0.into(), "card-1").is_err());
    }
}
