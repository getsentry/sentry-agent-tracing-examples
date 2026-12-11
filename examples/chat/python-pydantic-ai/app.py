import instrument  # noqa: F401  (first, so Sentry is set up before the agent is built)

import sentry_sdk  # sentry-manual: conversation-id
from fastapi import FastAPI
from pydantic import BaseModel
from pydantic_ai.messages import ModelMessage

from agent import support_assistant

app = FastAPI(title="Acme Store support")

# The messages of each chat so far. A real store keeps these in its database.
chats: dict[str, list[ModelMessage]] = {}


class ChatRequest(BaseModel):
    chat_id: str
    message: str


class ChatReply(BaseModel):
    reply: str


@app.post("/chat")
async def chat(request: ChatRequest) -> ChatReply:
    sentry_sdk.ai.set_conversation_id(request.chat_id)  # sentry-manual: conversation-id
    result = await support_assistant.run(
        request.message,
        message_history=chats.get(request.chat_id),
        conversation_id=request.chat_id,
    )
    chats[request.chat_id] = result.all_messages()
    return ChatReply(reply=result.output)


@app.get("/health")
async def health() -> dict[str, bool]:
    return {"ok": True}
