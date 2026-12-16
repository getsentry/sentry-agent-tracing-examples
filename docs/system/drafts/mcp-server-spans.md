# Can the Go and Rust SDKs trace incoming MCP tool calls?

Draft integration request. No issue filed. This is a request to simplify setup, not a broken documented feature.

The [Go MCP server](../../../examples/mcp/go-mcp-sdk/README.md) and [Rust rmcp server](../../../examples/mcp/rust-rmcp/README.md) need explicit transactions to join the client's trace. Both frameworks expose the request headers and a returned MCP error can still have HTTP status 200.

<details>
<summary>Expected behavior and reproduction</summary>

Run both scenarios with the shared JavaScript agent. Compare the calls with and without the transaction in each server's `traced` helper. Without it the client calls still return the same shipment or error, but there is no server span for the tool. With it the server records one child per call with the tool and method names. The missing order produces error status and `error.type=tool_error` on both sides. Neither server needs to record the argument or reply.

Versions are pinned in the two examples. Verify demand for a dedicated integration before forwarding this request.
</details>
