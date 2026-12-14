import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Orvono, OrvonoApiError } from "../src/index.ts";

type Sent = { url: string; method: string; headers: Headers; body: string };

/** A client whose requests go to `answers`, one each, and are kept in `sent`. */
function clientWith(
  answers: (() => Response)[],
  options: { maxRetries?: number } = {}
): { orvono: Orvono; sent: Sent[] } {
  const sent: Sent[] = [];
  const orvono = new Orvono({
    apiKey: "orv_test",
    baseUrl: "https://orvono.test/api/v1/",
    ...options,
    fetch: async (url, init) => {
      sent.push({
        url: String(url),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : "",
      });
      const answer = answers[sent.length - 1];
      if (answer == null) throw new Error("no answer in time");
      return answer();
    },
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

test("a create sends the object under its singular name, with the key", async () => {
  const { orvono, sent } = clientWith([json(202, { accepted: 1 })]);

  const answer = await orvono.productVariants.create({ id: "v1", price: 10 });

  assert.deepEqual(answer, { accepted: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "https://orvono.test/api/v1/product_variants/create");
  assert.equal(sent[0]?.method, "POST");
  assert.equal(sent[0]?.headers.get("authorization"), "Bearer orv_test");
  assert.equal(sent[0]?.headers.get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(sent[0]?.body ?? ""), {
    product_variant: { id: "v1", price: 10 },
  });
});

test("an update, a delete and ids use the API's methods and bodies", async () => {
  const { orvono, sent } = clientWith([
    json(202, { accepted: 1 }),
    json(202, { accepted: 1 }),
    json(200, { ids: ["1", "2"] }),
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
  assert.deepEqual(ids, ["1", "2"]);
});

test("a bulk upsert is cut to the resource's row limit", async () => {
  const { orvono, sent } = clientWith([
    json(202, { accepted: 500 }),
    json(202, { accepted: 500 }),
    json(202, { accepted: 200 }),
  ]);
  const products = Array.from({ length: 1200 }, (_, index) => ({
    id: String(index),
  }));

  const answer = await orvono.products.bulkUpsert(products);

  assert.deepEqual(answer, { accepted: 1200 });
  assert.deepEqual(
    sent.map((request) => JSON.parse(request.body).products.length),
    [500, 500, 200]
  );
  assert.equal(JSON.parse(sent[2]?.body ?? "").products[0].id, "1000");
});

test("a bulk upsert is cut to 4 MB a request", async () => {
  const { orvono, sent } = clientWith(
    Array.from({ length: 9 }, () => json(202, { accepted: 1 }))
  );
  // Two bytes a character: the limit is in bytes, not in characters.
  const orders = Array.from({ length: 9 }, (_, index) => ({
    id: String(index),
    note: "é".repeat(500_000),
  }));

  await orvono.orders.bulkUpsert(orders);

  assert.deepEqual(
    sent.map((request) => JSON.parse(request.body).orders.length),
    [3, 3, 3]
  );
  for (const request of sent) {
    assert.ok(new TextEncoder().encode(request.body).length <= 4_000_000);
  }
});

test("a bulk delete sends its ids, and an empty list sends nothing", async () => {
  const { orvono, sent } = clientWith([json(202, { accepted: 2 })]);

  assert.deepEqual(await orvono.discountCodes.bulkDelete(["a", "b"]), {
    accepted: 2,
  });
  assert.deepEqual(await orvono.discountCodes.bulkUpsert([]), { accepted: 0 });

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "https://orvono.test/api/v1/discount_codes/bulk_delete");
  assert.deepEqual(JSON.parse(sent[0]?.body ?? ""), { ids: ["a", "b"] });
});

test("a 429 is sent again after the seconds Retry-After names", async () => {
  const { orvono, sent } = clientWith([
    json(429, { error: "Rate limit" }, { "Retry-After": "0" }),
    json(202, { accepted: 1 }),
  ]);

  assert.deepEqual(await orvono.orders.create({ id: "1" }), { accepted: 1 });
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.body, sent[0]?.body);
});

test("a 503 and no answer are sent again, three times and no more", async () => {
  const { orvono, sent } = clientWith([
    json(503, { error: "Send the same request again" }),
    () => {
      throw new Error("connection reset");
    },
    json(500, { error: "Not available" }),
    json(503, { error: "Send the same request again" }),
    json(202, { accepted: 1 }),
  ]);

  const error = await withoutWaiting(() =>
    orvono.orders.create({ id: "1" }).then(
      () => null,
      (thrown: unknown) => thrown
    )
  );

  assert.ok(error instanceof OrvonoApiError);
  assert.equal(error.status, 503);
  assert.equal(error.route, "orders/create");
  assert.equal(error.message, "Send the same request again");
  assert.equal(sent.length, 4);
});

test("no answer at all is an error with no status, and the cause", async () => {
  const { orvono } = clientWith([], { maxRetries: 0 });

  await assert.rejects(orvono.orders.ids(), (error) => {
    assert.ok(error instanceof OrvonoApiError);
    assert.equal(error.status, null);
    assert.equal((error.cause as Error).message, "no answer in time");
    return true;
  });
});

test("a 400 is not sent again, and says where in the list it was", async () => {
  const { orvono, sent } = clientWith([
    json(202, { accepted: 500 }),
    json(400, { error: "products[3].inventory_tracking: is required" }),
    json(202, { accepted: 1 }),
  ]);
  const products = Array.from({ length: 1001 }, (_, index) => ({
    id: String(index),
  }));

  await assert.rejects(orvono.products.bulkUpsert(products), (error) => {
    assert.ok(error instanceof OrvonoApiError);
    assert.equal(error.status, 400);
    assert.equal(error.message, "products[3].inventory_tracking: is required");
    assert.equal(error.accepted, 500);
    assert.equal(error.rowOffset, 500);
    return true;
  });
  assert.equal(sent.length, 2);
});

test("an error never carries the key", async () => {
  const { orvono } = clientWith([() => new Response("<html>", { status: 502 })]);

  await assert.rejects(orvono.orders.create({ id: "1" }), (error) => {
    assert.ok(error instanceof OrvonoApiError);
    assert.equal(error.message, "The Orvono API answered 502");
    assert.ok(!JSON.stringify({ ...error, m: error.message }).includes("orv_"));
    return true;
  });
});

test("a client is not made without a key", () => {
  assert.throws(() => new Orvono({ apiKey: "" }), TypeError);
});
