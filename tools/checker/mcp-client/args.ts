export const [, , scenario, url] = process.argv;
if (scenario !== "call-tools" && scenario !== "tool-failure") {
  throw new Error("Choose call-tools or tool-failure and supply a local MCP server URL.");
}
if (!url || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url)) {
  throw new Error("Expected a local Streamable HTTP URL like http://127.0.0.1:3000/mcp");
}
