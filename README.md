# @orvono/sdk

Send a custom store's customers, products and orders to Orvono from its server, and check the calls Orvono makes to its webhook.

It is for a server only. The key writes to your workspace's data: keep it out of any page, app or script a shopper can load.

```sh
npm install @orvono/sdk
```

Node 22 or later. ESM, no dependencies.

## Send data

Make a write key on the API page in Orvono, and give it to the client:

```ts
import { Orvono } from "@orvono/sdk";

const orvono = new Orvono({ apiKey: process.env.ORVONO_API_KEY });

// When something changes in the store
await orvono.customers.create({
  id: "42",
  email: "anna@example.com",
  email_marketing_consent: { state: "subscribed" },
});
await orvono.customers.update("42", { email: "anna@example.org" });
await orvono.customers.delete("42");

// A whole store: a list of any length
await orvono.products.bulkUpsert(products);

// What Orvono holds that the store no longer has
const held = await orvono.products.ids();
const gone = held.filter((id) => !storeProductIds.has(id));
await orvono.products.bulkDelete(gone);
```

The resources are `customers`, `products`, `productVariants`, `collections`, `collectionProducts`, `orders`, `discounts` and `discountCodes`, each with `create`, `update`, `delete`, `bulkUpsert`, `bulkDelete` and `ids`. A row's fields are named as the API names them.

- A `create` with an id that exists changes it, so it is safe to send twice.
- A bulk call is cut into as many requests as the API's limits ask for and sent one after another.
- A request the API asks to have again is sent again: after a 429 when `Retry-After` says, and after a 500, a 503 or no answer in 30 seconds, three times at most.

## Errors

Anything else throws an `OrvonoApiError`:

```ts
import { OrvonoApiError } from "@orvono/sdk";

try {
  await orvono.products.bulkUpsert(products);
} catch (error) {
  if (error instanceof OrvonoApiError) {
    error.status; // 400, or null when the API did not answer
    error.message; // the API's line: "products[3].inventory_tracking: is required"
    error.accepted; // the rows stored by the requests before this one
    error.rowOffset; // where in your list the refused request began: the row is products[rowOffset + 3]
  }
}
```

One wrong row refuses its whole request, and no request after it is sent.

## The webhook

If you gave Orvono a webhook address, check every call before you act on it. Pass the raw body, not one you parsed:

```ts
import { verifyWebhook } from "@orvono/sdk";

const event = await verifyWebhook({
  body: await request.text(),
  signature: request.headers.get("Orvono-Signature"),
  secret: process.env.ORVONO_WEBHOOK_SECRET,
});
```

It throws an `OrvonoWebhookError` for a call that is not Orvono's or is more than five minutes old: answer 400 and do nothing. The same `event.id` may come twice.

## Types

A row is typed as its id and any other field for now. Full types for every field are coming, generated from the API itself.
