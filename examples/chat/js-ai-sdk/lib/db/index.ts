import knex, { type Knex } from "knex";
import type {
  Cart,
  CartItem,
  Collection,
  Customer,
  Menu,
  Order,
  Page,
  Product,
  StoredCart,
} from "lib/commerce/types";
import {
  COLLECTIONS,
  CUSTOMERS,
  MENUS,
  ORDERS,
  PAGES,
  PAYMENTS,
  PRODUCTS,
  type MenuHandle,
  type Payment,
  type ProductRow,
} from "./data";
import { NodeSqliteClient } from "./sqlite-client";

const globalForDb = globalThis as typeof globalThis & {
  __acmeKnex?: Knex;
  __acmeDbReady?: Promise<void>;
  __acmeNextLineId?: number;
};

function getKnex(): Knex {
  if (!globalForDb.__acmeKnex) {
    globalForDb.__acmeKnex = knex({
      client: NodeSqliteClient as unknown as string,
      connection: {
        filename: ":memory:",
      },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 },
    });
  }
  return globalForDb.__acmeKnex;
}

async function createTableIfMissing(
  db: Knex,
  tableName: string,
  build: (table: Knex.CreateTableBuilder) => void,
): Promise<void> {
  if (!(await db.schema.hasTable(tableName))) {
    await db.schema.createTable(tableName, build);
  }
}

async function seedDatabase(db: Knex): Promise<void> {
  await createTableIfMissing(db, "products", (t) => {
    t.string("id").primary();
    t.string("handle").notNullable().unique();
    t.string("title").notNullable();
    t.text("description").notNullable();
    t.decimal("price").notNullable();
    t.integer("best_selling_rank").notNullable();
    t.string("created_at").notNullable();
    t.text("tags_json").notNullable();
    t.text("payload_json").notNullable();
  });

  await createTableIfMissing(db, "collections", (t) => {
    t.string("handle").primary();
    t.text("payload_json").notNullable();
  });

  await createTableIfMissing(db, "collection_products", (t) => {
    t.string("collection_handle").notNullable();
    t.string("product_id").notNullable();
    t.primary(["collection_handle", "product_id"]);
  });

  await createTableIfMissing(db, "menu_items", (t) => {
    t.increments("id").primary();
    t.string("menu_handle").notNullable();
    t.integer("sort_order").notNullable();
    t.string("title").notNullable();
    t.string("path").notNullable();
  });

  await createTableIfMissing(db, "pages", (t) => {
    t.string("handle").primary();
    t.text("payload_json").notNullable();
  });

  await createTableIfMissing(db, "customers", (t) => {
    t.string("id").primary();
    t.text("payload_json").notNullable();
  });

  await createTableIfMissing(db, "orders", (t) => {
    t.string("id").primary();
    t.string("customer_id").notNullable();
    t.string("created_at").notNullable();
    t.text("payload_json").notNullable();
  });

  await createTableIfMissing(db, "payments", (t) => {
    t.string("order_id").primary();
    t.string("charge_id").notNullable();
    t.string("brand").notNullable();
    t.string("last4").notNullable();
  });

  await createTableIfMissing(db, "carts", (t) => {
    t.string("id").primary();
  });

  await createTableIfMissing(db, "cart_lines", (t) => {
    t.string("id").primary();
    t.string("cart_id").notNullable();
    t.string("merchandise_id").notNullable();
    t.integer("quantity").notNullable();
    t.text("payload_json").notNullable();
  });

  const existing = await db("products").count<{ cnt: number }>("id as cnt").first();
  if ((existing?.cnt ?? 0) > 0) return;

  for (const p of PRODUCTS) {
    const { collections, bestSellingRank, createdAt, ...productPayload } = p;
    await db("products").insert({
      id: p.id,
      handle: p.handle,
      title: p.title,
      description: p.description,
      price: Number.parseFloat(p.priceRange.minVariantPrice.amount),
      best_selling_rank: bestSellingRank,
      created_at: createdAt,
      tags_json: JSON.stringify(p.tags),
      payload_json: JSON.stringify(productPayload),
    });
    for (const c of collections) {
      await db("collection_products").insert({
        collection_handle: c,
        product_id: p.id,
      });
    }
  }

  for (const c of COLLECTIONS) {
    await db("collections").insert({
      handle: c.handle,
      payload_json: JSON.stringify(c),
    });
  }

  for (const [menuHandle, items] of Object.entries(MENUS)) {
    for (let i = 0; i < items.length; i++) {
      await db("menu_items").insert({
        menu_handle: menuHandle,
        sort_order: i,
        title: items[i]!.title,
        path: items[i]!.path,
      });
    }
  }

  for (const p of PAGES) {
    await db("pages").insert({
      handle: p.handle,
      payload_json: JSON.stringify(p),
    });
  }

  for (const c of CUSTOMERS) {
    await db("customers").insert({
      id: c.id,
      payload_json: JSON.stringify(c),
    });
  }

  for (const o of ORDERS) {
    await db("orders").insert({
      id: o.id,
      customer_id: o.customerId,
      created_at: o.createdAt,
      payload_json: JSON.stringify(o),
    });
  }

  for (const pay of PAYMENTS) {
    await db("payments").insert({
      order_id: pay.orderId,
      charge_id: pay.chargeId,
      brand: pay.brand,
      last4: pay.last4,
    });
  }
}

