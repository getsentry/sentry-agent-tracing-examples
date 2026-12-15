"""Starts the app, plays one scenario through POST /emails, and stops the app."""

import json
import os
import socket
import subprocess
import sys
import time
import uuid

import httpx

REFUND = (
    "Hi, I was charged twice for order 1042. Please refund the second charge to my card 4242 4242 4242 4242. "
    "You can reach me at jane.doe@example.com or 415-555-0132, or +44\u00a020\u00a07946\u00a00958 while I'm in London."
)
RECIPE = "Hello! Do you have a good recipe for banana bread?"

# scenario -> the email to send, and the department and HTTP status expected back
SCENARIOS = {
    "route": (REFUND, "billing", 200),
    "out-of-scope": (RECIPE, None, 200),
    "provider-error": (REFUND, None, 500),
    # The same email, with the app's own redaction off, to show that Sentry's servers mask it too.
    "scrub-probe": (REFUND, "billing", 200),
}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> None:
    name = sys.argv[1]
    body, department, status = SCENARIOS[name]
    port = free_port()
    env = os.environ | ({"REDACT": "off"} if name == "scrub-probe" else {})
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "app:app", "--port", str(port)], env=env)
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=90, trust_env=False) as client:
            for _ in range(120):
                if server.poll() is not None:
                    sys.exit("The app stopped before it was ready.")
                try:
                    if client.get("/health").is_success:
                        break
                except httpx.TransportError:
                    time.sleep(0.25)
            else:
                sys.exit("The app did not become ready.")

            ticket_id = f"ticket-{uuid.uuid4().hex[:8]}"
            response = client.post("/emails", json={"ticket_id": ticket_id, "body": body})
            print(f"{ticket_id}: {response.status_code} {response.text}", flush=True)
            if response.status_code != status:
                sys.exit(f"Expected HTTP {status}.")
            if status == 200 and response.json()["department"] != department:
                sys.exit(f"Expected department {department}.")
            if evidence := os.environ.get("CHECKER_EVIDENCE_FILE"):
                record = {"kind": "decision", "choice": response.json()["department"], "id": ticket_id} if status == 200 else {"kind": "error"}
                with open(evidence, "a", encoding="utf-8") as file:
                    file.write(json.dumps(record) + "\n")
    finally:
        server.terminate()
        server.wait(timeout=15)


main()
