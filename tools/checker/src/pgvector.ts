import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const docker = promisify(execFile);

/** Give each retrieval scenario its own disposable data, even if the shell has DATABASE_URL. */
export async function startPgvector(resources: AsyncDisposableStack): Promise<string> {
  const password = randomUUID();
  const { stdout } = await docker("docker", [
    "run", "--detach", "--rm", "--publish", "127.0.0.1::5432",
    "--env", "POSTGRES_PASSWORD", "pgvector/pgvector:pg17",
  ], { env: { ...process.env, POSTGRES_PASSWORD: password } });
  const id = stdout.trim();
  resources.defer(async () => {
    await docker("docker", ["rm", "--force", "--volumes", id]);
  });

  // The temporary server that initializes a new cluster only listens on a Unix socket.
  await docker("docker", ["exec", id, "sh", "-ec", `
    until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.2; done
    psql -U postgres -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION vector'
  `], { timeout: 60_000 });
  const binding = await docker("docker", ["port", id, "5432/tcp"]);
  const address = binding.stdout.trim();
  if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error("Expected a loopback pgvector port.");
  // Docker Desktop can publish the port after Postgres is ready inside the container.
  const deadline = Date.now() + 15_000;
  for (;;) {
    const socket = createConnection({ host: "127.0.0.1", port: Number(address.split(":")[1]) });
    try {
      await once(socket, "connect", { signal: AbortSignal.timeout(1000) });
      break;
    } catch (err) {
      if (Date.now() >= deadline) throw err;
      await delay(200);
    } finally {
      socket.destroy();
    }
  }
  return `postgresql://postgres:${password}@${address}/postgres`;
}
