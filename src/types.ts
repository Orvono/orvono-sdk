/**
 * What a store sends, as types.
 *
 * A stand-in. These types are to be generated from the Orvono API's OpenAPI
 * document and never written by hand (orvono-api 0011). Until that document
 * exists a row is its id and any other field, and nothing here names a field
 * the API could rename.
 */

/** One object of a resource: its id, and whatever fields the store has. */
export type Row = { id: string; [field: string]: unknown };

/** The row of each resource, by the name it has on the client. */
export type Rows = {
  customers: Row;
  products: Row;
  productVariants: Row;
  collections: Row;
  /** Its id is made by the API: `collection_id`, a colon, `product_id`. */
  collectionProducts: {
    collection_id: string;
    product_id: string;
    [field: string]: unknown;
  };
  orders: Row;
  discounts: Row;
  discountCodes: Row;
};

/** The fields an update replaces: any of a row's but its id. */
export type Fields<SomeRow> = Partial<Omit<SomeRow, "id">>;

/** A call Orvono made to the store's webhook, once its signature is checked. */
export type WebhookEvent = {
  /** The same id may come twice. */
  id: string;
  /** `customer.create`, `customer.subscribed` or `customer.unsubscribed`. */
  type: string;
  created_at: string;
  [field: string]: unknown;
};
