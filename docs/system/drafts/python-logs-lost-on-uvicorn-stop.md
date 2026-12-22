# Pending logs are lost on Uvicorn SIGTERM shutdown

> [Open issue](https://github.com/getsentry/sentry-python/issues/8523) · No replacement yet · [Closed proposal in sentry-python#8524](https://github.com/getsentry/sentry-python/pull/8524)

---

Stop Uvicorn immediately after a successful request and the app’s last warning disappears. Waiting seven seconds before SIGTERM delivers one copy of the warning. Flushing in the FastAPI lifespan shutdown hook also delivers one.

Can the ASGI integration flush pending logs on graceful shutdown? [Uvicorn re-raises SIGTERM](https://github.com/encode/uvicorn/blob/0.58.0/uvicorn/server.py#L346-L363), which can bypass [the SDK’s exit handler](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/atexit.py#L38-L51).

<details>
<summary>Reproduce locally</summary>

Start [Sentry Local](https://cli.sentry.dev/commands/local/) in one terminal. Use a free port.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

In a second terminal, use a local DSN so the SDK sends only to this receiver.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
python -m pip install sentry-sdk==3.1.0 uvicorn==0.58.0 fastapi==0.168.4
```

Use Python 3.14 and a free port. Save as `app.py`.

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

Run once with `delay=0`, then again with `delay=7`. Count log records containing `about to stop`.

```sh
delay=0
python -m uvicorn app:app --port 8000 &
pid=$!
curl --retry 10 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:8000/
sleep "$delay"
kill -TERM "$pid"
wait "$pid"
```

Replace `app = FastAPI()` with the following and repeat the immediate stop.

```python
from contextlib import asynccontextmanager

@asynccontextmanager
async def lifespan(app):
    yield
    sentry_sdk.flush()

app = FastAPI(lifespan=lifespan)
```

</details>
