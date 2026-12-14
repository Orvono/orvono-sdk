/**
 * The API's resources, by the name each has on the client.
 *
 * - `path` is its name in a route, and the key a bulk call's list sits under.
 * - `singular` is the key a create's object sits under.
 * - `bulkLimit` is the most rows the API takes in one bulk request. A bulk
 *   call here is cut to it, so a request is never refused for its length.
 *
 * The API's own list is `functions/orvono-api/apiResources.ts` in
 * ai-dashboard-ui. This one is to come from the OpenAPI document with the
 * types (orvono-api 0011).
 */
export const RESOURCES = {
  customers: { path: "customers", singular: "customer", bulkLimit: 2000 },
  products: { path: "products", singular: "product", bulkLimit: 500 },
  productVariants: {
    path: "product_variants",
    singular: "product_variant",
    bulkLimit: 2000,
  },
  collections: { path: "collections", singular: "collection", bulkLimit: 500 },
  collectionProducts: {
    path: "collection_products",
    singular: "collection_product",
    bulkLimit: 10000,
  },
  orders: { path: "orders", singular: "order", bulkLimit: 500 },
  discounts: { path: "discounts", singular: "discount", bulkLimit: 500 },
  discountCodes: {
    path: "discount_codes",
    singular: "discount_code",
    bulkLimit: 5000,
  },
} as const;

export type ResourceKey = keyof typeof RESOURCES;
