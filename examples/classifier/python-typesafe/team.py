"""The agents that answer customer emails, one per team."""

import os

from openai import AsyncOpenAI
from pydantic_ai import Agent
from pydantic_ai.models.openrouter import OpenRouterModel, OpenRouterModelSettings
from pydantic_ai.providers.openrouter import OpenRouterProvider

model = OpenRouterModel(
    os.environ.get("OPENROUTER_MODEL", "anthropic/claude-haiku-5.5"),
    provider=OpenRouterProvider(
        openai_client=AsyncOpenAI(
            base_url=os.environ.get("MODEL_BASE_URL", "https://openrouter.ai/api/v1"),
            api_key=os.environ["OPENROUTER_API_KEY"],
            max_retries=0,
        )
    ),
    settings=OpenRouterModelSettings(openrouter_provider={"data_collection": "deny"}),
)

ORDERS = {"1042": {"item": "Acme Mug", "charges": ["$18.00 on Dec 1", "$18.00 on Dec 1"]}}


def get_order(order_id: str) -> dict | str:
    """Look up an order's item and charges by its number."""
    return ORDERS.get(order_id, "There is no such order.")


agents = {
    "billing": Agent(
        model,
        name="billing-agent",
        instructions="You answer billing emails for the Acme Store. Look up the order first. "
        "Refunds take five days. Reply in two sentences.",
        tools=[get_order],
    ),
    "technical": Agent(
        model,
        name="technical-agent",
        instructions="You answer website and account problems for the Acme Store. Reply in two sentences.",
    ),
}
