import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Orvono,
  OrvonoApiError,
  OrvonoSyncError,
  type PageRequest,
  type Tables,
} from "../src/index.ts";

/**
 * A client on an API that holds ids in memory: `held` is what Orvono holds
 * for each resource, by its name in a route, and `sent` every request made.
 */
function clientOn(held: { [path: string]: string[] }): {
  orvono: Orvono;
  held: { [path: string]: string[] };
  sent: string[];
} {
  const sent: string[] = [];
  globalThis.fetch = async (url, init) => {
    const [path = "", action = ""] = String(url).split("/v1/")[1]?.split("/") ?? [];
    sent.push(`${path}/${action}`);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const ids = (held[path] ??= []);
    const taken = (accepted: number) =>
      Response.json({ data: { accepted }, error: null }, { status: 202 });
    const refused = (status: number, message: string) =>
      Response.json({ data: null, error: { message, status } }, { status });
    if (path === "store") {
      return action === "update" && init?.method === "PUT"
        ? taken(1)
        : refused(404, "No such route");
    }
    switch (action) {
      case "ids":
        return Response.json({ data: ids, error: null });
      case "bulk_upsert": {
        const rows: { id?: string; collection_id?: string; product_id?: string }[] =
          body.rows;
        for (const row of rows) {
          const id = row.id ?? `${row.collection_id}:${row.product_id}`;
          if (!ids.includes(id)) ids.push(id);
        }
        return taken(rows.length);
      }
      case "bulk_delete":
        if (init?.method !== "DELETE") return refused(405, "Method not allowed");
        held[path] = ids.filter((id) => !body.ids.includes(id));
        return taken(body.ids.length);
      default:
        return refused(404, "No such route");
    }
  };
  const orvono = new Orvono({
    apiKey: "orv_test",
    baseUrl: "https://orvono.test",
  });
  return { orvono, held, sent };
}

/** The least a product may be. */
const product = (id: string): Tables["products"]["write"] => ({
  id,
  inventory_tracking: "none",
});

/** The least an order may be. */
const order = (id: string): Tables["orders"]["write"] => ({
  id,
  created_at: "2026-12-01T10:00:00Z",
  status: "paid",
  currency: "ISK",
  total_price: 0,
  line_items: [],
});

/** The least a discount may be. */
const discount = (id: string): Tables["discounts"]["write"] => ({
  id,
  created_at: "2026-12-01T10:00:00Z",
  method: "code",
  status: "active",
  value_type: "percentage",
  codes_count: 0,
});

/** The ids `from` to `to`, `to` not among them, as text. */
function idsBetween(from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => String(from + index));
}

test("a sync pages through the store, sends every row and deletes what is gone", async () => {
  const { orvono, held } = clientOn({ products: ["old", "0", "1"] });
  const store = idsBetween(0, 1200).map(product);
  const asked: PageRequest[] = [];

  const result = await orvono.sync({
    products: (request) => {
      asked.push(request);
      return store.slice(request.offset, request.offset + request.limit);
    },
  });

  assert.deepEqual(result, {
    data: { products: { upserted: 1200, deleted: 1 } },
    error: null,
  });
  assert.deepEqual(asked, [
    { limit: 500, page: 0, offset: 0, afterId: null },
    { limit: 500, page: 1, offset: 500, afterId: "499" },
    { limit: 500, page: 2, offset: 1000, afterId: "999" },
    { limit: 500, page: 3, offset: 1200, afterId: "1199" },
  ]);
  assert.equal(held.products?.length, 1200);
  assert.ok(!held.products?.includes("old"));
});

test("a resource with no function is not touched", async () => {
  const { orvono, held, sent } = clientOn({ customers: ["c1"], orders: ["o1"] });

  const result = await orvono.sync({
    orders: ({ page }) => (page === 0 ? [order("o1"), order("o2")] : []),
  });

  assert.deepEqual(result, {
    data: { orders: { upserted: 2, deleted: 0 } },
    error: null,
  });
  assert.deepEqual(held.customers, ["c1"]);
  assert.ok(sent.every((route) => route.startsWith("orders/")));
});

