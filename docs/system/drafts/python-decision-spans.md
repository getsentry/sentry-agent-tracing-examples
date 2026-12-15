# TypeSafe tracing works with the documented integration

> **Drop** · [getsentry/sentry-python](https://github.com/getsentry/sentry-python).
> Keep this as setup guidance for the example. No upstream request.

---

[The Python setup](https://docs.sentry.io/platforms/python/agent-tracing/typesafe/) requires `TypeSafeIntegration()`. Two identical local provider requests returned HTTP 200. Without the integration there were zero decision spans. Enabling it produced one.

The setting to add inside `sentry_sdk.init(...)` is `integrations=[TypeSafeIntegration()]`. Keep any integrations the app already uses.

<details>
<summary>Verify registration locally</summary>

Start [Sentry Local](https://cli.sentry.dev/commands/local/) in one terminal. Use a free port.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

In a second terminal, use a local DSN so the SDK sends only to this receiver.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
python -m pip install sentry-sdk==3.1.0 typesafe-sdk==0.7.6
```

The registration check runs offline. Run this script in two fresh processes, first as shown and then with an empty integrations list.

```python
import os, sentry_sdk
from sentry_sdk.integrations.typesafe import TypeSafeIntegration
from typesafe_sdk import AsyncTypeSafeClient

before = AsyncTypeSafeClient.system_one
sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0,
                integrations=[TypeSafeIntegration()])
print(AsyncTypeSafeClient.system_one is not before)
```

Expect `True` and then `False`. This checks registration only. For the decision span itself, run the [TypeSafe example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/python-typesafe) against its emulated provider and compare the `gen_ai.decide` counts.

</details>
