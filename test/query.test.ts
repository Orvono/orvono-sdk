import assert from "node:assert/strict";
import { test } from "node:test";
import { Orvono, OrvonoApiError } from "../src/index.ts";

/** A client whose requests go to `answers`, one each, with their URLs kept in `sent`. */
function clientWith(answers: (() => Response)[]): {
  orvono: Orvono;
  sent: URL[];
} {
  const sent: URL[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init?.body, null);
    sent.push(new URL(String(url)));
    const answer = answers[sent.length - 1];
    if (answer == null) throw new Error("no answer in time");
    return answer();
  };
  const orvono = new Orvono({
    apiKey: "orv_test",
    baseUrl: "https://orvono.test/",
    maxRetries: 0,
  });
  return { orvono, sent };
}

function json(status: number, body: unknown): () => Response {
  return () => new Response(JSON.stringify(body), { status });
}

/** A page of a read, as the API answers one. */
const page = (
  data: unknown[],
  hasMore = false,
  nextCursor: string | null = null,
) => ({ data, error: null, hasMore, nextCursor });

const noRows = json(200, page([]));

/** The filters of a request, as the API reads them: `[column, expression]`. */
const filtersOf = (url: URL | undefined): [string, string][] => [
  ...(url?.searchParams ?? []),
];

test("a get with no filter asks for the resource's rows, and answers the page", async () => {
  const rows = [{ id: "1", first_name: "Anna" }];
  const { orvono, sent } = clientWith([json(200, page(rows, true, "1"))]);

  const answer = await orvono.customers.get();

  assert.deepEqual(answer, {
    data: rows,
    error: null,
    hasMore: true,
    nextCursor: "1",
  });
  assert.equal(sent[0]?.href, "https://orvono.test/api/v1/customers/get");
});

test("a filter is sent as its column, its operator and its value", async () => {
  const { orvono, sent } = clientWith([noRows, noRows]);

  await orvono.customers.get().eq("first_name", "Eythor");
  await orvono.orders
    .get()
    .neq("status", "cancelled")
    .gt("total_price", 50)
    .gte("created_at", "2026-12-01T00:00:00.000Z")
    .lt("total_price", 200)
    .lte("total_tax", 24.5)
    .eq("test", false)
    .is("test", true)
    .is("order_number", null)
    .like("order_number", "A-%")
    .ilike("order_number", "*b*");

  assert.equal(
    sent[0]?.href,
    "https://orvono.test/api/v1/customers/get?first_name=eq.Eythor",
  );
  assert.equal(sent[1]?.pathname, "/api/v1/orders/get");
  assert.deepEqual(filtersOf(sent[1]), [
    ["status", "neq.cancelled"],
    ["total_price", "gt.50"],
    ["created_at", "gte.2026-12-01T00:00:00.000Z"],
    ["total_price", "lt.200"],
    ["total_tax", "lte.24.5"],
    ["test", "eq.false"],
    ["test", "is.true"],
    ["order_number", "is.null"],
    ["order_number", "like.A-%"],
    ["order_number", "ilike.*b*"],
  ]);
});

test("a value reaches the API as it was given, whatever is in it", async () => {
  const { orvono, sent } = clientWith([noRows]);

  await orvono.customers.get().eq("email", "a+b&c=d@example.com");

  assert.deepEqual(filtersOf(sent[0]), [["email", "eq.a+b&c=d@example.com"]]);
});

test("a list is sent in brackets, with every text in quotes", async () => {
  const { orvono, sent } = clientWith([noRows, noRows]);

  await orvono.customers.get().in("last_name", ["Jónsdóttir", 'a,"b"\\', ""]);
  await orvono.productVariants.get().in("price", [10, 12.5]);

  assert.deepEqual(filtersOf(sent[0]), [
    ["last_name", 'in.("Jónsdóttir","a,\\"b\\"\\\\","")'],
  ]);
  assert.deepEqual(filtersOf(sent[1]), [["price", "in.(10,12.5)"]]);
});

