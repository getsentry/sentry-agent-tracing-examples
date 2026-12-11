"""The decisions: is this email for us, which team answers it, and is the reply good enough."""

import os

from typesafe_sdk import AsyncTypeSafeClient, Choice, Noul, RetryPolicy, Score

client = AsyncTypeSafeClient(
    base_url=os.environ.get("TYPESAFE_BASE_URL", "https://openrouter.ai/api"),
    api_key=os.environ["OPENROUTER_API_KEY"],
    model=os.environ.get("DECISION_MODEL", "typesafe/jev-1.13"),
    retry=RetryPolicy(max_retries=0),
    compression=False,
)

# OpenRouter's privacy setting: only use providers that don't keep what we send.
PRIVATE = {"provider": {"data_collection": "deny"}}


async def choose_department(email: str) -> str | None:
    """The team that should answer, or None when the email is not for a store's support team."""
    decision = await client.system_one(
        {"email": email},
        {
            "for_support": Noul(
                instructions="Is a customer of an online clothing store asking for help with an order, a payment, or the website?"
            ),
            "department": Choice(
                instructions="Which team should answer?",
                criteria={
                    "billing": "Charges, refunds and invoices",
                    "technical": "Problems using the website or an account",
                },
            ),
        },
        extra_body=PRIVATE,
    )
    if decision.answers["for_support"].noul < 0.5:
        return None
    return decision.answers["department"].choice


async def judge_reply(email: str, reply: str) -> float:
    """How well the reply answers the email, from 0 (not at all) to 2 (fully)."""
    decision = await client.system_one(
        {"email": email, "reply": reply},
        {
            "helpful": Score(
                instructions="Does the reply address what the customer asked for?",
                criteria=["Ignores the request", "Addresses part of it", "Addresses all of it"],
            )
        },
        extra_body=PRIVATE,
    )
    return decision.answers["helpful"].score
