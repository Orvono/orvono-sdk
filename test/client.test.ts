import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mock, test } from "node:test";
import {
  Orvono,
  OrvonoApiError,
  type OrvonoOptions,
  type Tables,
} from "../src/index.ts";

type Sent = { url: string; method: string; headers: Headers; body: string };

/** The runtime's own fetch, for the test that needs a real answer: every other replaces it. */
const realFetch = globalThis.fetch;

/** A client whose requests go to `answers`, one each, and are kept in `sent`. */
function clientWith(
  answers: (() => Response)[],
  options: OrvonoOptions = {}
): { orvono: Orvono; sent: Sent[] } {
  const sent: Sent[] = [];
  globalThis.fetch = async (url, init) => {
    sent.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    const answer = answers[sent.length - 1];
    if (answer == null) throw new Error("no answer in time");
    return answer();
  };
  const orvono = new Orvono({
    apiKey: "orv_test",
    baseUrl: "https://orvono.test/",
    ...options,
  });
  return { orvono, sent };
}

function json(
  status: number,
  body: unknown,
  headers?: { [name: string]: string }
): () => Response {
  return () => new Response(JSON.stringify(body), { status, headers });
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

/** Lets a promise that waits on timers finish, without the waiting. */
async function withoutWaiting<Value>(work: () => Promise<Value>): Promise<Value> {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let settled = false;
    const result = work().finally(() => {
      settled = true;
    });
    result.catch(() => {});
    while (!settled) {
      await new Promise((resolve) => setImmediate(resolve));
      mock.timers.tick(60_000);
    }
    return await result;
  } finally {
    mock.timers.reset();
  }
}

