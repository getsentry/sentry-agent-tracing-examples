package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/getsentry/sentry-go"
	sentryotlp "github.com/getsentry/sentry-go/otel/otlp"
	"github.com/google/uuid"
	"github.com/openai/openai-go/v3/option"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
	"google.golang.org/adk/v2/agent"
	"google.golang.org/adk/v2/agent/llmagent"
	"google.golang.org/adk/v2/model/openaimodel"
	"google.golang.org/adk/v2/runner"
	"google.golang.org/adk/v2/session"
	"google.golang.org/adk/v2/tool"
	"google.golang.org/adk/v2/tool/functiontool"
	"google.golang.org/genai"
)

const auditor = "stock-auditor"

type Item struct {
	SKU string `json:"sku"`
}
type Stock struct {
	Available int `json:"available"`
}

var notFound = errors.New("unknown SKU")

func job(ctx context.Context, sku string) error {
	id := uuid.NewString()
	// sentry-manual: job-root
	ctx, root := otel.Tracer("stock").Start(ctx, "check stock", trace.WithAttributes(attribute.String("sentry.op", "cli")))
	defer root.End()

	base := os.Getenv("MODEL_BASE_URL")
	if base == "" {
		base = "https://openrouter.ai/api/v1"
	}
	model, err := openaimodel.NewModel(ctx, "anthropic/claude-haiku-5.5", &openaimodel.ClientConfig{
		API: openaimodel.APIChatCompletions, BaseURL: base, APIKey: os.Getenv("OPENROUTER_API_KEY"),
		Options: []option.RequestOption{option.WithMaxRetries(0), option.WithJSONSet("provider.data_collection", "deny")},
	})
	if err != nil {
		return err
	}
	var lock sync.Mutex
	var calls []string
	var failed bool
	lookup, err := functiontool.New(functiontool.Config{Name: "check_stock", Description: "Get the available quantity for a SKU."}, func(_ agent.Context, item Item) (Stock, error) {
		lock.Lock()
		defer lock.Unlock()
		calls = append(calls, item.SKU)
		n, ok := map[string]int{"A12": 8, "B14": 1}[item.SKU]
		if !ok {
			failed = true
			return Stock{}, notFound
		}
		return Stock{n}, nil
	})
	if err != nil {
		return err
	}
	worker, err := llmagent.New(llmagent.Config{
		Name: auditor, Model: model, Tools: []tool.Tool{lookup},
		Instruction: "Call check_stock exactly once with the requested SKU. Report the quantity or say the item is missing. Never retry.",
	})
	if err != nil {
		return err
	}
	r, err := runner.New(runner.Config{AppName: "inventory", Agent: worker, SessionService: session.InMemoryService(), AutoCreateSession: true})
	if err != nil {
		return err
	}
	msg := genai.NewContentFromText("Check SKU "+sku+" for night-shift@example.com.", genai.RoleUser)
	ctx = context.WithValue(ctx, jobID{}, id) // sentry-manual: job-context
	var reply string
	for event, err := range r.Run(ctx, "night-shift", id, msg, agent.RunConfig{MaxLLMCalls: 2}) {
		if err != nil {
			if errors.Is(err, notFound) {
				reply = notFound.Error()
				break
			}
			return err
		}
		if event.IsFinalResponse() && event.Content != nil {
			for _, p := range event.Content.Parts {
				reply += p.Text
			}
		}
	}
	if len(calls) != 1 || calls[0] != sku || failed != (sku == "X99") || reply == "" {
		return fmt.Errorf("incomplete inventory report for %s", sku)
	}
	fmt.Println(reply)
	if file := os.Getenv("CHECKER_EVIDENCE_FILE"); file != "" {
		f, err := os.OpenFile(file, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		defer f.Close()
		if os.Getenv("SENTRY_ENVIRONMENT") != "development" {
			return json.NewEncoder(f).Encode(map[string]string{"kind": "private"})
		}
		return json.NewEncoder(f).Encode(map[string]any{
			"kind": "task", "id": id, "agents": []string{auditor},
			"tools": []any{map[string]any{"name": "check_stock", "failed": failed}},
		})
	}
	return nil
}

func main() {
	ctx := context.Background()
	// sentry-manual: development-only
	capture := "false"
	if os.Getenv("SENTRY_ENVIRONMENT") == "development" {
		capture = "SPAN_ONLY"
	}
	os.Setenv("OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT", capture)

	dsn := os.Getenv("SENTRY_DSN")
	if err := sentry.Init(sentry.ClientOptions{Dsn: dsn, EnableTracing: true, TracesSampleRate: 1.0}); err != nil {
		panic(err)
	}
	defer sentry.Flush(2 * time.Second)
	exporter, err := sentryotlp.NewTraceExporter(ctx, dsn)
	if err != nil {
		panic(err)
	}
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(jobSpans{sdktrace.NewBatchSpanProcessor(exporter)})) // sentry-manual: job-context, messages
	otel.SetTracerProvider(tp)
	defer tp.Shutdown(ctx)
	for _, sku := range os.Args[1:] {
		if err := job(ctx, sku); err != nil {
			panic(err)
		}
	}
}
