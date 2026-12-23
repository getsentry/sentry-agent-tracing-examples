/** Every example on the site, grouped by what its agent does. */

export interface RunInfo {
  name: string;
  expect: string;
  /** The app sends nothing to Sentry on purpose. */
  noTrace?: boolean;
}

export interface Example {
  /** The example's folder, without `examples/`. */
  id: string;
  name: string;
  about: string;
  /** What Sentry records without extra code. */
  automatic: string;
  /** What the example's own code adds to the trace. */
  added: string;
  /** Its own site. The others run here. */
  open?: { label: string; url: string };
  runs?: Record<string, RunInfo>;
}

export const TASKS: { task: string; examples: Example[] }[] = [
  {
    task: "Answer a customer in a chat",
    examples: [
      {
        id: "chat/js-ai-sdk",
        name: "Next.js and AI SDK",
        about: "Chat with a store's assistant. It finds products, looks up orders and gives refunds. Order 1029 always fails.",
        automatic: "HTTP requests, SQLite queries, the agent, model calls and tools",
        added: "Chat and agent IDs, stream errors and payment tracing",
        open: { label: "Open the store", url: "/storefront" },
      },
      {
        id: "chat/python-pydantic-ai",
        name: "Python and Pydantic AI",
        about: "A shopper asks a FastAPI app for a hoodie, then for its price. The agent searches a small store, and can check and refund orders.",
        automatic: "The FastAPI request, the agent, model calls and tools",
        added: "The same chat ID for Pydantic AI and Sentry",
        runs: {
          "two-turns": { name: "Two chats", expect: "One chat asks for a hoodie, then its price. Another asks about order 1042." },
          "tool-failure": { name: "A refund that fails", expect: "Order 1029 has no payment, so the refund tool fails." },
        },
      },
      {
        id: "chat/laravel-ai",
        name: "Laravel AI",
        about: "A support rep asks for a hoodie, then for its price. The agent looks up products and orders in SQLite. One of the customers has opted out of sharing messages with Sentry.",
        automatic: "The request, the stored conversation ID, the agent, model calls and tools",
        added: "Removes messages and tool content for customers who opted out",
        runs: {
          "two-turns": { name: "Two chats", expect: "One chat asks for a hoodie, then its price. Another asks about order 1042." },
          "tool-failure": { name: "A refund that fails", expect: "The store has no payment service, so the refund tool fails." },
          "zdr-tenant": { name: "A customer who opted out", expect: "The trace has timings and token counts, but no messages." },
          "regular-tenant": { name: "The same question from another customer", expect: "This trace has the messages too." },
        },
      },
      {
        id: "chat/go-anthropic",
        name: "Go and Anthropic",
        about: "A customer asks where order 1042 is. A Go server runs Anthropic's tool runner, which looks up the order in SQLite.",
        automatic: "The agent, model calls and tools, from Anthropic's tool runner",
        added: "The HTTP request, chat ID, database lookup and provider errors",
        runs: {
          "two-turns": { name: "Two chats", expect: "One chat asks about order 1042 twice. Another asks about order 1093." },
          "tool-failure": { name: "An order that does not exist", expect: "The lookup of order 9999 fails, and the agent still answers." },
        },
      },
      {
        id: "mistral-support",
        name: "TypeScript and Mistral",
        about: "Someone asks what they ordered. Mistral asks the app to look up the order, then writes the reply.",
        automatic: "Mistral model calls",
        added: "A conversation ID, and spans for the agent and the order lookup",
        runs: {
          "two-turns": { name: "Two chats", expect: "One chat asks what is in an order, then when it arrives. Another asks about a second order." },
          "tool-failure": { name: "A lookup that fails", expect: "The order lookup fails, so the chat ends without a reply from the model." },
        },
      },
    ],
  },
  {
    task: "Route an email",
    examples: [
      {
        id: "classifier/js-ai-sdk-decide",
        name: "Fastify and AI SDK Decide",
        about: "Pick a customer's email. A model sends it to the right support team, that team's agent replies, and the model scores the reply.",
        automatic: "The Fastify request, routing, the agent and scoring",
        added: "The ticket ID and a name for each team",
        open: { label: "Open the ticket router", url: "/ticket-router/" },
      },
      {
        id: "classifier/python-typesafe",
        name: "Python and TypeSafe",
        about: "A FastAPI app sends a customer's email to the right team. A Pydantic AI agent replies, and a second decision scores the reply.",
        automatic: "The FastAPI request and the Pydantic AI agent",
        added: "Turns on tracing for TypeSafe's decisions, and masks personal data",
        runs: {
          route: { name: "Charged twice", expect: "The email goes to billing. An agent replies, and the reply gets a score." },
          "out-of-scope": { name: "A banana bread recipe", expect: "Not a question for the store, so no agent runs." },
        },
      },
      {
        id: "classifier/laravel-ai-classify",
        name: "Laravel AI Classify",
        about: "Laravel AI sends a customer's email to the right team. An agent replies, and a second classification scores the reply.",
        automatic: "Classification, the chosen agent and scoring",
        added: "Groups the calls by ticket and leaves out request bodies",
        runs: {
          route: { name: "Charged twice", expect: "The email goes to billing. An agent replies, and the reply gets a score." },
          "out-of-scope": { name: "A banana bread recipe", expect: "Not a question for the store, so no agent runs." },
        },
      },
    ],
  },
  {
    task: "Search documents",
    examples: [
      {
        id: "rag/js-ai-sdk-rag",
        name: "Node.js and AI SDK",
        about: "A rider asks how long a bike shop will hold their bike. The agent finds the shop's note in PostgreSQL. The note is private, so it must stay out of Sentry.",
        automatic: "The agent, tools, model calls, embeddings and PostgreSQL queries",
        added: "Removes the private note from the tool result and the next model call",
        runs: {
          answer: { name: "Ask about a repaired bike", expect: "The answer is 17 days. The trace has it, but not the note." },
          "public-article": { name: "Ask for opening hours", expect: "This comes from a public guide, so the trace keeps it." },
          "tool-failure": { name: "The database is down", expect: "The search fails, and the agent says the records are unavailable." },
        },
      },
      {
        id: "rag/python-langchain",
        name: "Python and LangChain",
        about: "A rider asks how long a bike shop will hold their bike. The agent finds the shop's note in PostgreSQL. The note is private, so it must stay out of Sentry.",
        automatic: "The agent, tools, model calls and embeddings",
        added: "Traces the database lookup and removes the private note",
        runs: {
          answer: { name: "Ask about a repaired bike", expect: "The answer is 17 days. The trace has it, but not the note." },
          "public-article": { name: "Ask for opening hours", expect: "This comes from a public guide, so the trace keeps it." },
          "tool-failure": { name: "The database is down", expect: "The search fails, and the agent says the records are unavailable." },
        },
      },
      {
        id: "rag/php-neuron",
        name: "PHP and Neuron AI",
        about: "A rider asks how long a bike shop will hold their bike. The agent finds the shop's note in PostgreSQL. Riders can opt out of Sentry.",
        automatic: "Nothing. Neuron only announces when each call starts and stops",
        added: "Turns those events into spans, and sends nothing for riders who opted out",
        runs: {
          answer: { name: "Ask about a repaired bike", expect: "The answer is 17 days." },
          "tool-failure": { name: "The database is down", expect: "The search fails, and the agent says the records are unavailable." },
          "opted-out": { name: "A rider who opted out", expect: "The rider gets an answer. Sentry gets nothing, so there is no trace.", noTrace: true },
        },
      },
    ],
  },
  {
    task: "Call tools on an MCP server",
    examples: [
      {
        id: "mcp/js-mcp-sdk",
        name: "JavaScript client and server",
        about: "An agent finds a package by calling tools on an MCP server. One trace covers both programs.",
        automatic: "The agent's calls and the MCP server's work",
        added: "Limits where trace headers go, and hides the customer's key",
        runs: {
          "call-tools": { name: "Where is my package?", expect: "Two tool calls find it at the Toronto sorting centre." },
          "tool-failure": { name: "A key that does not work", expect: "The server returns an error, and the agent says it found no order." },
        },
      },
      {
        id: "mcp/python-fastmcp",
        name: "Python and FastMCP",
        about: "An OpenAI Agents client finds a package by calling tools on a FastMCP server. One trace covers both programs.",
        automatic: "The agent's calls and the MCP server's work",
        added: "Hides the customer's key, and marks failures that arrive as a successful HTTP answer",
        runs: {
          "call-tools": { name: "Where is my package?", expect: "Two tool calls find it at the Toronto sorting centre." },
          "tool-failure": { name: "A key that does not work", expect: "The server returns an error, and the agent says it found no order." },
        },
      },
      {
        id: "mcp/go-mcp-sdk",
        name: "Go server",
        about: "A JavaScript agent finds a package by calling tools on a Go server. One trace covers both programs.",
        automatic: "The JavaScript agent, its model calls and tool calls",
        added: "The Go server continues the agent's trace and records failed tools",
        runs: {
          "call-tools": { name: "Where is order 1042?", expect: "Two tool calls find the package in Toronto." },
          "tool-failure": { name: "An order that does not exist", expect: "The tool fails on both sides, and the agent still answers." },
        },
      },
      {
        id: "mcp/rust-rmcp",
        name: "Rust server",
        about: "A JavaScript agent finds a package by calling tools on a Rust server. One trace covers both programs.",
        automatic: "The JavaScript agent, its model calls and tool calls",
        added: "The Rust server continues the agent's trace and records failed tools",
        runs: {
          "call-tools": { name: "Where is order 1042?", expect: "Two tool calls find the package in Toronto." },
          "tool-failure": { name: "An order that does not exist", expect: "The tool fails on both sides, and the agent still answers." },
        },
      },
    ],
  },
  {
    task: "Several agents together",
    examples: [
      {
        id: "multi-agent/js-mastra",
        name: "Mastra",
        about: "A planner agent asks a venue agent and a catering agent for help, then writes one plan for a party.",
        automatic: "All three agents and their tools, with one combined span for each agent's model calls",
        added: "One event ID that all three agents share",
        runs: {
          delegate: { name: "Plan a party for 40", expect: "Each helper's work sits under the planner's call to it." },
          "tool-failure": { name: "Cancel a missing booking", expect: "The venue agent's cancel tool fails." },
        },
      },
      {
        id: "multi-agent/python-openai-agents",
        name: "OpenAI Agents",
        about: "A trip planner hands a request to a flight agent, which hands it on to a hotel agent. Travelers can opt out of Sentry.",
        automatic: "The agents that take over in turn, model calls and tools",
        added: "The trip ID, a hashed user ID and opt-outs",
        runs: {
          delegate: { name: "Plan a trip to Lisbon", expect: "Three agents run one after another in one trace." },
          "tool-failure": { name: "Cancel a missing booking", expect: "The flight agent's cancel tool fails." },
          "opted-out": { name: "A traveler who opted out", expect: "The traveler gets an answer. Sentry gets nothing, so there is no trace.", noTrace: true },
        },
      },
      {
        id: "multi-agent/js-board",
        name: "Vercel Board",
        about: "A planner posts tasks for a venue desk and a catering desk. Each desk is its own program, and one trace covers all three.",
        automatic: "The agent, model calls and tools inside each program",
        added: "Passes trace headers along with each task",
        runs: {
          delegate: { name: "Host a meetup for 40", expect: "Both desks answer, and the planner sums up." },
          "tool-failure": { name: "The catering list is offline", expect: "The venue desk answers. The catering desk fails its task." },
        },
      },
    ],
  },
  {
    task: "Work in Slack or GitHub",
    examples: [
      {
        id: "channel-bot/js-eve",
        name: "Slack bot with Eve",
        about: "A bot suggests lunch in Slack. The demo talks to a stand-in for Slack, so nobody gets a message.",
        automatic: "Slack threads, agent steps, tools and model calls",
        added: "Keeps the text of private messages out of the trace",
        runs: {
          thread: { name: "Ramen, then its calories", expect: "The bot remembers the dish. A second thread asks for tacos." },
          "tool-failure": { name: "Sushi is not on the menu", expect: "The lookup fails, and the bot asks for another dish." },
          "public-channel": { name: "In a public channel", expect: "The trace has the messages." },
          dm: { name: "In a private message", expect: "The trace has token counts, but no messages." },
        },
      },
      {
        id: "background/js-flue",
        name: "Pull request reviewer with Flue",
        about: "Two agents review a pull request, one for correctness and one for style. A third posts their findings. The demo talks to a stand-in for GitHub.",
        automatic: "The lead, both reviewers, model calls and tools",
        added: "Only the line that turns on tracing for Flue",
        runs: {
          run: { name: "Review, fix and review again", expect: "Two reviews of one pull request, each with its own trace." },
          "tool-failure": { name: "No permission to comment", expect: "The review finishes, but GitHub refuses the comment." },
        },
      },
      {
        id: "coding-factory/js-pi-durable",
        name: "Coding factory with pi-durable",
        about: "Agents pick up a Sentry issue, write a fix, review it and open a draft pull request. The tour shows a recorded fix. It can't start a new one.",
        automatic: "Cloudflare requests, agent runs and tool calls, once set up",
        added: "Links the webhook, investigation, fix and review across restarts",
        open: { label: "Open the tour", url: "https://factory.sentry.new/?demo" },
      },
    ],
  },
  {
    task: "Background jobs",
    examples: [
      {
        id: "background/laravel-ai-queue",
        name: "Laravel queue",
        about: "A queue worker writes a stock report for each item. In production, prompts and replies stay out of Sentry.",
        automatic: "The job, the agent, model calls and tools",
        added: "Groups the work by job, and leaves out prompts and replies in production",
        runs: {
          run: { name: "Two reports", expect: "One worker, two jobs, two traces." },
          "tool-failure": { name: "An item that can't be found", expect: "The lookup of a substitute fails, and the report says so." },
          production: { name: "In production", expect: "The trace has timings and token counts, but no messages." },
        },
      },
      {
        id: "background/go-adk",
        name: "Go and Google ADK",
        about: "A worker reports how many units of each item are left. In production, prompts and replies stay out of Sentry.",
        automatic: "The agent, model calls and tools, from Google ADK",
        added: "One trace for each job, a session ID and control over messages",
        runs: {
          run: { name: "Check two items", expect: "One worker, two jobs, two traces." },
          "tool-failure": { name: "An item that does not exist", expect: "The stock check fails, and the agent reports it." },
          production: { name: "In production", expect: "The trace has timings and token counts, but no messages." },
        },
      },
      {
        id: "background/rust-rig",
        name: "Rust and Rig",
        about: "A worker finds which warehouse bay holds each item. The app masks contact and payment details before it sends the trace.",
        automatic: "Model calls and tools, from Rig",
        added: "Spans for the job and the agent, provider failures and masking",
        runs: {
          run: { name: "Find two items", expect: "One worker, two jobs, two traces." },
          "tool-failure": { name: "An item that does not exist", expect: "The lookup fails under the agent." },
        },
      },
      {
        id: "background/php-openai",
        name: "PHP and OpenAI",
        about: "A command checks a parcel against the carrier's list and suggests what to do next.",
        automatic: "Nothing",
        added: "Spans for the job, the agent, model calls and the lookup",
        runs: {
          run: { name: "Check two parcels", expect: "One was delivered and one is late. Each has its own trace." },
          "tool-failure": { name: "A parcel that is missing", expect: "The lookup fails, and the agent still reports it." },
        },
      },
    ],
  },
];

export const EXAMPLES = TASKS.flatMap(({ examples }) => examples);
