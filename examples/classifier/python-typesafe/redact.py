"""Masks personal data in what the models read and wrote, before it leaves the app."""

import json
import re

PATTERNS = [
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+\w"), "[email]"),
    (re.compile(r"\b(?:\d[ -]?){12,18}\d\b"), "[card]"),
    (re.compile(r"(?<!\w)\+\d{1,3}[\s./-]*(?:\(?\d+\)?[\s./-]*){2,5}\d{2,}\b"), "[phone]"),  # international, such as +44 20 7946 0958
    (re.compile(r"(?<!\w)(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b"), "[phone]"),
]


def redact(text: str) -> str:
    for pattern, mask in PATTERNS:
        text = pattern.sub(mask, text)
    return text


# sentry-manual: pii-redaction
def redact_span(span, hint):
    for name, value in span["attributes"].items():
        if name.startswith("gen_ai.") and isinstance(value, str):
            span["attributes"][name] = redact_text_or_json(value)
    return span


def redact_text_or_json(text: str) -> str:
    """Messages arrive as JSON, which writes a non-breaking space as \\u00a0, so mask the decoded strings."""
    try:
        decoded = json.loads(text)
    except ValueError:
        return redact(text)
    if not isinstance(decoded, (dict, list, str)):
        return redact(text)  # a bare phone number parses as a JSON number
    return json.dumps(redact_all(decoded))


def redact_all(value):
    """Masks every string inside a value, however deeply nested."""
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, dict):
        return {key: redact_all(item) for key, item in value.items()}
    if isinstance(value, list):
        return [redact_all(item) for item in value]
    return value


# sentry-manual: pii-redaction
def redact_event(event, hint):
    """Error reports and logs can quote the email too, for example in a provider's error message."""
    return redact_all(event)
