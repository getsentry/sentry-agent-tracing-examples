"""Starts the app, plays one scenario through POST /chat, and stops the app."""

import hashlib
import json
import os
import socket
import subprocess
import sys
import time
import uuid

import httpx

run = uuid.uuid4().hex[:8]

# scenario -> the (chat id, message) pairs to send, in order
SCENARIOS = {
    "two-turns": [
        (f"chat-a-{run}", "Find me a hoodie."),
        (f"chat-a-{run}", "How much is the hoodie you just found?"),
        (f"chat-b-{run}", "Where is my order 1042?"),
    ],
    "tool-failure": [(f"chat-refund-{run}", "Please refund order 1029.")],
    "provider-error": [(f"chat-error-{run}", "Find me a hoodie.")],
}


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> None:
    name = sys.argv[1]
    turns = SCENARIOS[name]
    port = free_port()
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "app:app", "--port", str(port)], env=os.environ)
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

            want = 500 if name == "provider-error" else 200
            for chat_id, message in turns:
                response = client.post("/chat", json={"chat_id": chat_id, "message": message})
                print(f"> {message}\n{response.status_code} {response.text}", flush=True)
                if response.status_code != want:
                    sys.exit(f"Expected HTTP {want}.")
                if evidence := os.environ.get("CHECKER_EVIDENCE_FILE"):
                    record = {"kind": "error"} if want == 500 else {
                        "kind": "turn",
                        "prompt": sha256(message),
                        "reply": sha256(response.json()["reply"]),
                        "id": chat_id,
                    }
                    with open(evidence, "a", encoding="utf-8") as file:
                        file.write(json.dumps(record) + "\n")
    finally:
        server.terminate()
        server.wait(timeout=15)


main()
