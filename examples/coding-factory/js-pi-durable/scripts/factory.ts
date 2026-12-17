import { exportFactory, readFactory } from "../infra/definition.ts";

const [command, folder] = process.argv.slice(2);
if (command === "export") {
  if (folder === undefined) {
    throw new Error("Provide a new destination directory");
  }
  exportFactory(folder);
} else {
  const { program } = readFactory(folder);
  console.log(program.name);
  for (const [name, worker] of Object.entries(program.workers)) {
    console.log(
      worker.id,
      name,
      worker.model,
      worker.maxTurns,
      "turns",
      worker.to
    );
  }
}
