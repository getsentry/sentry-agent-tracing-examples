# Logs from an app under uvicorn are lost when the server is stopped with SIGTERM

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** sentry-sdk 3.1.0, uvicorn 0.56.0, FastAPI 0.167.0, Python 3.14; checked 2026-12-11

## Problem
sentry-sdk sends logs in batches, about every 5 seconds. When a uvicorn server is stopped with SIGTERM, which is what deploys, container stops and process managers send, the logs from the last few seconds are never sent. Those are often the ones that explain why the process was stopped. No existing issue found.

## Steps to reproduce
```python
# app.py
import logging, os, sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration
from fastapi import FastAPI

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], integrations=[LoggingIntegration()])
app = FastAPI()

@app.get("/")
def index():
    logging.getLogger("app").warning("about to stop")
    return {}
```
```sh
uvicorn app:app --port 8000 & PID=$!
sleep 2; curl -s localhost:8000/; kill -TERM $PID; wait $PID; echo "exit=$?"
```

## Expected
The `about to stop` log is sent before the process exits, as it is when a plain script logs and exits normally.

## Actual
Checked with a transport that writes each sent item to a file:

| Run | Exit code | Sent |
| --- | --- | --- |
| SIGTERM right after the request | 143 (killed by SIGTERM) | nothing |
| SIGTERM 7 seconds after the request | 143 | the log |
| Same logger call in a plain script that exits normally | 0 | the log |

uvicorn itself shuts down cleanly ("Application shutdown complete.") before the exit.

## Cause
- Pending logs are sent at exit only by the `atexit` integration ([`integrations/atexit.py` L38-51](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/atexit.py#L38-L51)), which calls `client.close()`. Otherwise the log batcher sends every `FLUSH_WAIT_TIME = 5.0` seconds ([`_log_batcher.py` L20](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/_log_batcher.py#L20)).
- uvicorn catches SIGTERM, shuts down, then restores the previous handler and raises the same signal again ([`uvicorn/server.py` `capture_signals` L329-346](https://github.com/encode/uvicorn/blob/0.56.0/uvicorn/server.py#L329-L346)). With the default handler the process is killed by that signal, and Python runs no `atexit` callbacks.

A possible fix: have the ASGI or Starlette integration flush on lifespan shutdown, or register a SIGTERM-safe flush.

## Workaround
Flush in the app's lifespan shutdown (checked: the log is then sent even with an immediate SIGTERM):
```python
from contextlib import asynccontextmanager

@asynccontextmanager
async def lifespan(app):
    yield
    sentry_sdk.flush()

app = FastAPI(lifespan=lifespan)
```

## Who it affects
Apps that send Sentry logs and run under uvicorn (FastAPI, Starlette and other ASGI apps), on every stop and deploy. This report covers pending logs only. In the same test with `traces_sample_rate=1.0`, the request's spans were sent. Error events and spans also go through the transport's background queue, so an immediate SIGTERM could in principle cut those off too; that was not seen here. Metrics, which are batched the same way as logs, were not tested.
