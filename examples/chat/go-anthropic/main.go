package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/getsentry/sentry-go"
	sentryotlp "github.com/getsentry/sentry-go/otel/otlp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
	_ "modernc.org/sqlite"
)

type lookup struct {
	db    *sql.DB
	mu    sync.Mutex
	calls []orderCheck
}
type orderCheck struct {
	Order  string
	Failed bool
}

func (*lookup) Name() string        { return "order_status" }
func (*lookup) Description() string { return "Look up an order by its four-digit ID." }
func (*lookup) InputSchema() anthropic.BetaToolInputSchemaParam {
	return anthropic.BetaToolInputSchemaParam{Properties: map[string]any{"id": map[string]any{"type": "string"}}, Required: []string{"id"}}
}
func (l *lookup) Execute(ctx context.Context, raw json.RawMessage) ([]anthropic.BetaToolResultBlockParamContentUnion, error) {
	var args struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	call := orderCheck{Order: args.ID}
	defer func() { l.calls = append(l.calls, call) }()

	// sentry-manual: query
	ctx, span := otel.Tracer("orders").Start(ctx, "SELECT orders", trace.WithAttributes(attribute.String("db.system.name", "sqlite")))
	defer span.End()

	var status string
	if err := l.db.QueryRowContext(ctx, "SELECT status FROM orders WHERE id = ?", args.ID).Scan(&status); err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		call.Failed = true
		return nil, errors.New("order not found")
	}
	return []anthropic.BetaToolResultBlockParamContentUnion{{OfText: &anthropic.BetaTextBlockParam{Text: status}}}, nil
}

type exchange struct{ Question, Answer string }
type question struct {
	ChatID  string
	History []exchange
	Prompt  string
}
type response struct {
	Reply   string
	Lookups []orderCheck
}

func handler(client anthropic.Client, db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var q question
		if err := json.NewDecoder(r.Body).Decode(&q); err != nil || q.ChatID == "" || q.Prompt == "" {
			http.Error(w, "invalid question", 400)
			return
		}
		// sentry-manual: http-root
		ctx, root := otel.Tracer("orders").Start(r.Context(), "POST /chat",
			trace.WithSpanKind(trace.SpanKindServer),
			trace.WithAttributes(attribute.String("http.request.method", r.Method), attribute.String("http.route", "/chat")))
		defer root.End()

		var history []anthropic.BetaMessageParam
		for _, turn := range q.History {
			history = append(history,
				anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(turn.Question)),
				anthropic.BetaMessageParam{OfAssistant: &anthropic.BetaAssistantMessageParam{
					Content: []anthropic.BetaContentBlockParamUnion{anthropic.NewBetaTextBlock(turn.Answer)},
				}},
			)
		}
		history = append(history, anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(q.Prompt)))
		tool := &lookup{db: db}
		params := anthropic.BetaToolRunnerParams{DisableThread: true, MaxIterations: 2, BetaMessageNewParams: anthropic.BetaMessageNewParams{
			Model: "anthropic/claude-haiku-5.5", MaxTokens: 256, Messages: history,
			System: []anthropic.BetaTextBlockParam{{
				Text: "Check order_status once per question, even if you checked earlier. " +
					"Use the previous order ID for follow-ups. If missing, tell the customer without retrying.",
			}},
		}}
		runner := client.Beta.Messages.NewToolRunner([]anthropic.BetaTool{tool}, params, option.WithOpenTelemetryConversationID(q.ChatID)) // sentry-manual: conversation
		msg, err := runner.RunToCompletion(ctx)
		if err != nil {
			// sentry-manual: provider-error
			root.SetStatus(codes.Error, "model call failed")
			sc := root.SpanContext()
			hub := sentry.CurrentHub().Clone()
			scope := hub.Scope()
			scope.SetPropagationContext(sentry.PropagationContext{TraceID: sentry.TraceID(sc.TraceID()), SpanID: sentry.SpanID(sc.SpanID())})
			scope.SetTag("gen_ai.conversation.id", q.ChatID)
			hub.CaptureException(errors.New("order assistant: model call failed"))
			sentry.NewLogger(sentry.SetHubOnContext(ctx, hub)).Error().String("gen_ai.conversation.id", q.ChatID).Emit("model call failed")

			http.Error(w, "model unavailable", http.StatusBadGateway)
			return
		}
		var reply strings.Builder
		for _, block := range msg.Content {
			if block.Type == "text" {
				reply.WriteString(block.Text)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(response{reply.String(), tool.calls})
	}
}

func main() {
	ctx := context.Background()
	dsn := os.Getenv("SENTRY_DSN")
	if err := sentry.Init(sentry.ClientOptions{Dsn: dsn, EnableTracing: true, TracesSampleRate: 1.0}); err != nil {
		panic(err)
	}
	defer sentry.Flush(2 * time.Second)
	exporter, err := sentryotlp.NewTraceExporter(ctx, dsn)
	if err != nil {
		panic(err)
	}
	tp := sdktrace.NewTracerProvider(sdktrace.WithBatcher(exporter))
	otel.SetTracerProvider(tp)
	defer tp.Shutdown(ctx)
	base := os.Getenv("MODEL_BASE_URL")
	if base == "" {
		base = "https://openrouter.ai/api"
	}
	// sentry-manual: content
	content := option.OpenTelemetryContentModeMetadataOnly
	if len(os.Args) == 2 {
		content = option.OpenTelemetryContentModeContent
	}

	client := anthropic.NewClient(
		option.WithBaseURL(base), option.WithAuthToken(os.Getenv("OPENROUTER_API_KEY")),
		option.WithMaxRetries(0),
		option.WithJSONSet("provider.data_collection", "deny"),
		option.WithOpenTelemetryTracesContentMode(content)) // sentry-manual: content
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		panic(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec("CREATE TABLE orders(id TEXT PRIMARY KEY, status TEXT); INSERT INTO orders VALUES ('1042','Shipped to Toronto'), ('1093','Ready for pickup')"); err != nil {
		panic(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /chat", handler(client, db))
	if len(os.Args) == 2 {
		scenario(mux, os.Args[1])
		return
	}
	fmt.Println("Listening on http://127.0.0.1:8080/chat")
	panic(http.ListenAndServe("127.0.0.1:8080", mux))
}
