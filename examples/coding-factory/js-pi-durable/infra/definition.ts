import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import type { AgentRole } from "../src/core/factory-types.ts";

const text = z.string().trim().min(1);
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
const stageName = slug.refine(
  (id) => !["start", "end", "foreman"].includes(id)
);
const claude = z.enum([
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
]);
const model = claude.or(z.literal("openai/gpt-6.2-sol"));
const stage = z.strictObject({
  worker: slug,
  prompt: text,
  to: slug.or(z.array(z.strictObject({ stage: slug, when: text }))),
});
const factory = z.strictObject({
  schemaVersion: z.literal("0.2.0"),
  name: text,
  repositories: z.tuple([]),
  workerDefaults: z.strictObject({ model }),
  blueprint: z.strictObject({
    worker: slug,
    start: z.strictObject({ to: slug }),
    stages: z.record(stageName, stage),
  }),
});
const tools = {
  triager: [],
  fixer: ["read", "write", "edit", "bash"],
  reviewer: ["read", "bash"],
};
const roles = {
  triager: "foreman",
  fixer: "implement",
  reviewer: "review",
} as const;
const worker = z.strictObject({
  workerRole: z.enum(roles),
  model: model.optional(),
  "x-pi": z
    .strictObject({
      maxTurns: z.int().min(1).max(100),
      tools: z.array(slug).optional(),
      extensions: z.array(text).optional(),
    })
    .optional(),
});
const skill = z.strictObject({ name: slug, description: text });

const unique = (values: string[]) => new Set(values).size === values.length;
const suite = z.strictObject({
  name: text,
  worker: z.literal("triager"),
  tasks: z.array(slug).min(1).refine(unique),
  configurations: z
    .array(
      z.strictObject({
        name: text,
        workers: z
          .tuple([
            z.strictObject({ worker: z.literal("triager"), model: claude }),
          ])
          .optional(),
      })
    )
    .min(1)
    .refine((list) => unique(list.map(({ name }) => name))),
});
const task = z.strictObject({
  title: text,
  prompt: text,
  successCriteria: text,
  "x-pi": z.strictObject({
    evidence: z
      .record(z.string(), z.unknown())
      .refine(
        (event) =>
          Array.isArray(event.entries) || event.occurrence !== undefined,
        "Provide a redacted event with entries or a monitor occurrence"
      ),
    verdict: z.enum(["fix", "instrument", "report", "decline"]),
    repo: text,
  }),
});
const scorer = z.strictObject({
  name: text,
  workers: z.tuple([z.literal("triager")]),
  labels: z.tuple([
    z.strictObject({ value: z.literal("pass"), score: z.literal(1) }),
    z.strictObject({ value: z.literal("fail"), score: z.literal(0) }),
  ]),
  "x-pi": z.strictObject({
    match: z.enum(["verdict", "verdict-and-repository"]),
  }),
  passingScore: z.literal(1),
  samplingRate: z.literal(0),
});

const loadFiles = (root: string) => {
  const files = new Map<string, string>();
  for (const entry of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) {
      continue;
    }
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(root, file).split(path.sep);
    if (relative.some((part) => part.startsWith("."))) {
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(`Expected regular file: ${file}`);
    }
    files.set(relative.join("/"), readFileSync(file, "utf-8"));
  }
  return files;
};

