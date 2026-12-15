import assert from "node:assert/strict";
import test from "node:test";
import { listBooks } from "../src/books.ts";

test("an offset selects a page and keeps the full book count", () => {
  const page = listBooks({ offset: 1, limit: 2 });
  assert.equal(page.total, 5);
  assert.deepEqual(page.items.map(book => book.title), ["Kindred", "Piranesi"]);
});
