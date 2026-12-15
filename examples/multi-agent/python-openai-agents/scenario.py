"""Starts the app, plays one scenario through POST /trips, and stops the app."""

import hashlib
import json
import os
import socket
import subprocess
import sys
import time
import uuid

import httpx

TRIP = "Plan a trip to Lisbon: I need a flight and a hotel."

# scenario -> the user's token, the message to send, and the agent that should answer
SCENARIOS = {
    "delegate": ("token-ada", TRIP, "hotel-agent"),
    "tool-failure": ("token-ada", "Please cancel my flight booking BK-404.", "flight-agent"),
    "opted-out": ("token-grace", TRIP, "hotel-agent"),
    # The model provider fails, so the app answers 500 and Sentry would report the error.
    "opted-out-error": ("token-grace", TRIP, None),
}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def record_evidence(evidence: str, scenario: str, trip_id: str, message: str, response: httpx.Response) -> None:
    if scenario.startswith("opted-out"):
        record = {"kind": "private"}
    else:
        prompt, reply = (hashlib.sha256(text.encode()).hexdigest() for text in (message, response.json()["reply"]))
        record = {"kind": "turn", "prompt": prompt, "reply": reply, "id": trip_id}
    with open(evidence, "a", encoding="utf-8") as file:
        file.write(json.dumps(record) + "\n")


def main() -> None:
    token, message, agent = SCENARIOS[sys.argv[1]]
    port = free_port()
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "app:app", "--port", str(port)], env=os.environ)
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=90, trust_env=False) as client:
            for _ in range(120):
                if server.poll() is not None:
                    sys.exit("The app stopped before it was ready.")
                try:
                    if client.get("/healthz").is_success:
                        break
                except httpx.TransportError:
                    time.sleep(0.25)
            else:
                sys.exit("The app did not become ready.")

            trip_id = f"trip-{uuid.uuid4().hex[:8]}"
            response = client.post(
                "/trips",
                json={"trip_id": trip_id, "message": message},
                headers={"Authorization": f"Bearer {token}"},
            )
            print(f"{trip_id}: {response.status_code} {response.text}", flush=True)
            if agent is None:
                if response.status_code != 500:
                    sys.exit("Expected HTTP 500.")
            else:
                if not response.is_success:
                    sys.exit("Expected HTTP 200.")
                if response.json()["agent"] != agent:
                    sys.exit(f"Expected {agent} to answer.")
            if evidence := os.environ.get("CHECKER_EVIDENCE_FILE"):
                record_evidence(evidence, sys.argv[1], trip_id, message, response)
    finally:
        server.terminate()
        server.wait(timeout=15)


main()