// Import data only. Every file and policy must have an implementation here.
export const readFactory = (root = process.env.FACTORY_DIR ?? "factory") => {
  const files = loadFiles(path.resolve(root));
  const unused = new Set(files.keys());
  const read = <T>(file: string, schema: z.ZodType<T>) => {
    const contents = files.get(file)?.replaceAll("\r\n", "\n");
    if (contents === undefined || contents === "") {
      throw new Error(`Missing ${file}`);
    }
    unused.delete(file);
    const markdown = file.endsWith(".md");
    const parts = markdown
      ? /^---\n(?<yaml>[\s\S]*?)\n---\n(?<body>[\s\S]+)$/u.exec(contents)
          ?.groups
      : undefined;
    try {
      const source = markdown ? text.parse(parts?.yaml) : contents;
      const data = schema.parse(parse(source, { maxAliasCount: 0 }));
      return { data, body: markdown ? text.parse(parts?.body) : "" };
    } catch (error) {
      throw new Error(`${file}: ${String(error)}`, { cause: error });
    }
  };
  const { name, blueprint, workerDefaults } = read(
    "factory.yaml",
    factory
  ).data;
  const stages = Object.entries(blueprint.stages);
  if (stages.length !== 3) {
    throw new Error("Expected triage, implementation and review stages");
  }
  const skills = (prefix: string) => {
    const result = new Map<string, string>();
    for (const file of [...files.keys()].toSorted()) {
      if (!file.startsWith(`${prefix}skills/`)) {
        continue;
      }
      const { data, body } = read(file, skill);
      if (file !== `${prefix}skills/${data.name}/SKILL.md`) {
        throw new Error(`Invalid skill path: ${file}`);
      }
      result.set(data.name, body);
    }
    return result;
  };
  const shared = skills("");
  const compile = (role: AgentRole) => {
    const entry = stages.find(([, item]) => item.worker === role);
    if (!entry) {
      throw new Error(`Missing stage for ${role}`);
    }
    const [id, { prompt, to }] = entry;
    const prefix = `workers/${role}/`;
    const { data, body } = read(`${prefix}worker.md`, worker);
    if (data.workerRole !== roles[role]) {
      throw new Error(`Wrong workerRole for ${role}`);
    }
    const selected = data.model ?? workerDefaults.model;
    if (role === "triager") {
      claude.parse(selected);
    }
    const allowed: string[] = tools[role];
    const options = data["x-pi"];
    const enabled = options?.tools ?? allowed;
    if (
      enabled.some((tool) => !allowed.includes(tool)) ||
      (role === "triager" && (options?.extensions?.length ?? 0) > 0)
    ) {
      throw new Error(`Unsupported tool for ${role}`);
    }
    const effective = new Map([...shared, ...skills(prefix)]);
    const instructions = [body, ...effective.values(), prompt].join("\n\n");
    return {
      id,
      to,
      model: selected,
      instructions,
      tools: enabled,
      extensions: options?.extensions ?? null,
      maxTurns:
        options?.maxTurns ?? { triager: 4, fixer: 30, reviewer: 15 }[role],
    };
  };
  const workers = {
    triager: compile("triager"),
    fixer: compile("fixer"),
    reviewer: compile("reviewer"),
  };
  const { triager, fixer, reviewer } = workers;
  if (
    blueprint.worker !== "triager" ||
    blueprint.start.to !== triager.id ||
    fixer.to !== reviewer.id
  ) {
    throw new Error("Start with triage and send every change to review");
  }
  const routes = (edges: typeof triager.to, expected: string[]) => {
    if (
      typeof edges === "string" ||
      edges.length !== expected.length ||
      !expected.every((key) => edges.some(({ when }) => when === key))
    ) {
      throw new Error(
        `Route each verdict exactly once: ${expected.join(", ")}`
      );
    }
    return Object.fromEntries(
      edges.map(({ when, stage: target }) => [when, target])
    );
  };
  const triage = routes(triager.to, ["fix", "instrument", "report", "decline"]);
  const review = routes(reviewer.to, ["passed", "sent_back"]);
  if (
    triage.report !== "end" ||
    triage.decline !== "end" ||
    ![triage.fix, triage.instrument].every(
      (target) => target === fixer.id || target === "end"
    ) ||
    review.passed !== "end" ||
    (review.sent_back !== fixer.id && review.sent_back !== "end")
  ) {
    throw new Error(
      "Unsafe verdict route. Changes must pass review before a draft."
    );
  }
  const benchmark = () => {
    const { data } = read("benchmarks/triage/suite.yaml", suite);
    const rubric = read("scorers/triage/scorer.md", scorer);
    return {
      ...data,
      rubric,
      tasks: data.tasks.map((id) => ({
        id,
        ...read(`benchmarks/triage/tasks/${id}.yaml`, task).data,
      })),
    };
  };
  const evaluation = files.has("benchmarks/triage/suite.yaml")
    ? benchmark()
    : undefined;
  if (unused.size) {
    throw new Error(`Unsupported Factory files: ${[...unused].join(", ")}`);
  }
  return { files, evaluation, program: { name, workers, triage, review } };
};

export type Program = ReturnType<typeof readFactory>["program"];
export const workerDefines = (program = readFactory().program) => ({
  __FACTORY_PROGRAM__: JSON.stringify(program),
});

export const exportFactory = (destination: string, source?: string) => {
  const { files } = readFactory(source);
  mkdirSync(destination);
  for (const [file, contents] of files) {
    const target = path.join(destination, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents, { flag: "wx" });
  }
};