async function ensureDb(): Promise<Knex> {
  const db = getKnex();
  if (!globalForDb.__acmeDbReady) {
    globalForDb.__acmeDbReady = seedDatabase(db);
  }
  await globalForDb.__acmeDbReady;
  return db;
}

function applyProductOrdering(
  q: Knex.QueryBuilder,
  sortKey?: string,
  reverse?: boolean,
): Knex.QueryBuilder {
  const dir = reverse ? "desc" : "asc";
  switch (sortKey) {
    case "PRICE":
      return q.orderBy("price", dir);
    case "CREATED_AT":
      return q.orderBy("created_at", dir);
    case "BEST_SELLING":
      return q.orderBy("best_selling_rank", dir);
    default:
      return reverse ? q.orderBy("id", "desc") : q.orderBy("id", "asc");
  }
}

function findVariant(merchandiseId: string) {
  for (const product of PRODUCTS) {
    const variant = product.variants.find((v) => v.id === merchandiseId);
    if (variant) return { product, variant };
  }
  return undefined;
}

function buildLine(merchandiseId: string, quantity: number): CartItem | undefined {
  const match = findVariant(merchandiseId);
  if (!match) return undefined;
  const { product, variant } = match;
  const lineNum = (globalForDb.__acmeNextLineId ?? 0) + 1;
  globalForDb.__acmeNextLineId = lineNum;
  return {
    id: `line_${lineNum}`,
    quantity,
    cost: {
      totalAmount: {
        amount: (Number.parseFloat(variant.price.amount) * quantity).toFixed(2),
        currencyCode: variant.price.currencyCode,
      },
    },
    merchandise: {
      id: variant.id,
      title: variant.title,
      selectedOptions: variant.selectedOptions,
      product: {
        id: product.id,
        handle: product.handle,
        title: product.title,
        featuredImage: product.featuredImage,
      },
    },
  };
}

function computeCart(id: string, lines: CartItem[]): StoredCart {
  const subtotal = lines.reduce(
    (sum, line) => sum + Number.parseFloat(line.cost.totalAmount.amount),
    0,
  );
  const money = (amount: number) => ({
    amount: amount.toFixed(2),
    currencyCode: "USD",
  });
  return {
    id,
    checkoutUrl: "/checkout",
    cost: {
      subtotalAmount: money(subtotal),
      totalAmount: money(subtotal),
      totalTaxAmount: money(0),
    },
    lines,
    totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
  };
}

