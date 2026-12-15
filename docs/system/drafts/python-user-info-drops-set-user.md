# How should user_info affect IDs set explicitly by the app?

> [Question posted to the Python SDK team](https://github.com/getsentry/sentry-python/discussions/8526).
> Agree on the privacy contract before changing the behavior of any signal.

---

With `data_collection={"user_info": False}`, a message event retains the ID passed to `set_user`. The span, log and metric omit it. With the flag on, all four carry the same ID.

[The option](https://docs.sentry.io/platforms/python/configuration/options/#data_collection) describes data populated by instrumentation. Does it also govern an ID the app sets explicitly? Please document the intended behavior for each signal.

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
python -m pip install sentry-sdk==3.1.0
```

In a clean Python 3.14 environment, save the following as `repro.py` and run `python repro.py off`.

```python
import os, sys, sentry_sdk

user_info = sys.argv[1] == "on"
sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0,
                data_collection={"user_info": user_info})
sentry_sdk.set_user({"id": "user-hash-123"})
with sentry_sdk.start_span(name="work"):
    sentry_sdk.capture_message("hello")
    sentry_sdk.logger.info("did work")
    sentry_sdk.metrics.count("work.done", 1)
sentry_sdk.flush()
```

Repeat with `python repro.py on`. Compare the outgoing `user.id` in each signal.

[Telemetry attributes](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/scope.py#L1436-L1459) and [event users](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/scope.py#L1366-L1370) take different paths.

To inspect fields missing from the terminal summary, copy `envelope_id` from a JSON line into `id`.

```sh
id=REPLACE_WITH_ENVELOPE_ID
curl -fsS "http://127.0.0.1:8969/envelope/$id"
```

</details>
