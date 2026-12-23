package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"

	"github.com/google/uuid"
)

func scenario(handler http.Handler, name string) {
	server := httptest.NewServer(handler)
	defer server.Close()
	history := map[string][]exchange{}
	a, b := uuid.NewString(), uuid.NewString()
	play := func(id, prompt, want string) {
		data, _ := json.Marshal(question{id, history[id], prompt})
		res, err := http.Post(server.URL+"/chat", "application/json", bytes.NewReader(data))
		if err != nil {
			panic(err)
		}
		defer res.Body.Close()
		record := map[string]any{"kind": "error"}
		if name == "provider-error" {
			if res.StatusCode != 502 {
				panic("expected a provider error")
			}
		} else {
			var out response
			if err := json.NewDecoder(res.Body).Decode(&out); err != nil || res.StatusCode != 200 || out.Reply == "" ||
				len(out.Lookups) != 1 || out.Lookups[0].Order != want || out.Lookups[0].Failed != (name == "tool-failure") {
				panic(fmt.Sprintf("invalid order response, HTTP %d", res.StatusCode))
			}
			fmt.Printf("> %s\n%s\n", prompt, out.Reply)
			history[id] = append(history[id], exchange{prompt, out.Reply})
			hash := func(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
			record = map[string]any{
				"kind": "turn", "prompt": hash(prompt), "reply": hash(out.Reply), "id": id,
				"tools": []any{map[string]any{"name": "order_status", "failed": out.Lookups[0].Failed}},
			}
		}
		if path := os.Getenv("CHECKER_EVIDENCE_FILE"); path != "" {
			f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
			if err != nil {
				panic(err)
			}
			defer f.Close()
			if err = json.NewEncoder(f).Encode(record); err != nil {
				panic(err)
			}
		}
	}
	switch name {
	case "two-turns":
		play(a, "Where is order 1042?", "1042")
		play(a, "Check that same order again. Has it shipped?", "1042")
		play(b, "Can I collect order 1093?", "1093")
	case "tool-failure":
		play(a, "Where is order 9999?", "9999")
	case "provider-error":
		play(a, "Where is order 1042?", "")
	default:
		panic("unknown scenario")
	}
}