export async function selectProducts(
  options: { search?: string; sortKey?: string; reverse?: boolean } = {},
): Promise<Product[]> {
  const db = await ensureDb();
  const term = options.search?.toLowerCase().trim();
  let query = db("products").select("payload_json");
  if (term) {
    const like = `%${term}%`;
    query = query.where(function () {
      this.whereRaw("LOWER(title) LIKE ?", [like])
        .orWhereRaw("LOWER(description) LIKE ?", [like])
        .orWhereRaw("LOWER(tags_json) LIKE ?", [like]);
    });
  }
  query = applyProductOrdering(query, options.sortKey, options.reverse);
  const rows = (await query) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Product);
}

export async function selectProductsByCollection(
  collectionHandle: string,
  options: { sortKey?: string; reverse?: boolean } = {},
): Promise<Product[]> {
  const db = await ensureDb();
  let query = db("products as p")
    .join("collection_products as cp", "cp.product_id", "p.id")
    .where("cp.collection_handle", collectionHandle)
    .select("p.payload_json");
  query = applyProductOrdering(query, options.sortKey, options.reverse);
  const rows = (await query) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Product);
}

export async function selectProduct(handle: string): Promise<Product | undefined> {
  const db = await ensureDb();
  const row = (await db("products")
    .where("handle", handle)
    .select("payload_json")
    .first()) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as Product) : undefined;
}

export async function selectRecommendations(productId: string): Promise<Product[]> {
  const db = await ensureDb();
  const related = (await db("products as p")
    .join("collection_products as cp_other", "cp_other.product_id", "p.id")
    .join("collection_products as cp_self", "cp_self.collection_handle", "cp_other.collection_handle")
    .where("cp_self.product_id", productId)
    .andWhereNot("cp_self.collection_handle", "like", "hidden%")
    .andWhereNot("p.id", productId)
    .distinct("p.id", "p.payload_json")
    .limit(4)) as Array<{ id: string; payload_json: string }>;

  if (related.length >= 4) {
    return related.map((r) => JSON.parse(r.payload_json) as Product);
  }

  const excludedIds = [productId, ...related.map((r) => r.id)];
  const fallback = (await db("products as p")
    .whereNotIn("p.id", excludedIds)
    .select("p.id", "p.payload_json")
    .limit(4 - related.length)) as Array<{ id: string; payload_json: string }>;

  return [...related, ...fallback].slice(0, 4).map((r) => JSON.parse(r.payload_json) as Product);
}

export async function selectCollections(): Promise<Collection[]> {
  const db = await ensureDb();
  const rows = (await db("collections").select("payload_json")) as Array<{
    payload_json: string;
  }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Collection);
}

export async function selectCollection(
  handle: string,
): Promise<Collection | undefined> {
  const db = await ensureDb();
  const row = (await db("collections")
    .where("handle", handle)
    .select("payload_json")
    .first()) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as Collection) : undefined;
}

export async function selectMenu(handle: MenuHandle): Promise<Menu[]> {
  const db = await ensureDb();
  return (await db("menu_items")
    .where("menu_handle", handle)
    .orderBy("sort_order", "asc")
    .select("title", "path")) as Menu[];
}

export async function selectPage(handle: string): Promise<Page | undefined> {
  const db = await ensureDb();
  const row = (await db("pages")
    .where("handle", handle)
    .select("payload_json")
    .first()) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as Page) : undefined;
}

export async function selectPages(): Promise<Page[]> {
  const db = await ensureDb();
  const rows = (await db("pages").select("payload_json")) as Array<{
    payload_json: string;
  }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Page);
}

export async function selectCustomer(id: string): Promise<Customer | undefined> {
  const db = await ensureDb();
  const row = (await db("customers")
    .where("id", id)
    .select("payload_json")
    .first()) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as Customer) : undefined;
}

export async function selectOrder(
  customerId: string,
  orderId: string,
): Promise<Order | undefined> {
  const db = await ensureDb();
  const row = (await db("orders")
    .where({ customer_id: customerId, id: orderId })
    .select("payload_json")
    .first()) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as Order) : undefined;
}

