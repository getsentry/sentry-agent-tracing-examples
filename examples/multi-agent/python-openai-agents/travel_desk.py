"""The agents: a planner that hands a trip to the flight agent, which hands it on to the hotel agent."""

import os

from agents import Agent, ModelSettings, OpenAIProvider, RunConfig, function_tool
from openai import AsyncOpenAI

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
    tracing_disabled=True,  # the OpenAI Agents SDK's own tracing, which uploads to OpenAI
)

BOOKINGS = {"BK-100": "Lisbon flight, Dec 18"}


@function_tool
def find_flight(city: str) -> str:
    """Find a flight to a city."""
    return f"Flight AC 218 to {city}, Dec 18, $412."


@function_tool
def cancel_booking(booking_id: str) -> str:
    """Cancel a flight booking by its id."""
    return f"Cancelled {BOOKINGS.pop(booking_id)}."


@function_tool
def find_hotel(city: str) -> str:
    """Find a hotel in a city."""
    return f"Hotel Acme in {city}, $120 a night."


hotel_agent = Agent(
    name="hotel-agent",
    handoff_description="Finds hotels.",
    instructions="Find a hotel with your tool. Then answer in two sentences, with the flight and the hotel found so far.",
    tools=[find_hotel],
)

flight_agent = Agent(
    name="flight-agent",
    handoff_description="Finds and cancels flights.",
    instructions=(
        "Find or cancel the flight with your tools, one call only. "
        "If the customer also wants a hotel, hand off to the hotel agent next. Otherwise answer in one sentence."
    ),
    tools=[find_flight, cancel_booking],
    handoffs=[hotel_agent],
)

trip_planner = Agent(
    name="trip-planner",
    instructions=(
        "You plan trips for customers. Never answer yourself. Always hand off: anything with a flight "
        "goes to the flight agent first, and it passes hotels on."
    ),
    handoffs=[flight_agent, hotel_agent],
)
