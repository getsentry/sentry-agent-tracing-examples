import { createRequire } from "node:module";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

const require = createRequire(import.meta.url);
const ClientSqlite3 = require("knex/lib/dialects/sqlite3") as new (
  config: unknown,
) => Record<string, unknown>;
const sqliteModule = process.getBuiltinModule("node:sqlite") as
  | { DatabaseSync: typeof DatabaseSync }
  | undefined;
if (!sqliteModule) {
  throw new Error("Built-in node:sqlite module requires Node.js >= 24");
}
const NodeDatabaseSync = sqliteModule.DatabaseSync;

interface KnexQueryObj {
  sql: string;
  bindings?: unknown[];
  method?: string;
  returning?: unknown;
  response?: unknown;
  context?: { lastID: number; changes: number };
}

function formatBindings(bindings: unknown[] = []): SQLInputValue[] {
  return bindings.map((b) => {
    if (b === undefined || b === null) return null;
    if (b instanceof Date) return b.valueOf();
    if (typeof b === "boolean") return b ? 1 : 0;
    if (typeof b === "string" || typeof b === "number" || b instanceof Uint8Array) {
      return b;
    }
    return String(b);
  });
}

// Adapter letting Knex run against Node 24's built-in node:sqlite without native addons,
// so Sentry's built-in knexIntegration instruments every database query automatically.
export class NodeSqliteClient extends ClientSqlite3 {
  driverName = "sqlite3";

  _driver() {
    return { DatabaseSync: NodeDatabaseSync };
  }

  async acquireRawConnection(): Promise<DatabaseSync> {
    const settings = (this as unknown as { connectionSettings?: { filename?: string } })
      .connectionSettings;
    return new NodeDatabaseSync(settings?.filename || ":memory:");
  }

  async destroyRawConnection(connection: DatabaseSync): Promise<void> {
    connection.close();
  }

  async _query(connection: DatabaseSync, obj: KnexQueryObj): Promise<KnexQueryObj> {
    if (!obj.sql) throw new Error("The query is empty");
    const stmt = connection.prepare(obj.sql);
    const bindings = formatBindings(obj.bindings);

    if (stmt.columns().length > 0) {
      const rows = stmt.all(...bindings);
      obj.response = rows.map((row) => ({ ...row }));
      return obj;
    }

    const result = stmt.run(...bindings);
    obj.response = result;
    obj.context = {
      lastID: Number(result.lastInsertRowid),
      changes: Number(result.changes),
    };
    return obj;
  }
}