test("the resources are synced in the Shopify connector's order, whatever order they are given in", async () => {
  const { orvono, sent } = clientOn({});
  const noRows = () => [];

  await orvono.sync({
    orders: noRows,
    discountCodes: noRows,
    discounts: noRows,
    customers: noRows,
    collectionProducts: noRows,
    collections: noRows,
    productVariants: noRows,
    products: noRows,
  });

  assert.deepEqual(sent, [
    "products/ids",
    "product_variants/ids",
    "collections/ids",
    "collection_products/ids",
    "customers/ids",
    "discounts/ids",
    "discount_codes/ids",
    "orders/ids",
  ]);
});

test("the store itself is sent first, as an update, when a function is given for it", async () => {
  const { orvono, sent } = clientOn({});

  const result = await orvono.sync({
    products: ({ page }) => (page === 0 ? [product("p1")] : []),
    store: async () => ({ currency: "ISK", timezone: "Atlantic/Reykjavik" }),
  });

  assert.deepEqual(result, {
    data: {
    store: { updated: 1 },
    products: { upserted: 1, deleted: 0 },
  },
    error: null,
  });
  assert.equal(sent[0], "store/update");
});

test("the store is not touched when no function is given for it", async () => {
  const { orvono, sent } = clientOn({});

  await orvono.sync({ products: () => [] });

  assert.ok(!sent.includes("store/update"));
});

test("a function may answer a promise, and page by afterId", async () => {
  const { orvono } = clientOn({});
  const store = idsBetween(100, 104).map(discount);

  const result = await orvono.sync(
    {
      discounts: async ({ afterId, limit }) =>
        store.filter((row) => afterId == null || row.id > afterId).slice(0, limit),
    },
    { pageSize: 3 }
  );

  assert.deepEqual(result, {
    data: { discounts: { upserted: 4, deleted: 0 } },
    error: null,
  });
});

test("a collection's product is known by its pair", async () => {
  const { orvono, held } = clientOn({ collection_products: ["c1:p1", "c1:p2"] });

  const result = await orvono.sync({
    collectionProducts: ({ page }) =>
      page === 0 ? [{ collection_id: "c1", product_id: "p1" }] : [],
  });

  assert.deepEqual(result, {
    data: { collectionProducts: { upserted: 1, deleted: 1 } },
    error: null,
  });
  assert.deepEqual(held.collection_products, ["c1:p1"]);
});

test("a store that gave no rows deletes nothing", async () => {
  const { orvono, held, sent } = clientOn({ customers: ["1", "2", "3"] });

  const { data, error } = await orvono.sync({ customers: () => [] });

  assert.ok(error instanceof OrvonoSyncError);
  assert.equal(error.resource, "customers");
  assert.deepEqual(data, { customers: { upserted: 0, deleted: 0 } });
  assert.deepEqual(held.customers, ["1", "2", "3"]);
  assert.ok(!sent.includes("customers/bulk_delete"));
});

test("more than a fifth and more than 50 rows are not deleted unless the caller says so", async () => {
  const { orvono, held } = clientOn({ customers: idsBetween(0, 200) });
  const store = idsBetween(0, 100).map((id) => ({ id }));
  const fetchCustomers = ({ offset, limit }: PageRequest) =>
    store.slice(offset, offset + limit);

  const refused = await orvono.sync({ customers: fetchCustomers });
  assert.ok(refused.error instanceof OrvonoSyncError);
  assert.match(
    refused.error.message,
    /100 of the 200 Orvono holds would be deleted/
  );
  // What it sent before it refused the delete stays sent.
  assert.deepEqual(refused.data, { customers: { upserted: 100, deleted: 0 } });
  assert.equal(held.customers?.length, 200);

  const result = await orvono.sync(
    { customers: fetchCustomers },
    { maxDeleteShare: 1 }
  );
  assert.deepEqual(result, {
    data: { customers: { upserted: 100, deleted: 100 } },
    error: null,
  });
  assert.equal(held.customers?.length, 100);
});

