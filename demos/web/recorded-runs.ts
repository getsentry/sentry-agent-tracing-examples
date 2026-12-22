/** Timings in milliseconds from real traces of the ticket router, one for each prepared email. */

import type { Step } from "./trace-bars";

export const TICKET_ROUTER_RUNS = {
  // Trace 1f262417b9a3423f9ebd7a43ca645033
  refund: [
    { name: "Request", at: 0, took: 2045 },
    { name: "Pick a team", at: 16, took: 110, depth: 1, model: true },
    { name: "Billing agent", at: 127, took: 1829, depth: 1 },
    { name: "Model", at: 128, took: 478, depth: 2, model: true },
    { name: "Look up order", at: 606, took: 1, depth: 2 },
    { name: "Model", at: 609, took: 1347, depth: 2, model: true },
    { name: "Score reply", at: 1957, took: 81, depth: 1, model: true },
  ],
  // Trace 9db9e5a7294b4856b7400a06015fd0cd
  login: [
    { name: "Request", at: 0, took: 1102 },
    { name: "Pick a team", at: 14, took: 55, depth: 1, model: true },
    { name: "Technical agent", at: 69, took: 868, depth: 1 },
    { name: "Model", at: 69, took: 867, depth: 2, model: true },
    { name: "Score reply", at: 937, took: 157, depth: 1, model: true },
  ],
  // Trace 138c0f5852d74c84a0523de5625b8e63
  recipe: [
    { name: "Request", at: 0, took: 101 },
    { name: "Pick a team", at: 15, took: 79, depth: 1, model: true },
  ],
} satisfies Record<string, Step[]>;
