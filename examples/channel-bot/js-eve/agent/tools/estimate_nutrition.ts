import { Output, generateText } from "ai";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { recordsContent } from "../lib/audience";
import { openrouterChat } from "../lib/openrouter";

export default defineTool({
  description: "Estimate the calories in one serving of a dish.",
  inputSchema: z.object({ dish: z.string().min(1) }),
  async execute({ dish }, ctx) {
    const { output } = await generateText({
      model: openrouterChat("openai/gpt-5.6-luna"),
      // sentry-manual: nutrition-function-id, nested-call-audience
      telemetry: {
        functionId: "nutrition-estimator",
        recordInputs: recordsContent(ctx.conversation?.audience),
        recordOutputs: recordsContent(ctx.conversation?.audience),
      },
      // sentry-manual-end
      output: Output.object({ schema: z.object({ calories: z.number() }) }),
      prompt: `Estimate the calories in a typical serving of ${dish}.`,
    });
    return { calories: Math.round(output.calories) };
  },
});
