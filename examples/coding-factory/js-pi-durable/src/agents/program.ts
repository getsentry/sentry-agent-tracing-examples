import type { Program } from "../../infra/definition.ts";

// Vite and the local Worker harness embed only the validated runtime settings.
declare const __FACTORY_PROGRAM__: Program;
export const program = __FACTORY_PROGRAM__;
