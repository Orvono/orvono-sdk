# @orvono/sdk

The official SDK for [Orvono](https://orvono.com). The Orvono API from a server, with types: send a custom store's customers, products and orders to Orvono, read them back, and read the campaigns Orvono sent and what came of them.

It is for a server only. The key writes to your workspace's data: keep it out of any page, app or script a shopper can load.

```sh
npm install @orvono/sdk
```

Node 22 or later. ESM. Its one dependency is `@orvono/schema`, which the types of a row come from: only its types are used, and nothing of it runs.

## Start

1. First, make a key on the API page in Orvono

2. Create an .env file and store the API key in it, never write a key into code or a log.:
```
ORVONO_API_KEY=your-api-key
```

3. Then you can create a Orvono client like this:
```ts
import { Orvono } from "@orvono/sdk";

// The key is read from the ORVONO_API_KEY environment variable.
const orvono = new Orvono();

const written = await orvono.customers.create({
  id: "42",
  email: "anna@example.com",
});
if (written.error != null) throw written.error;

const { data, error } = await orvono.customers.get().eq("first_name", "Anna");
if (error != null) throw error;
const annas = data;
```

- The client calls `https://app.orvono.com` by default. If you need to make it call a different address, you can pass it in the constructor `new Orvono({ baseUrl: "http://localhost:3000" })`. No environment variable sets it, so a client made without `baseUrl` always calls the public address.
- **No call throws for what the API did.** Every call answers an `error`: null when it worked, and otherwise an object whose `message` says what to change. Check it after every call: see [Errors](#errors).
- Every example below uses this `orvono`.

What each call answers:

| Call | Answers |
| --- | --- |
| `get()` | `{ data, error, hasMore, nextCursor }`, where `data` is one page of rows |
| `create`, `update`, `delete`, `bulkUpsert`, `bulkDelete`, `store.update` | `{ error, accepted }`, where `accepted` is the rows the API took |
| `ids()` | `{ data, error }`, where `data` is every id Orvono holds for the resource |
| `store.get()` | `{ data, error }`, where `data` is the store |
| `sync()` | `{ data, error }`, where `data` is what it wrote for each resource |

- With an `error`, `data` is null, but for `sync`, whose `data` is what it wrote before it stopped. Checking `error` first tells the compiler `data` is there.
- A row's fields are named as the API names them, `first_name`. What the client itself names is in camelCase, `hasMore`.

Everything the client has:

| On the client | What it is | Its calls |
| --- | --- | --- |
| `customers`, `products`, `productVariants`, `collections`, `collectionProducts`, `orders`, `discounts`, `discountCodes` | The store's data | `get`, `create`, `update`, `delete`, `bulkUpsert`, `bulkDelete`, `ids` |
| `store` | The store itself: its name, currency, address | `get`, `update` |
| `campaigns`, `recipients`, `emailEvents` | The emails Orvono sent and what came of them | `get` |
| `attributedOrders` | The orders a campaign or an automation won | `get` |
| `sync()` | Every row of the store, sent in one call | |

- The API has no call that is not here. If something is missing from this page, it cannot be done through the API.
- Writing is for a custom store. A workspace whose store is synced from Shopify can read with `get` and `ids`, and every write is refused with a 409.

### What a row needs

A row's fields are named as the API names them, and its type says which there are: `Tables["orders"]["write"]` is an order as you send it. A type names a table as the API and `@orvono/schema` do, and only the client's own properties are in camel case. The least each needs:

| On the client | Table | Required |
| --- | --- | --- |
| `customers` | `customers` | `id` |
| `products` | `products` | `id`, `inventory_tracking` (`"none"`, `"product"` or `"variant"`) |
| `productVariants` | `product_variants` | `id`, `product_id`, `tracks_inventory` |
| `collections` | `collections` | `id` |
| `collectionProducts` | `collection_products` | `collection_id`, `product_id` |
| `orders` | `orders` | `id`, `created_at`, `status`, `currency`, `total_price`, `line_items` |
| a line of an order | | `id`, `description`, `quantity`, `subtotal_price` |
| `discounts` | `discounts` | `id`, `created_at`, `method`, `status`, `value_type`, `codes_count` |
| `discountCodes` | `discount_codes` | `id`, `discount_id`, `code` |

- An id is text, your own, and not blank: `String(row.id)`.
- A timestamp is ISO 8601 with a zone: `"2026-12-15T10:00:00Z"`, or `date.toISOString()`.
- An amount is a number in the order's currency, not text: `49.9`.
- A phone is a full international number: `"+3546123456"`.
- A row refers to another by its id: a variant's `product_id` is the `id` you sent the product with.
- A consent's `state` is `"subscribed"`, `"pending"`, `"not_subscribed"` or `"unsubscribed"`. Orvono sends marketing only to `"subscribed"`. Someone who never agreed is `"not_subscribed"`; `"unsubscribed"` is someone who agreed once and took it back.
- An order's `total_price` is what the order is worth now, with refunds taken off: a fully refunded order has `total_price: 0`, and `total_refunded` holds what was paid back.
- A variant's `compare_at_price` is the price before a mark-down. Send null when the variant is not on sale.

The rest is in `node_modules/@orvono/schema/README.md`: what each field you leave out becomes, the formats, and the objects a row holds, an address or a line of an order.

### A product's price and stock

A product has no price of its own: its price and SKU are its variants'. A product with no options still sends one variant, and the product's own id is a fine id for it.

Stock is counted in one place, and the product's `inventory_tracking` says which. Send the count there and nowhere else:

| `inventory_tracking` | The product's `inventory_quantity` | Each variant |
| --- | --- | --- |
| `"variant"` | null or left out | `tracks_inventory: true` and its own `inventory_quantity` |
| `"product"` | the one count for the whole product | `tracks_inventory: false`, no `inventory_quantity` |
| `"none"` | null or left out | `tracks_inventory: false`, no `inventory_quantity` |

If your store keeps one count for each product, use `"product"`. Use `"variant"` when each option, a size or a colour, has a count of its own.

```ts
// A product with no options: the count on the product, the price on its one variant
await orvono.products.create({
  id: "7",
  title: "Linen shirt",
  inventory_tracking: "product",
  inventory_quantity: 12,
});
await orvono.productVariants.create({
  id: "7",
  product_id: "7",
  price: 59,
  tracks_inventory: false,
});
```

- A product sent with an `inventory_quantity` and an `inventory_tracking` other than `"product"` is refused with a 400 that names `inventory_quantity`. Sending the same count on the product and on its variant is the usual cause. The types do not catch it: the API does.
- The `total_inventory` you read back on a product comes from that one place: the sum of the counts of its variants that keep one for `"variant"`, the product's own count for `"product"`, and null for `"none"`. The two are never added.
- A field left out keeps the value Orvono holds. If a count was sent in the other place before, send `inventory_quantity: null` there once to clear it.

## Send one change

For what should reach Orvono at once, a paid order for example, call the API when it happens:

```ts
const { error, accepted } = await orvono.customers.create({
  id: "42",
  email: "anna@example.com",
  email_marketing_consent: { state: "subscribed" },
});
if (error) throw error; // error.message names the field that is wrong
// accepted: 1

await orvono.customers.update("42", { email: "anna@example.org" });
await orvono.customers.delete("42");

// Lists of any length
await orvono.products.bulkUpsert(products);
await orvono.products.bulkDelete(ids);
```

Every one of these answers `{ error, accepted }`. `accepted` is the rows the API took, and is a number also when there is an `error`: 0, or for a bulk call the rows stored before the request that was refused. No row is answered back: read it with `get().eq("id", id)` if you need it as Orvono holds it.

`ids()` answers every id Orvono holds for the resource:

```ts
const { data: heldIds, error } = await orvono.products.ids();
```

The store itself has two calls, since a workspace has one store and it is made in Orvono:

```ts
await orvono.store.update({ currency: "EUR", email: "hello@example.com" });
const { data: store } = await orvono.store.get(); // null when there is no store yet
```

Its fields are `name`, `email`, `phone`, `url`, `currency`, `timezone`, `money_format` and `address`. `currency` has to be an ISO 4217 code: every price is read in it.

- A `create` with an id that exists changes it, so it is safe to send twice.
- A field left out of a `create` or a `bulkUpsert` keeps the value Orvono holds, unless the field has a default. To clear a field, send null.
- An `update` replaces the fields it is given and touches no other. It never makes a row: an id Orvono holds no row for is refused with a 404.
- A bulk call is cut into as many requests as the API's limits ask for and sent one after another.
- Send an id once in a bulk call: two rows with the same id in one request are refused with a 400 that names the second.
- A request the API asks to have again is sent again: after a 429 when `Retry-After` says, and after a 500, a 503, a 504 or no answer in 60 seconds, three times at most. [How long a call may take](#how-long-a-call-may-take) says how to change that.

## Read what Orvono holds

`get` reads a resource's rows. Add filters to it and await it:

```ts
const { data, error } = await orvono.customers.get().eq("first_name", "Eythor");
if (error) throw error;
// data: the customers named Eythor

const orders = await orvono.orders
  .get()
  .gte("created_at", "2026-12-01T00:00:00.000Z")
  .gte("total_price", 50)
  .lt("total_price", 200)
  .not("status", "in", ["cancelled", "refunded"]);
```

**A `get` answers one page, not every row**: 1000 rows at most, or what `.limit()` says, up to 5000. `hasMore` says whether there are more, and nothing else does: `data` is cut off with no error.

```ts
const { data, error, hasMore, nextCursor } = await orvono.customers
  .get()
  .limit(100);
// data: the first 100 customers
// hasMore: true when there are more than these
// nextCursor: what `.cursor()` takes to read the next page
```

To read every row, ask for the next page until there is none:

```ts
const query = orvono.orders.get().eq("status", "paid").limit(5000);
const orders: ReadRows["orders"][] = [];

for (;;) {
  const { data, error, hasMore, nextCursor } = await query;
  if (error) throw error;
  orders.push(...data);
  if (!hasMore || nextCursor == null) break;
  query.cursor(nextCursor);
}
```

The filters:

| Filter | The rows where the column |
| --- | --- |
| `.eq(column, value)`, `.neq(column, value)` | is the value, or is another |
| `.gt`, `.gte`, `.lt`, `.lte` | is more or less than a number, or after or before a timestamp |
| `.in(column, values)` | is one of a list. An empty list is refused |
| `.is(column, null)` | is null. A true or false column also takes `true` and `false` |
| `.like(column, pattern)`, `.ilike(column, pattern)` | matches a pattern, where `%` is any text. `ilike` reads upper and lower case as the same |
| `.not(column, operator, value)` | is left out by that filter: `.not("email", "is", null)` |

- Every filter has to hold. Two on one column are both asked for.
- A filter names a column that holds a text, a number, a timestamp or a true or false, and not one that holds an object or a list, a customer's `default_address` for example.
- A row with null in a column is answered for no filter of that column but an `is`.
- Rows come in the order of their ids. There is no other order to ask for, and no way to ask for only some columns.
- `.limit(n)` is the rows of one page, 1 to 5000 and 1000 when left out. A larger page is fewer requests, and reads are limited: see [Errors](#errors).
- Nothing is sent until a query is awaited, and each `await` sends one request. `.cursor()` changes the query it is called on, so awaiting it again reads the next page with the same filters.
- A row is as Orvono holds it: every field, with null where it has none, and `source`, which says whether the row came through the API (`custom`) or from Shopify. Its type is `ReadRows["customers"]`.

## Read campaigns and what came of them

These four are read only, and are there for any workspace, whatever its store is synced from. Each `get` answers a page as above, with `hasMore` and `nextCursor`. Only `attributedOrders` takes filters.

```ts
// The email campaigns that were sent, the newest first
const { data: campaigns, error } = await orvono.campaigns.get();
if (error) throw error;
// [{ campaign_id, name, sent_at }]

// Who one campaign was sent to, a row for each email
for (const campaign of campaigns) {
  const recipients = await orvono.recipients
    .get(campaign.campaign_id)
    .limit(5000);
  // recipients.data: [{ email_id, customer_id, email, sent_at }]
}

// The opens, clicks and unsubscribes of campaign emails, the oldest first
const events = await orvono.emailEvents.get({
  since: "2026-12-01T00:00:00.000Z",
});
// events.data: [{ event_id, email_id, type: "open" | "click" | "unsubscribe", timestamp }]

// The orders a campaign or an automation won, the newest first, each the whole order and what won it
const won = await orvono.attributedOrders
  .get()
  .gte("created_at", "2026-12-01T00:00:00.000Z");
// won.data: [{ id, total_price, …, attribution: { entity_type, entity_id, entity_name, channel, type } }]
```

- They join by id: an event's `email_id` is a recipient's, and a recipient's `customer_id` is the `id` of a customer.
- Only a campaign that has been sent is answered, and no SMS campaign. An automation's emails are in none of the three.
- Opens and clicks made by a mail scanner are left out.
- Recipients and events can be 15 minutes old.
- `attributedOrders` answers only the orders Orvono counts for a campaign or an automation. An order nothing won is not in it, and neither is a test order nor one paid after its campaign stopped counting revenue, so the `total_price` of its rows adds up to the revenue Orvono's own pages show.
- An attributed order is the whole order, as `orders.get()` answers it, with its `attribution`: `entity_type` is `"campaign"` or `"automation"`, `entity_id` its id (a campaign's is its `campaign_id`), `entity_name` what it is called (null when it was deleted since), `channel` is `"email"` or `"sms"`, and `type` what of the message won the order: `"open"`, `"click"`, `"sent"` or `"delivery"`.
- `attributedOrders.get()` takes the filters of `orders.get()`, on the order's own columns and not on `attribution`. An order is in it some minutes after it is paid, not at once.

To keep up with events, read from where the read before ended. Every page of events names it as its `nextCursor`, the last one too: keep it, and give it to `.cursor()` in the next run.

```ts
// From the start. `get({ since })` begins a first run at a timestamp instead
const events = orvono.emailEvents.get();
let cursor = await loadCursor(); // undefined on the first run

for (;;) {
  if (cursor != null) events.cursor(cursor);
  const { data, error, hasMore, nextCursor } = await events;
  if (error) throw error;
  await saveEvents(data); // keyed by event_id
  cursor = nextCursor ?? cursor;
  if (!hasMore) break;
}

await storeCursor(cursor);
```

- A `nextCursor` is to be given back as it came, to `.cursor()`. It is not a timestamp, and `since` does not take one. With a cursor, `since` is not read.
- **An event can be answered twice**: a run begins a little before the one before it ended, for events that arrive late. Store each by its `event_id`, so that the second writes over the first.

## Sync a whole store

We recommend sending each change as it happens, as described above, and running a sync every night as well, to put right any change that was dropped or not applied.

You choose which resources to sync by giving a function for each. A function reads one page of the resource from your database and answers its rows in Orvono's format.

```ts
import { Orvono } from "@orvono/sdk";

const orvono = new Orvono();

const { data, error } = await orvono.sync({
  products: async ({ limit, afterId }) => {
    const rows = await db.products.findMany({
      take: limit,
      where: afterId == null ? {} : { id: { gt: Number(afterId) } },
      orderBy: { id: "asc" },
    });
    return rows.map((row) => ({
      id: String(row.id),
      title: row.name,
      inventory_tracking: "none",
    }));
  },
  customers: fetchCustomers,
  orders: fetchOrders,
});
if (error) throw error;
// data: { products: { upserted: 1204, deleted: 3 }, customers: { … }, orders: { … } }
```

`sync` asks for page after page until one is empty, sends each, and then deletes from Orvono what the store no longer has. Run it once to load the store, and again whenever you want the two sides put right, every night for example.

- A function is called with `{ limit, page, offset, afterId }`. `afterId` is the id of the last row of the page before, as you sent it, and null on the first page. Answer the rows in the same order every time, by id for example.
- **Page by `afterId` where your data can.** With `offset` or `page`, a row your store deletes while the sync runs moves every row after it up one, so the first row of the next page is never answered, and `sync` deletes it from Orvono although your store still has it. The next sync sends it again. Paging by `afterId` cannot skip a row.
- Answer at most `limit` rows. Fewer means there are no more. If your data gives fewer rows a page than `limit`, pass `{ pageSize: 100 }` as the second argument.
- A resource you give no function for is not touched. The resources are synced one after the other, in this order: `products`, `productVariants`, `collections`, `collectionProducts`, `customers`, `discounts`, `discountCodes`, `orders`.
- `store` is the store itself, and its function takes nothing and answers its fields: `store: () => ({ currency: "ISK", timezone: "Atlantic/Reykjavik" })`. It is sent first. Leave it out if you would rather keep the store's details in Orvono: the same fields can be changed in the workspace's details there, and a sync that sends them overwrites what a person changed.
- **`sync` deletes.** What Orvono holds and a function did not answer is deleted, so a function has to answer every row of its resource, not only the new ones. `{ delete: false }` only sends.
- Nothing is deleted if a function throws, if it gave no rows at all, or if more than a fifth of what Orvono holds (and more than 50 rows) would go. For the last two the `error` is an `OrvonoSyncError`, since that is what a function gone wrong looks like. `{ maxDeleteShare: 1 }` lets it delete, and a share between 0 and 1 sets another limit.
- The first resource that fails ends the sync. `error` says why, and `data` what was written before it, the resource it stopped at last. What was written stays written: run it again once the cause is fixed.
- An error your own function throws is not caught: it is thrown on from `sync`. So is a `TypeError` for an option that cannot be, a `pageSize` of 0 or a `maxDeleteShare` that is not a number, before anything is sent.

## Errors

No call throws for what the API or the network did. A request the API did not store, or a read it did not answer, is the `error` of the call's answer, an `OrvonoApiError`:

```ts
const { error, accepted } = await orvono.products.bulkUpsert(products);

if (error) {
  error.message; // the API's line, see below
  error.status; // 400, or null when the API did not answer
  error.route; // "products/bulk_upsert"
  error.rowOffset; // where in your list the refused request began
  error.retryAfterSeconds; // for a 429: the seconds the API asks to wait
  accepted; // the rows stored by the requests before the refused one
}
```

- `error` is null when the call worked. It is an `Error`, so `throw error` works where you would rather throw.
- What throws is what is wrong in your own code and not at the API: `new Orvono()` without a key or with an option that cannot be, a `maxRetries` that is not a number for example; `sync` with such an option; a function of your own that `sync` calls; and a row that cannot be written as JSON, one that holds a `BigInt` or itself.

For a wrong row the message names every field of it that is wrong, a line each, and never a value:

```
rows.3.id: Invalid input: expected string, received number
rows.3.inventory_tracking: Invalid option: expected one of "none"|"product"|"variant"
```

`rows.3` is the fourth row of the request that was refused: `products[error.rowOffset + 3]` of the list you gave. Only the first wrong row of a request is named: put it right and send again to learn of the next. One wrong row refuses its whole request, and no request after it is sent, so the rows from `error.rowOffset` on are not stored.

| `status` | What happened | What to do |
| --- | --- | --- |
| 400 | A row, a field or a filter is wrong | Change what the message names. It is not sent again |
| 401 | The key is unknown or revoked | Set `ORVONO_API_KEY` to a key of the workspace |
| 404 | An `update` named an id Orvono holds no row for | Send the row with `create`, which makes it |
| 409 | The store is synced from Shopify, or the workspace has no store yet | Only `get` and `ids` work for a Shopify store: change the data in Shopify. Or save the store's details in Orvono first |
| 413 | One row is over 4 MB | Send a smaller row |
| 429 | Too many requests | A wait of two minutes or less was already made and the request sent again. A longer one, the limit of a day, is answered at once: stop, and start again after `retryAfterSeconds` |
| 500, 502, 503, 504 | Orvono could not answer | A 500, a 503 and a 504 were already sent again three times. A 502 is not sent again: Orvono could not store the write, and the same request would fare no better at once. Send it again later. The message never says the cause. It ends with a line `Reference: <id>`: if the error stays, send that id to Orvono |
| `null` | No answer in 60 seconds, three times over. Or an answer that began and did not arrive whole in that time, which is not sent again | Send it again later |

- A `get` and an `ids` count toward 60 requests a minute and 2000 a day for the workspace, all its keys together. Read large tables with `.limit(5000)` to use fewer. A `sync` makes one `ids` for each resource it is given a function for.
- A write counts toward 1000 requests a minute.

### How long a call may take

A call waits for the API and sends a request again on its own, which suits a script and not a page a shopper is waiting on. As a client is made, a `get` that meets the limit of a minute sleeps 60 seconds before it is sent again, three times at most, and a request the API does not answer is given up on after 60 seconds, four times over.

```ts
// For a call made while a shopper waits: answer in seconds, or answer the error
const orvono = new Orvono({
  timeoutMs: 5_000, // how long one request may take. 60 seconds when left out
  maxRetries: 1, // how many times a request is sent again. 3 when left out
  maxRetryAfterSeconds: 0, // the longest wait a 429 may ask for and be waited out. 120 when left out
});
```

- `maxRetryAfterSeconds: 0` answers every 429 at once, with the wait it asked for as `error.retryAfterSeconds`.
- A `timeoutMs` under the 45 seconds the API itself waits for a write to be stored can give up on a large `bulkUpsert` that is then stored all the same. Sending it again is safe: the same row is stored twice as once.
- Make one client for a nightly `sync`, with nothing set, and another for calls a shopper waits on.

## Types

A row's fields and their types are `@orvono/schema`'s, the schema the API checks a row with, so your editor names a missing or a misspelled field before the API does.

```ts
import type { ReadRows, Tables } from "@orvono/sdk";

// What you send
const product: Tables["products"]["write"] = {
  id: "1",
  title: "Lamp",
  inventory_tracking: "none",
};

// What you read
function nameOf(customer: ReadRows["customers"]): string {
  return `${customer.first_name ?? ""} ${customer.last_name ?? ""}`.trim();
}
```

- `Tables` is `@orvono/schema`'s own, by the names the tables have there and in the API: `Tables["product_variants"]["write"]` is a variant as you send it, to `orvono.productVariants`. Import it from either package: it is the same type.
- `ReadRows` is what you read, by the same names: `ReadRows["product_variants"]`. It is the schema's `Tables["product_variants"]["read"]` without `workspace_id`, which no read answers.
- `AttributedOrder` is a row of `attributedOrders.get()`: `ReadRows["orders"]` with its `attribution`, an `OrderAttribution`.
- `Fields<Tables["orders"]["write"]>` is what an `update` takes, and `StoreFields` what the store's does. `Campaign`, `Recipient` and `EmailEvent` are the rows of the three reads.
- `ReadAnswer<Row>` is what a `get` answers, `WriteAnswer` what a write does, and `Answer<Data>` what `ids()` and `store.get()` do.
- A field the API fills in may be left out: a product needs only its `id` and `inventory_tracking`, and an address only the parts it has.
- The types are for your editor and compiler. The package checks no row: the API does.