test("a create sends the object under `row`, with the key", async () => {
  const { orvono, sent } = clientWith([json(202, { data: { accepted: 1 }, error: null })]);

  const answer = await orvono.productVariants.create({
    id: "v1",
    product_id: "p1",
    tracks_inventory: false,
    price: 10,
  });

  assert.deepEqual(answer, { error: null, accepted: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "https://orvono.test/api/v1/product_variants/create");
  assert.equal(sent[0]?.method, "POST");
  assert.equal(sent[0]?.headers.get("authorization"), "Bearer orv_test");
  assert.equal(sent[0]?.headers.get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(sent[0]?.body ?? ""), {
    row: {
      id: "v1",
      product_id: "p1",
      tracks_inventory: false,
      price: 10,
    },
  });
});

test("an update, a delete and ids use the API's methods and bodies", async () => {
  const { orvono, sent } = clientWith([
    json(202, { data: { accepted: 1 }, error: null }),
    json(202, { data: { accepted: 1 }, error: null }),
    json(200, { data: ["1", "2"], error: null }),
  ]);

  await orvono.customers.update("42", { email: null });
  await orvono.customers.delete("42");
  const ids = await orvono.customers.ids();

  assert.deepEqual(
    sent.map((request) => [request.method, request.url.split("/v1/")[1]]),
    [
      ["PUT", "customers/update"],
      ["DELETE", "customers/delete"],
      ["GET", "customers/ids"],
    ]
  );
  assert.deepEqual(JSON.parse(sent[0]?.body ?? ""), {
    id: "42",
    fields: { email: null },
  });
  assert.deepEqual(JSON.parse(sent[1]?.body ?? ""), { id: "42" });
  assert.equal(sent[2]?.body, "");
  assert.deepEqual(ids, { data: ["1", "2"], error: null });
});

test("a store update sends its fields, and no id", async () => {
  const { orvono, sent } = clientWith([json(202, { data: { accepted: 1 }, error: null })]);

  const answer = await orvono.store.update({ currency: "ISK" });

  assert.deepEqual(answer, { error: null, accepted: 1 });
  assert.equal(sent[0]?.url, "https://orvono.test/api/v1/store/update");
  assert.equal(sent[0]?.method, "PUT");
  assert.deepEqual(JSON.parse(sent[0]?.body ?? ""), {
    fields: { currency: "ISK" },
  });
});

test("a bulk upsert is cut to the resource's row limit", async () => {
  const { orvono, sent } = clientWith([
    json(202, { data: { accepted: 500 }, error: null }),
    json(202, { data: { accepted: 500 }, error: null }),
    json(202, { data: { accepted: 200 }, error: null }),
  ]);
  const products = Array.from({ length: 1200 }, (_, index) =>
    product(String(index))
  );

  const answer = await orvono.products.bulkUpsert(products);

  assert.deepEqual(answer, { error: null, accepted: 1200 });
  assert.deepEqual(
    sent.map((request) => [request.method, JSON.parse(request.body).rows.length]),
    [
      ["POST", 500],
      ["POST", 500],
      ["POST", 200],
    ]
  );
  assert.equal(JSON.parse(sent[2]?.body ?? "").rows[0].id, "1000");
});

test("a bulk upsert is cut to 4 MB a request", async () => {
  const { orvono, sent } = clientWith(
    Array.from({ length: 9 }, () => json(202, { data: { accepted: 1 }, error: null }))
  );
  // Two bytes a character: the limit is in bytes, not in characters.
  const orders = Array.from({ length: 9 }, (_, index) => ({
    ...order(String(index)),
    order_number: "é".repeat(500_000),
  }));

  await orvono.orders.bulkUpsert(orders);

  assert.deepEqual(
    sent.map((request) => JSON.parse(request.body).rows.length),
    [3, 3, 3]
  );
  for (const request of sent) {
    assert.ok(new TextEncoder().encode(request.body).length <= 4_000_000);
  }
});

test("a bulk delete sends its ids, and an empty list sends nothing", async () => {
  const { orvono, sent } = clientWith([json(202, { data: { accepted: 2 }, error: null })]);

  assert.deepEqual(await orvono.discountCodes.bulkDelete(["a", "b"]), {
    error: null,
    accepted: 2,
  });
  assert.deepEqual(await orvono.discountCodes.bulkUpsert([]), {
    error: null,
    accepted: 0,
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "https://orvono.test/api/v1/discount_codes/bulk_delete");
  assert.equal(sent[0]?.method, "DELETE");
  assert.deepEqual(JSON.parse(sent[0]?.body ?? ""), { ids: ["a", "b"] });
});

test("a 429 is sent again after the seconds Retry-After names", async () => {
  const { orvono, sent } = clientWith([
    json(429, { data: null, error: { message: "Rate limit", status: 429 } }, { "Retry-After": "0" }),
    json(202, { data: { accepted: 1 }, error: null }),
  ]);

  assert.deepEqual(await orvono.orders.create(order("1")), {
    error: null,
    accepted: 1,
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.body, sent[0]?.body);
});

test("a 429 that asks for more than two minutes is answered at once, with the wait", async () => {
  const { orvono, sent } = clientWith([
    json(
      429,
      { data: null, error: { message: "Rate limit: at most 2000 requests per day (UTC)", status: 429 } },
      { "Retry-After": "3600" }
    ),
    json(200, { data: [], error: null, hasMore: false, nextCursor: null }),
  ]);

  const answer = await orvono.customers.get();

  assert.ok(answer.error instanceof OrvonoApiError);
  assert.equal(answer.error.status, 429);
  assert.equal(answer.error.retryAfterSeconds, 3600);
  assert.equal(
    answer.error.message,
    "Rate limit: at most 2000 requests per day (UTC)"
  );
  assert.deepEqual(
    { data: answer.data, hasMore: answer.hasMore, nextCursor: answer.nextCursor },
    { data: null, hasMore: false, nextCursor: null }
  );
  assert.equal(sent.length, 1);
});

test("a client told to wait out no 429 answers one at once, however short its wait", async () => {
  const { orvono, sent } = clientWith(
    [
      json(429, { data: null, error: { message: "Rate limit", status: 429 } }, { "Retry-After": "1" }),
      json(202, { data: { accepted: 1 }, error: null }),
    ],
    { maxRetryAfterSeconds: 0 }
  );

  const { error, accepted } = await orvono.orders.create(order("1"));

  assert.equal(error?.status, 429);
  assert.equal(error?.retryAfterSeconds, 1);
  assert.equal(accepted, 0);
  assert.equal(sent.length, 1);
});

test("a 429 that is still one after every try says how long it asked for", async () => {
  const { orvono, sent } = clientWith(
    [
      json(429, { data: null, error: { message: "Rate limit", status: 429 } }, { "Retry-After": "0" }),
      json(429, { data: null, error: { message: "Rate limit", status: 429 } }, { "Retry-After": "7" }),
    ],
    { maxRetries: 1 }
  );

  const { data, error } = await orvono.orders.ids();

  assert.equal(data, null);
  assert.equal(error?.status, 429);
  assert.equal(error?.retryAfterSeconds, 7);
  assert.equal(sent.length, 2);
});

test("a 503 and no answer are sent again, three times and no more", async () => {
  const { orvono, sent } = clientWith([
    json(503, { data: null, error: { message: "Send the same request again", status: 503 } }),
    () => {
      throw new Error("connection reset");
    },
    json(500, { data: null, error: { message: "Not available", status: 500 } }),
    json(503, { data: null, error: { message: "Send the same request again", status: 503 } }),
    json(202, { data: { accepted: 1 }, error: null }),
  ]);

  const { error, accepted } = await withoutWaiting(() =>
    orvono.orders.create(order("1"))
  );

  assert.ok(error instanceof OrvonoApiError);
  assert.equal(error.status, 503);
  assert.equal(error.route, "orders/create");
  assert.equal(error.message, "Send the same request again");
  assert.equal(accepted, 0);
  assert.equal(sent.length, 4);
});

test("a 504 is sent again, and a 502 is not", async () => {
  const { orvono, sent } = clientWith([
    () => new Response("<html>", { status: 504 }),
    json(202, { data: { accepted: 1 }, error: null }),
    json(502, { data: null, error: { message: "Failed to store", status: 502 } }),
    json(202, { data: { accepted: 1 }, error: null }),
  ]);

  const again = await withoutWaiting(() => orvono.orders.create(order("1")));
  const refused = await withoutWaiting(() => orvono.orders.create(order("2")));

  assert.deepEqual(again, { error: null, accepted: 1 });
  assert.equal(refused.error?.status, 502);
  assert.equal(refused.error?.message, "Failed to store");
  assert.equal(sent.length, 3);
});

test("an answer that stops arriving is an error with no status, and is not sent again", async () => {
  let requests = 0;
  // Answers the status and the start of a body, and never the rest.
  const server = createServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.write('{"data":[');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address != null && typeof address === "object");
  globalThis.fetch = realFetch;
  try {
    const orvono = new Orvono({
      apiKey: "orv_test",
      baseUrl: `http://127.0.0.1:${address.port}`,
      timeoutMs: 50,
    });

    const { data, error } = await orvono.customers.get();

    assert.equal(data, null);
    assert.ok(error instanceof OrvonoApiError);
    // Not the 200 its headers carried.
    assert.equal(error.status, null);
    assert.equal(error.message, "The Orvono API's answer did not arrive in time");
    assert.equal((error.cause as Error).name, "TimeoutError");
    assert.equal(requests, 1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("no answer at all is an error with no status, and the cause", async () => {
  const { orvono } = clientWith([], { maxRetries: 0 });

  const { data, error } = await orvono.orders.ids();

  assert.equal(data, null);
  assert.ok(error instanceof OrvonoApiError);
  assert.equal(error.status, null);
  assert.equal(error.message, "The Orvono API did not answer");
  assert.equal((error.cause as Error).message, "no answer in time");
});

test("an answer that is not JSON is an error, and not thrown", async () => {
  const { orvono } = clientWith([() => new Response("<html>", { status: 200 })]);

  const { data, error } = await orvono.orders.ids();

  assert.equal(data, null);
  assert.equal(error?.status, 200);
  assert.equal(error?.message, "The Orvono API's answer could not be read");
});

test("a 400 is not sent again, and says where in the list it was", async () => {
  const line =
    "rows.3.inventory_tracking: Invalid input: expected string, received undefined";
  const { orvono, sent } = clientWith([
    json(202, { data: { accepted: 500 }, error: null }),
    json(400, { data: null, error: { message: line, status: 400 } }),
    json(202, { data: { accepted: 1 }, error: null }),
  ]);
  const products = Array.from({ length: 1001 }, (_, index) =>
    product(String(index))
  );

  const { error, accepted } = await orvono.products.bulkUpsert(products);

  assert.ok(error instanceof OrvonoApiError);
  assert.equal(error.status, 400);
  assert.equal(error.message, line);
  assert.equal(error.rowOffset, 500);
  // What the request before the refused one stored.
  assert.equal(accepted, 500);
  assert.equal(sent.length, 2);
});

test("an error never carries the key", async () => {
  const { orvono } = clientWith([() => new Response("<html>", { status: 502 })]);

  const { error } = await orvono.orders.create(order("1"));

  assert.ok(error instanceof OrvonoApiError);
  assert.equal(error.message, "The Orvono API answered 502");
  assert.ok(!JSON.stringify({ ...error, json: error }).includes("orv_"));
});

test("an answer that is not the API's is an error, not no rows", async () => {
  // What the API answered before it answered `{ data, error }`.
  const { orvono } = clientWith([
    json(200, { rows: [{ id: "1" }], has_more: false, next_cursor: null }),
    json(202, { accepted: 1 }),
    json(400, { error: "id: Required" }),
  ]);

  const read = await orvono.customers.get();
  const write = await orvono.customers.create({ id: "1" });
  const refused = await orvono.customers.delete("");

  assert.equal(read.data, null);
  assert.equal(read.error?.message, "The Orvono API's answer could not be read");
  assert.equal(read.error?.status, 200);
  assert.equal(write.error?.status, 202);
  assert.equal(refused.error?.message, "The Orvono API answered 400");
});

test("an error is written to JSON with its message", async () => {
  const { orvono } = clientWith([json(400, { data: null, error: { message: "id: Required", status: 400 } })]);

  const { error } = await orvono.customers.delete("");

  assert.deepEqual(JSON.parse(JSON.stringify(error)), {
    name: "OrvonoApiError",
    message: "id: Required",
    status: 400,
    route: "customers/delete",
    rowOffset: 0,
    retryAfterSeconds: null,
  });
});

test("a client is not made without a key", () => {
  delete process.env.ORVONO_API_KEY;

  assert.throws(() => new Orvono({ apiKey: "" }), TypeError);
  assert.throws(() => new Orvono(), /ORVONO_API_KEY/);
});

test("a client is not made with an option that cannot be", () => {
  const made = (options: OrvonoOptions) => () =>
    new Orvono({ apiKey: "orv_test", ...options });

  // What `Number()` of a variable that is not set gives: it would send a request without end.
  assert.throws(made({ maxRetries: NaN }), /maxRetries/);
  assert.throws(made({ maxRetries: -1 }), TypeError);
  assert.throws(made({ maxRetries: 1.5 }), TypeError);
  assert.throws(made({ timeoutMs: 0 }), /timeoutMs/);
  assert.throws(made({ timeoutMs: NaN }), TypeError);
  assert.throws(made({ maxRetryAfterSeconds: -1 }), /maxRetryAfterSeconds/);
  assert.throws(made({ maxRetryAfterSeconds: NaN }), TypeError);
  assert.throws(made({ baseUrl: "localhost:3000" }), /baseUrl/);
  assert.throws(made({ baseUrl: "" }), TypeError);

  assert.doesNotThrow(
    made({
      baseUrl: "http://localhost:3000",
      maxRetries: 0,
      timeoutMs: 1,
      maxRetryAfterSeconds: 0,
    })
  );
});

test("a key left out is read from ORVONO_API_KEY", async () => {
  const { sent } = clientWith([json(200, { data: [], error: null }), json(200, { data: [], error: null })]);
  process.env.ORVONO_API_KEY = "orv_from_env";
  try {
    await new Orvono().orders.ids();
    await new Orvono({ apiKey: "orv_given" }).orders.ids();
  } finally {
    delete process.env.ORVONO_API_KEY;
  }

  assert.equal(sent[0]?.headers.get("authorization"), "Bearer orv_from_env");
  assert.equal(sent[1]?.headers.get("authorization"), "Bearer orv_given");
});
