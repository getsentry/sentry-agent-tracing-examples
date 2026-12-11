"""Masks personal data in what the models read and wrote, before it leaves the app."""

import re

PATTERNS = [
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+\w"), "[email]"),
    (re.compile(r"\b(?:\d[ -]?){12,18}\d\b"), "[card]"),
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
            span["attributes"][name] = redact(value)
    return span
