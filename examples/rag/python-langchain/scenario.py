"""Run the bike shop assistant with a repair record or the public guide."""

import instrument  # noqa: F401  (load Sentry before LangChain)
import hashlib
import json
import os
import re
import sys
from uuid import uuid4

import psycopg
import sentry_sdk  # sentry-manual: cli-trace, conversation-id, database
from langchain.agents import create_agent
from langchain.agents.middleware import wrap_model_call, wrap_tool_call
from langchain.messages import ToolMessage
from langchain.tools import tool
from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from pgvector import Vector
from pgvector.psycopg import register_vector

scenario = sys.argv[1]
if scenario not in ("answer", "tool-failure", "public-article"):
    raise SystemExit("Choose answer, tool-failure or public-article.")
public = scenario == "public-article"
question = "When does the shop open?" if public else "How long will the shop hold my repaired bike?"
notes = [
    ("Where can I park?", "There is a rack at the south entrance."),
    ("When does the shop open?", "The shop opens at 10 am.") if public else
    ("How long will the shop hold my repaired bike?", "Work order RG-9173. Hold for 17 days."),
]
router = {
    "base_url": os.environ.get("MODEL_BASE_URL", "https://openrouter.ai/api/v1"),
    "api_key": os.environ["OPENROUTER_API_KEY"],
    "max_retries": 0,
}
routing = {"provider": {"data_collection": "deny"}}


class ShopNotes(BaseRetriever):
    database_url: str
    embeddings: OpenAIEmbeddings

    def _get_relevant_documents(self, query: str) -> list[Document]:
        embedding = self.embeddings.embed_query(query)
        vectors = self.embeddings.embed_documents([title for title, _ in notes])
        # sentry-manual: database
        with sentry_sdk.start_span(
            name="Find nearest note", attributes={"sentry.op": "db", "db.system.name": "postgresql"}
        ), psycopg.connect(self.database_url) as db:
            register_vector(db)
            db.execute("CREATE TEMP TABLE notes (body text, embedding vector(1536))")
            for (_, body), vector in zip(notes, vectors, strict=True):
                db.execute("INSERT INTO notes VALUES (%s, %s)", (body, Vector(vector)))
            row = db.execute(
                "SELECT body FROM notes ORDER BY embedding <=> %s LIMIT 1", (Vector(embedding),)
            ).fetchone()
        return [Document(page_content=row[0])]


retriever = ShopNotes(
    database_url="postgresql://127.0.0.1:1/unavailable" if scenario == "tool-failure" else os.environ["DATABASE_URL"],
    embeddings=OpenAIEmbeddings(
        model="openai/text-embedding-3-small",
        check_embedding_ctx_length=False,
        model_kwargs={"extra_body": routing, "encoding_format": "float"},
        **router,
    ),
)


@tool
def lookup_article() -> str:
    """Look up the rider's question in the shop records."""
    return retriever.invoke(question)[0].page_content


@wrap_model_call
def lookup_then_answer(request, handler):
    choice = "none" if isinstance(request.messages[-1], ToolMessage) else "lookup_article"
    return handler(request.override(tool_choice=choice))


@wrap_tool_call
def handle_outage(request, handler):
    try:
        return handler(request)
    except psycopg.OperationalError:
        return ToolMessage("Shop records unavailable.", tool_call_id=request.tool_call["id"], status="error")


agent = create_agent(
    model=ChatOpenAI(model="openai/gpt-4o-mini", extra_body=routing, **router),
    tools=[lookup_article],
    middleware=[lookup_then_answer, handle_outage],
    name="bike-support",
    system_prompt="Use the lookup to answer briefly with digits. Omit work order IDs. If lookup fails, say records are unavailable and do not guess.",
)
conversation_id = str(uuid4())
sentry_sdk.ai.set_conversation_id(conversation_id)  # sentry-manual: conversation-id
with sentry_sdk.start_span(name="Bike shop support", attributes={"sentry.op": "cli"}):  # sentry-manual: cli-trace
    result = agent.invoke({"messages": [{"role": "user", "content": question}]}, config={"recursion_limit": 8})

lookup, answer = result["messages"][-2:]
if not isinstance(lookup, ToolMessage):
    raise RuntimeError("Expected a lookup before answering.")
if scenario == "tool-failure":
    if lookup.status != "error" or lookup.content != "Shop records unavailable.":
        raise RuntimeError("Expected the database lookup to fail.")
    expected = "unavailable"
else:
    if lookup.content != notes[1][1]:
        raise RuntimeError("Expected the nearest shop note.")
    expected = r"\b10\b" if public else r"\b17\b"
if not re.search(expected, answer.text, re.I) or "RG-9173" in answer.text:
    raise RuntimeError("Unexpected shop answer.")
print(answer.text)
if evidence := os.environ.get("CHECKER_EVIDENCE_FILE"):
    prompt_hash, reply_hash = (hashlib.sha256(text.encode()).hexdigest() for text in (question, answer.text))
    turn = {"kind": "turn", "prompt": prompt_hash, "reply": reply_hash, "id": conversation_id}
    with open(evidence, "a", encoding="utf-8") as file:
        file.write(json.dumps(turn) + "\n")