test("an option that cannot be is thrown before anything is sent", async () => {
  const { orvono, held, sent } = clientOn({ customers: idsBetween(0, 200) });
  const fetchCustomers = ({ page }: PageRequest) => (page === 0 ? [{ id: "0" }] : []);

  // What `Number()` of a variable that is not set gives: no share is more than it, so every delete would pass.
  await assert.rejects(
    orvono.sync({ customers: fetchCustomers }, { maxDeleteShare: NaN }),
    /maxDeleteShare/
  );
  await assert.rejects(
    orvono.sync({ customers: fetchCustomers }, { maxDeleteShare: 20 }),
    TypeError
  );
  await assert.rejects(
    orvono.sync({ customers: fetchCustomers }, { pageSize: 0 }),
    /pageSize/
  );
  await assert.rejects(
    orvono.sync({ customers: fetchCustomers }, { pageSize: 2.5 }),
    TypeError
  );

  assert.equal(held.customers?.length, 200);
  assert.deepEqual(sent, []);
});

test("a small store may lose most of its rows", async () => {
  const { orvono } = clientOn({ products: ["1", "2", "3", "4"] });

  const result = await orvono.sync({
    products: ({ page }) => (page === 0 ? [product("1")] : []),
  });

  assert.deepEqual(result, {
    data: { products: { upserted: 1, deleted: 3 } },
    error: null,
  });
});

test("delete: false only sends", async () => {
  const { orvono, held, sent } = clientOn({ products: ["old"] });

  const result = await orvono.sync(
    { products: ({ page }) => (page === 0 ? [product("new")] : []) },
    { delete: false }
  );

  assert.deepEqual(result, {
    data: { products: { upserted: 1, deleted: 0 } },
    error: null,
  });
  assert.deepEqual(held.products, ["old", "new"]);
  assert.ok(!sent.includes("products/bulk_delete"));
});

test("a function that answers the same rows again is an error, not a loop", async () => {
  const { orvono } = clientOn({});
  const everything = idsBetween(0, 600).map(product);

  const { error } = await orvono.sync({ products: () => everything });

  assert.ok(error instanceof OrvonoSyncError);
  assert.match(error.message, /page 1 carried only rows that were sent already/);
});

test("a short page followed by more is an error, and pageSize is the way to say so", async () => {
  const store = idsBetween(0, 250).map(order);
  // The store's own data gives at most 100 rows a page, whatever is asked.
  const fetchOrders = ({ offset }: PageRequest) => store.slice(offset, offset + 100);

  const { orvono, held } = clientOn({ orders: idsBetween(0, 250) });
  const short = await orvono.sync({ orders: fetchOrders });
  assert.ok(short.error instanceof OrvonoSyncError);
  assert.match(short.error.message, /pass pageSize/);
  assert.equal(held.orders?.length, 250);

  const result = await orvono.sync({ orders: fetchOrders }, { pageSize: 100 });
  assert.deepEqual(result, {
    data: { orders: { upserted: 250, deleted: 0 } },
    error: null,
  });
});

test("a request the API refuses ends the sync, with what was written before it", async () => {
  const { orvono, held, sent } = clientOn({ products: ["old"] });
  const answering = globalThis.fetch;
  let upserts = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("products/bulk_upsert") && ++upserts === 2) {
      return Response.json(
        { data: null, error: { message: "rows.3.id: Invalid input", status: 400 } },
        { status: 400 }
      );
    }
    return answering(url, init);
  };
  const store = idsBetween(0, 1200).map(product);

  const { data, error } = await orvono.sync({
    products: ({ offset, limit }) => store.slice(offset, offset + limit),
    customers: () => [],
  });

  assert.ok(error instanceof OrvonoApiError);
  assert.equal(error.status, 400);
  // Where in everything the store gave: rows.3 is the store's row 503.
  assert.equal(error.rowOffset, 500);
  assert.deepEqual(data, { products: { upserted: 500, deleted: 0 } });
  assert.ok(held.products?.includes("old"));
  assert.ok(!sent.some((route) => route.startsWith("customers/")));
});

test("a function that throws stops the sync before anything is deleted", async () => {
  const { orvono, held, sent } = clientOn({ products: ["old"] });

  await assert.rejects(
    orvono.sync({
      products: ({ page }) => {
        if (page === 1) throw new Error("the store's database timed out");
        return idsBetween(0, 500).map(product);
      },
    }),
    /timed out/
  );
  assert.ok(held.products?.includes("old"));
  assert.ok(!sent.includes("products/bulk_delete"));
});