test("not sends the filter it turns around", async () => {
  const { orvono, sent } = clientWith([noRows]);

  await orvono.orders
    .get()
    .not("status", "in", ["cancelled", "refunded"])
    .not("order_number", "is", null)
    .not("total_price", "gte", 100)
    .not("order_number", "like", "TEST-%");

  assert.deepEqual(filtersOf(sent[0]), [
    ["status", 'not.in.("cancelled","refunded")'],
    ["order_number", "not.is.null"],
    ["total_price", "not.gte.100"],
    ["order_number", "not.like.TEST-%"],
  ]);
});

test("a limit and a cursor are sent with the filters, the last of each", async () => {
  const { orvono, sent } = clientWith([noRows]);

  await orvono.products
    .get()
    .limit(10)
    .eq("visible", true)
    .cursor("p1")
    .limit(50)
    .cursor("p2");

  assert.deepEqual(filtersOf(sent[0]), [
    ["limit", "50"],
    ["visible", "eq.true"],
    ["cursor", "p2"],
  ]);
});

test("nothing is sent until a query is awaited, and each await sends one request", async () => {
  const { orvono, sent } = clientWith([
    json(200, page([{ id: "1" }], true, "1")),
    json(200, page([{ id: "2" }])),
  ]);

  const query = orvono.collections.get().eq("visible", true).limit(1);
  assert.equal(sent.length, 0);

  const pageOne = await query;
  assert.equal(pageOne.hasMore, true);
  assert.equal(pageOne.nextCursor, "1");
  const pageTwo = await query.cursor(pageOne.nextCursor ?? "");

  assert.deepEqual(pageTwo, {
    data: [{ id: "2" }],
    error: null,
    hasMore: false,
    nextCursor: null,
  });
  assert.equal(sent[0]?.search, "?visible=eq.true&limit=1");
  assert.equal(sent[1]?.search, "?visible=eq.true&limit=1&cursor=1");
});

test("campaigns, their recipients and email events are read by their own routes", async () => {
  const campaign = {
    campaign_id: "c0ffee00-0000-4000-8000-000000000001",
    name: "Jólatilboð",
    sent_at: "2026-12-01T10:00:00.000Z",
  };
  const event = {
    event_id: "e1",
    email_id: "m1",
    type: "open",
    timestamp: "2026-12-01T10:05:00.000Z",
  };
  // What the API names as where a page of events stops: not a timestamp.
  const eventsCursor = "eyJ0aW1lc3RhbXAiOiIyMDI2LTEyLTAxVDEwOjA1OjAwLjAwMFoifQ";
  const { orvono, sent } = clientWith([
    json(200, page([campaign])),
    noRows,
    json(200, page([event], false, eventsCursor)),
    noRows,
    noRows,
  ]);

  assert.deepEqual((await orvono.campaigns.get()).data, [campaign]);
  await orvono.recipients.get(campaign.campaign_id).limit(5000);
  const events = await orvono.emailEvents.get({
    since: "2026-12-01T00:00:00.000Z",
  });
  await orvono.emailEvents.get();
  // The next run reads on from the cursor, which is sent as `cursor` and not as `since`.
  await orvono.emailEvents.get().cursor(events.nextCursor ?? "");

  // The last page of events still names where the next read begins.
  assert.equal(events.hasMore, false);
  assert.equal(events.nextCursor, eventsCursor);
  assert.equal(events.data?.[0]?.type, "open");
  assert.deepEqual(
    sent.map((url) => url.pathname.split("/v1/")[1] + url.search),
    [
      "campaigns/get",
      `recipients/get?campaign_id=${campaign.campaign_id}&limit=5000`,
      "email_events/get?since=2026-12-01T00%3A00%3A00.000Z",
      "email_events/get",
      `email_events/get?cursor=${eventsCursor}`,
    ],
  );
});

test("a page that says nothing of where it stops is read as the last", async () => {
  const { orvono } = clientWith([json(200, { data: [{ id: "1" }], error: null })]);

  assert.deepEqual(await orvono.discounts.get(), {
    data: [{ id: "1" }],
    error: null,
    hasMore: false,
    nextCursor: null,
  });
});

