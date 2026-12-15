"""Look up an order with an OpenAI Agents client over Streamable HTTP."""

import asyncio
import hashlib
import json
import os
import sys
from uuid import uuid4

import sentry_sdk  # sentry-manual: cli-trace, conversation-id, flush-on-exit
from agents import Agent, ModelSettings, OpenAIProvider, RunConfig, Runner, function_tool
from fastmcp import Client
from openai import AsyncOpenAI

from instrument import configure, mark_tool_error  # sentry-manual: cli-trace, private-lookup, mcp-tool-error

run_config = RunConfig(
    model=os.environ.get("OPENROUTER_MODEL", "anthropic/claude-haiku-5.5"),
    model_provider=OpenAIProvider(
        openai_client=AsyncOpenAI(
            base_url=os.environ.get("MODEL_BASE_URL", "https://openrouter.ai/api/v1"),
            api_key=os.environ["OPENROUTER_API_KEY"],
            max_retries=0,
        ),
        use_responses=False,
    ),
    model_settings=ModelSettings(extra_body={"provider": {"data_collection": "deny"}}),
    tracing_disabled=True,  # Disable uploads to OpenAI's own tracing service.
)


async def track(scenario: str, url: str, conversation_id: str) -> None:
    missing = scenario == "tool-failure"
    lookup_key = "demo-missing-4P2" if missing else "demo-known-7R4"
    calls = []

    async def lookup(name: str) -> str:
        # The store supplies the customer's key. Keep it out of the model's prompt and tools.
        async with Client(url) as client:
            result = await client.call_tool(name, {"lookupKey": lookup_key}, raise_on_error=False)
        calls.append((name, result.is_error))
        if result.is_error:
            mark_tool_error()  # sentry-manual: mcp-tool-error
        return result.content[0].text

    @function_tool
    async def getOrder() -> str:
        """Check whether my order has shipped."""
        return await lookup("getOrder")

    @function_tool
    async def trackPackage() -> str:
        """Find the location of my shipment."""
        return await lookup("trackPackage")

    tracker = Agent(
        name="order-tracker",
        model_settings=ModelSettings(tool_choice="getOrder", parallel_tool_calls=False),
        instructions=(
            "Call getOrder first. If the order is missing, stop and say so. "
            "Otherwise call trackPackage once and tell me the location in one sentence."
        ),
        tools=[getOrder, trackPackage],
    )
    prompt = "Where is my package?"
    result = await Runner.run(tracker, prompt, run_config=run_config, max_turns=3)
    expected = [("getOrder", True)] if missing else [("getOrder", False), ("trackPackage", False)]
    if calls != expected or not result.final_output.strip():
        raise RuntimeError(f"Expected {expected} and an answer, got {calls}")
    if not missing and "toronto" not in result.final_output.lower():
        raise RuntimeError("Answer did not include the package location")
    print(result.final_output)
    if evidence := os.environ.get("CHECKER_EVIDENCE_FILE"):
        prompt_hash, reply_hash = (hashlib.sha256(text.encode()).hexdigest() for text in (prompt, result.final_output))
        tools_seen = [{"name": name, "failed": failed} for name, failed in calls]
        turn = {"kind": "turn", "tools": tools_seen, "prompt": prompt_hash, "reply": reply_hash, "id": conversation_id}
        with open(evidence, "a", encoding="utf-8") as file:
            file.write(json.dumps(turn) + "\n")


def main(scenario: str, url: str) -> None:
    configure(url)  # sentry-manual: cli-trace, private-lookup
    conversation_id = str(uuid4())
    sentry_sdk.ai.set_conversation_id(conversation_id)  # sentry-manual: conversation-id
    try:
        with sentry_sdk.start_span(name=f"order-tracker {scenario}", attributes={"sentry.op": "cli"}):  # sentry-manual: cli-trace
            asyncio.run(track(scenario, url, conversation_id))
    finally:
        sentry_sdk.flush()  # sentry-manual: flush-on-exit


if __name__ == "__main__":
    main(*sys.argv[1:])
