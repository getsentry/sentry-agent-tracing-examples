import { Response } from "miniflare";
// A scripted model reply, still decoded and submitted by the real triager tool.
export const triage = (args: object) => {
  const call = {
    index: 0,
    id: "call1",
    type: "function",
    function: { name: "submit_triage", arguments: JSON.stringify(args) },
  };
  const chunk = {
    id: "response",
    choices: [
      {
        index: 0,
        delta: { role: "assistant", tool_calls: [call] },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};
