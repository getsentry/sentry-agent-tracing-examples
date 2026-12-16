package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/getsentry/sentry-go"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type Order struct {
	ID string `json:"orderId"`
}
type Package struct {
	ID string `json:"trackingId"`
}

func traced[T any](lookup func(T) (string, bool)) mcp.ToolHandlerFor[T, any] {
	return func(ctx context.Context, req *mcp.CallToolRequest, input T) (*mcp.CallToolResult, any, error) {
		// sentry-manual: mcp-request
		header := req.Extra.Header
		tx := sentry.StartTransaction(ctx, "tools/call "+req.Params.Name,
			sentry.WithOpName("mcp.server"),
			sentry.ContinueFromHeaders(header.Get("sentry-trace"), header.Get("baggage")))
		defer tx.Finish()
		tx.SetData("mcp.method.name", "tools/call")
		tx.SetData("gen_ai.tool.name", req.Params.Name)

		message, found := lookup(input)
		if !found {
			tx.Status = sentry.SpanStatusInternalError // sentry-manual: mcp-request
			tx.SetData("error.type", "tool_error")     // sentry-manual: mcp-request
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: message}}, IsError: !found}, nil, nil
	}
}

func main() {
	if err := sentry.Init(sentry.ClientOptions{Dsn: os.Getenv("SENTRY_DSN"), EnableTracing: true, TracesSampleRate: 1.0}); err != nil {
		panic(err)
	}
	defer sentry.Flush(2 * time.Second)
	server := mcp.NewServer(&mcp.Implementation{Name: "shipping", Version: "1.0.0"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "getOrder", Description: "Find an order by its four-digit order ID."}, traced(func(order Order) (string, bool) {
		if order.ID != "1042" {
			return "Unknown order", false
		}
		return "Tracking ID: PKG-42", true
	}))
	mcp.AddTool(server, &mcp.Tool{Name: "trackPackage", Description: "Locate a shipment by its tracking ID."}, traced(func(pkg Package) (string, bool) {
		if pkg.ID != "PKG-42" {
			return "Unknown package", false
		}
		return "PKG-42 reached Toronto", true
	}))
	mux := http.NewServeMux()
	mux.Handle("/mcp", mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true}))
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	fmt.Printf("http://%s/mcp\n", listener.Addr())
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		os.Stdin.Read(make([]byte, 1))
		srv.Close()
	}()
	if err := srv.Serve(listener); err != http.ErrServerClosed {
		panic(err)
	}
}
