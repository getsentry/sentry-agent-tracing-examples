package main

import (
	"context"
	"slices"

	"go.opentelemetry.io/otel/attribute"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// sentry-manual: job-context
type jobID struct{}
type jobSpans struct{ sdktrace.SpanProcessor }

// sentry-manual: job-context
func (p jobSpans) OnStart(ctx context.Context, span sdktrace.ReadWriteSpan) {
	if id, ok := ctx.Value(jobID{}).(string); ok {
		span.SetAttributes(attribute.String("gen_ai.conversation.id", id))
	}
	p.SpanProcessor.OnStart(ctx, span)
}

// sentry-manual: messages
type jsonMessages struct{ sdktrace.ReadOnlySpan }

// sentry-manual: messages
func (s jsonMessages) Attributes() []attribute.KeyValue {
	attrs := slices.Clone(s.ReadOnlySpan.Attributes())
	for i, kv := range attrs {
		switch kv.Key {
		case "gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions":
			if kv.Value.Type() == attribute.SLICE {
				attrs[i] = kv.Key.String(kv.Value.Emit())
			}
		}
	}
	return attrs
}
func (p jobSpans) OnEnd(span sdktrace.ReadOnlySpan) {
	p.SpanProcessor.OnEnd(jsonMessages{span})
}
