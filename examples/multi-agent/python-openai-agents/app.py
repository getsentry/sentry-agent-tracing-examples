import instrument  # noqa: F401  (first, so Sentry is set up before anything else)

import hashlib
import logging
from contextlib import asynccontextmanager
from typing import Annotated

import sentry_sdk  # sentry-manual: conversation-id, hashed-user, user-on-spans, flush-on-exit
from agents import Runner
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

from instrument import opted_out  # sentry-manual: drop-opted-out

from travel_desk import run_config, trip_planner
from users import user_for


# sentry-manual: flush-on-exit
@asynccontextmanager
async def lifespan(app: FastAPI):
    yield
    sentry_sdk.flush()


app = FastAPI(title="Acme Travel desk", lifespan=lifespan)  # sentry-manual: flush-on-exit
logger = logging.getLogger("travel_desk")


class TripRequest(BaseModel):
    trip_id: str
    message: str


class TripReply(BaseModel):
    agent: str
    reply: str


@app.post("/trips")
async def plan_trip(request: TripRequest, authorization: Annotated[str, Header()]) -> TripReply:
    user = user_for(authorization)
    if user is None:
        raise HTTPException(status_code=401)
    opted_out.set(user.opted_out)  # sentry-manual: drop-opted-out
    user_hash = hashlib.sha256(user.id.encode()).hexdigest()
    sentry_sdk.set_user({"id": user_hash})  # sentry-manual: hashed-user
    sentry_sdk.get_isolation_scope().set_attribute("user.id", user_hash)  # sentry-manual: user-on-spans
    sentry_sdk.ai.set_conversation_id(request.trip_id)  # sentry-manual: conversation-id

    try:
        result = await Runner.run(trip_planner, request.message, run_config=run_config)
    except Exception as error:
        logger.warning("Could not plan trip %s: %s", request.trip_id, error)
        raise
    return TripReply(agent=result.last_agent.name, reply=result.final_output)


@app.get("/healthz")
async def healthz() -> dict[str, bool]:
    return {"ok": True}
