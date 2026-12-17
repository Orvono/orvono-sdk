/**
 * The API's resources, by the name each has on the client.
 *
 * - `path` is its name in a route, and the name of its table in
 *   `@orvono/schema`: `Tables[path]` is its types.
 * - `bulkLimit` is the most rows the API takes in one bulk request. A bulk
 *   call here is cut to it, so a request is never refused for its length.
 *
 * The API's own list is `functions/orvono-api/apiResources.ts` in
 * ai-dashboard-ui. This one is to come from the OpenAPI document with the
 * types (orvono-api 0011).
 */
export const RESOURCES = {
  customers: { path: "customers", bulkLimit: 2000 },
  products: { path: "products", bulkLimit: 500 },
  productVariants: { path: "product_variants", bulkLimit: 2000 },
  collections: { path: "collections", bulkLimit: 500 },
  collectionProducts: { path: "collection_products", bulkLimit: 10000 },
  orders: { path: "orders", bulkLimit: 500 },
  discounts: { path: "discounts", bulkLimit: 500 },
  discountCodes: { path: "discount_codes", bulkLimit: 5000 },
} as const;

export type ResourceKey = keyof typeof RESOURCES;

/** The table of a resource: `TableOf<"productVariants">` is `"product_variants"`. */
export type TableOf<Key extends ResourceKey> = (typeof RESOURCES)[Key]["path"];