// Orders placed before the June 2026 payments launch have no row in `payments`,
// which triggers the cell's real tool failure (`refundOrder` on order 1029).
export async function selectPayment(orderId: string): Promise<Payment> {
  const db = await ensureDb();
  const row = (await db("payments")
    .where("order_id", orderId)
    .select("order_id", "charge_id", "brand", "last4")
    .first()) as
    | { order_id: string; charge_id: string; brand: string; last4: string }
    | undefined;
  if (!row) {
    throw new Error(
      `Order ${orderId} predates the payments launch and has no charge to refund`,
    );
  }
  return {
    orderId: row.order_id,
    chargeId: row.charge_id,
    brand: row.brand,
    last4: row.last4,
  };
}

export async function selectOrders(
  customerId: string,
  limit: number = 10,
): Promise<Order[]> {
  const db = await ensureDb();
  const rows = (await db("orders")
    .where("customer_id", customerId)
    .orderBy("created_at", "desc")
    .limit(limit)
    .select("payload_json")) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as Order);
}

async function ensureCartRow(db: Knex, cartId: string): Promise<void> {
  const row = await db("carts").where("id", cartId).first();
  if (!row) {
    await db("carts").insert({ id: cartId });
  }
}

async function readCartLines(db: Knex, cartId: string): Promise<CartItem[]> {
  const rows = (await db("cart_lines")
    .where("cart_id", cartId)
    .select("payload_json")) as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as CartItem);
}

export async function insertCart(): Promise<StoredCart> {
  const db = await ensureDb();
  const id = crypto.randomUUID();
  await db("carts").insert({ id });
  return computeCart(id, []);
}

export async function selectCart(id: string): Promise<Cart | undefined> {
  const db = await ensureDb();
  const cart = await db("carts").where("id", id).first();
  if (!cart) return undefined;
  return computeCart(id, await readCartLines(db, id));
}

export async function insertCartLines(
  cartId: string,
  newLines: { merchandiseId: string; quantity: number }[],
): Promise<Cart> {
  const db = await ensureDb();
  return db.transaction(async (trx) => {
    await ensureCartRow(trx, cartId);
    const existingLines = await readCartLines(trx, cartId);
    const byMerchandise = new Map<string, CartItem>(
      existingLines.map((line) => [line.merchandise.id, line]),
    );

    for (const { merchandiseId, quantity } of newLines) {
      const existing = byMerchandise.get(merchandiseId);
      const replacement = buildLine(
        merchandiseId,
        (existing?.quantity ?? 0) + quantity,
      );
      if (!replacement) continue;

      if (existing && existing.id) {
        replacement.id = existing.id;
        await trx("cart_lines")
          .where({ id: existing.id, cart_id: cartId })
          .update({
            quantity: replacement.quantity,
            payload_json: JSON.stringify(replacement),
          });
      } else if (replacement.id) {
        await trx("cart_lines").insert({
          id: replacement.id,
          cart_id: cartId,
          merchandise_id: merchandiseId,
          quantity: replacement.quantity,
          payload_json: JSON.stringify(replacement),
        });
      }
      byMerchandise.set(merchandiseId, replacement);
    }

    return computeCart(cartId, await readCartLines(trx, cartId));
  });
}

export async function updateCartLines(
  cartId: string,
  updates: { id: string; merchandiseId: string; quantity: number }[],
): Promise<Cart> {
  const db = await ensureDb();
  return db.transaction(async (trx) => {
    await ensureCartRow(trx, cartId);

    for (const { id, merchandiseId, quantity } of updates) {
      const replacement = buildLine(merchandiseId, quantity);
      if (!replacement) continue;
      replacement.id = id;
      await trx("cart_lines")
        .where({ id, cart_id: cartId })
        .update({
          quantity: replacement.quantity,
          payload_json: JSON.stringify(replacement),
        });
    }

    return computeCart(cartId, await readCartLines(trx, cartId));
  });
}

export async function deleteCartLines(
  cartId: string,
  lineIds: string[],
): Promise<Cart> {
  const db = await ensureDb();
  await ensureCartRow(db, cartId);
  if (lineIds.length > 0) {
    await db("cart_lines")
      .where("cart_id", cartId)
      .whereIn("id", lineIds)
      .del();
  }
  return computeCart(cartId, await readCartLines(db, cartId));
}

export type { ProductRow };