test("a refused filter answers the API's line, and the error carries no value of it", async () => {
  const { orvono } = clientWith([
    json(400, {
      data: null,
      error: { message: "Unknown filter parameter: nickname", status: 400 },
    }),
  ]);

  const { data, error, hasMore, nextCursor } = await orvono.customers
    .get()
    .eq("email", "anna@example.com");

  assert.ok(error instanceof OrvonoApiError);
  assert.equal(error.status, 400);
  assert.equal(error.route, "customers/get");
  assert.equal(error.message, "Unknown filter parameter: nickname");
  assert.ok(!JSON.stringify({ ...error, json: error }).includes("anna"));
  assert.deepEqual({ data, hasMore, nextCursor }, {
    data: null,
    hasMore: false,
    nextCursor: null,
  });
});

test("an answer is narrowed by its error", async () => {
  const { orvono } = clientWith([
    json(200, page([{ id: "1" }])),
  ]);

  const { data, error } = await orvono.customers.get();
  // @ts-expect-error the rows may be null until the error is checked
  data.length;
  if (error) throw error;

  assert.equal(data.length, 1);
});

test("the orders a message won are read by their own route, with the filters of an order", async () => {
  const attribution = {
    entity_type: "campaign",
    entity_id: "c0ffee00-0000-4000-8000-000000000001",
    entity_name: "Jólatilboð",
    channel: "email",
    type: "click",
  };
  const { orvono, sent } = clientWith([
    json(200, page([{ id: "1", total_price: 4900, attribution }], true, "1")),
    json(200, page([{ id: "1" }])),
  ]);

  const won = await orvono.attributedOrders
    .get()
    .gte("created_at", "2026-12-01T00:00:00.000Z")
    .eq("status", "paid")
    .limit(1);
  if (won.error) throw won.error;
  const orders = await orvono.orders.get();
  if (orders.error) throw orders.error;

  assert.equal(sent[0]?.pathname, "/api/v1/attributed_orders/get");
  assert.deepEqual(filtersOf(sent[0]), [
    ["created_at", "gte.2026-12-01T00:00:00.000Z"],
    ["status", "eq.paid"],
    ["limit", "1"],
  ]);
  assert.equal(won.data[0]?.attribution.entity_name, "Jólatilboð");
  assert.equal(won.data[0]?.total_price, 4900);
  assert.equal(won.nextCursor, "1");
  // @ts-expect-error an object is not filtered by
  orvono.attributedOrders.get().eq("attribution", "campaign");
  // @ts-expect-error only an attributed order says what won it
  orders.data[0]?.attribution;
});

test("a store get answers the store, or null when there is none", async () => {
  const store = { id: "s1", name: "Lampabúðin", currency: "ISK" };
  const { orvono, sent } = clientWith([
    json(200, page([store])),
    noRows,
  ]);

  assert.deepEqual(await orvono.store.get(), { data: store, error: null });
  assert.deepEqual(await orvono.store.get(), { data: null, error: null });
  assert.equal(sent[0]?.href, "https://orvono.test/api/v1/store/get");
});

test("a store get that is refused answers the error", async () => {
  const { orvono } = clientWith([
    json(401, {
      data: null,
      error: { message: "Unknown or revoked API key", status: 401 },
    }),
  ]);

  const { data, error } = await orvono.store.get();

  assert.equal(data, null);
  assert.equal(error?.status, 401);
  assert.equal(error?.route, "store/get");
});

test("the compiler refuses a filter the API would", () => {
  const { orvono } = clientWith([]);
  const customers = orvono.customers.get();
  const orders = orvono.orders.get();

  // @ts-expect-error not a column of a customer
  customers.eq("nickname", "Anna");
  // @ts-expect-error the workspace is not in a row
  customers.eq("workspace_id", "w1");
  // @ts-expect-error a column that holds an object
  customers.eq("default_address", "Laugavegur 1");
  // @ts-expect-error a number for a text
  customers.eq("first_name", 1);
  // @ts-expect-error null is asked for with `is`
  customers.eq("first_name", null);
  // @ts-expect-error not one of the statuses
  orders.eq("status", "lost");
  // @ts-expect-error a status has no order
  orders.gt("status", "paid");
  // @ts-expect-error a pattern is for a text
  orders.like("total_price", "1%");
  // @ts-expect-error a true or false is not listed
  orders.in("test", [true]);
  // @ts-expect-error only a true or false column is true
  orders.is("total_price", true);
  // @ts-expect-error a list for `in`
  orders.not("status", "in", "cancelled");
});
