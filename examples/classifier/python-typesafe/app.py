import instrument  # noqa: F401  (first, so Sentry is set up before the agents are built)

import sentry_sdk  # sentry-manual: conversation-id
from fastapi import FastAPI
from pydantic import BaseModel

from team import agents
from triage import choose_department, judge_reply

app = FastAPI(title="Acme Store inbox")

NOT_FOR_US = "Thanks for writing. This inbox is for Acme Store orders, so we can't help with this one."


class Email(BaseModel):
    ticket_id: str
    body: str


class Reply(BaseModel):
    department: str | None
    reply: str
    score: float | None


@app.post("/emails")
async def receive(email: Email) -> Reply:
    sentry_sdk.ai.set_conversation_id(email.ticket_id)  # sentry-manual: conversation-id

    department = await choose_department(email.body)
    if department is None:
        return Reply(department=None, reply=NOT_FOR_US, score=None)

    result = await agents[department].run(email.body)
    score = await judge_reply(email.body, result.output)
    return Reply(department=department, reply=result.output, score=score)


@app.get("/health")
async def health() -> dict[str, bool]:
    return {"ok": True}
