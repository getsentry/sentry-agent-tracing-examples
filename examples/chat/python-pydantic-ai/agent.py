"""The store's support assistant."""

import os

from pydantic_ai import Agent, ToolFailed
from pydantic_ai.models.openrouter import OpenRouterModel, OpenRouterModelSettings
from pydantic_ai.providers.openrouter import OpenRouterProvider
from openai import AsyncOpenAI

import store

model = OpenRouterModel(
    os.environ.get("OPENROUTER_MODEL", "anthropic/claude-haiku-5.5"),
    provider=OpenRouterProvider(
        openai_client=AsyncOpenAI(
            base_url=os.environ.get("MODEL_BASE_URL", "https://openrouter.ai/api/v1"),
            api_key=os.environ["OPENROUTER_API_KEY"],
            max_retries=0,
        )
    ),
)

support_assistant = Agent(
    model,
    name="support-assistant",
    instructions=(
        "You are the support assistant of the Acme Store. Use the tools to look up products and orders, "
        "and to refund orders. Never guess. Answer in one or two sentences."
    ),
    model_settings=OpenRouterModelSettings(openrouter_provider={"data_collection": "deny"}),
)


@support_assistant.tool_plain
def search_products(query: str) -> list[dict]:
    """Find products by a word in their name, such as "hoodie"."""
    return store.find_products(query)


@support_assistant.tool_plain
def get_order(order_id: str) -> dict:
    """Look up an order by its number."""
    order = store.find_order(order_id)
    if order is None:
        raise ToolFailed(f"There is no order {order_id}.")
    return order


@support_assistant.tool_plain
def refund_order(order_id: str) -> str:
    """Refund an order's payment to the customer."""
    payment_id = store.refund_payment(order_id)
    if payment_id is None:
        raise ToolFailed(f"Order {order_id} has no payment to refund.")
    return f"Refunded payment {payment_id}."
