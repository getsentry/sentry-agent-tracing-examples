# Logs from a FastAPI app under uvicorn are lost when the server stops

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-sdk 3.1.0, uvicorn 0.56.0, FastAPI, Python 3.14; checked 2026-12-11

## Problem
sentry-sdk batches logs and sends them every 5 seconds. When a uvicorn server is stopped with SIGTERM, which is what every deploy, container stop and process manager does, the last batch is never sent. A log written just before a crash-and-restart, or during the request that failed, is the one most likely to be lost. Error events are not affected, because they are sent immediately. No existing issue found.

## Steps to reproduce
```python
# app.py
import logging, sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration
from fastapi import FastAPI

sentry_sdk.init(dsn="...", integrations=[LoggingIntegration()])
app = FastAPI()

@app.get("/")
def index():
    logging.getLogger("app").warning("about to stop")
    return {}
```
Run `uvicorn app:app`, request `/`, then within 5 seconds send SIGTERM (`kill <pid>`). No log reaches Sentry. Run the same code in a plain script that exits normally, and the log is sent.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/python-typesafe

## Expected
Logs captured before shutdown are sent, as they are when a script exits normally.

## Actual
The pending batch is dropped. In our test, a request that logged a warning and then failed with HTTP 500 sent its error event, but not the warning.

## Cause
The batch is flushed by the `atexit` integration ([integrations/atexit.py](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/atexit.py)), with the log batcher waiting up to `FLUSH_WAIT_TIME = 5.0` seconds between sends ([_log_batcher.py](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/_log_batcher.py)). uvicorn catches SIGTERM, shuts down gracefully, then restores the original handler and calls `signal.raise_signal()` again ([uvicorn server.py `capture_signals`](https://github.com/encode/uvicorn/blob/0.56.0/uvicorn/server.py)). With the default handler, the process is killed by that signal, and Python runs no `atexit` callbacks.

## Workaround
Flush in the ASGI app's shutdown hook:
```python
from contextlib import asynccontextmanager

@asynccontextmanager
async def lifespan(app):
    yield
    sentry_sdk.flush()

app = FastAPI(lifespan=lifespan)
```

## Who it affects
Every app that uses Sentry logs and runs under uvicorn (FastAPI, Starlette, and other ASGI apps), on every stop and deploy. Spans sent in batches may be affected the same way; we saw it only for logs. A possible fix is for the ASGI or Starlette integration to flush on lifespan shutdown.
