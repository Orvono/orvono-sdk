/**
 * What a store sends and what it reads, as types.
 *
 * - Every type of a table is `@orvono/schema`'s, under the schema's own
 *   names: a table is named as the API names it, `product_variants` and not
 *   `productVariants`. No field of a table is named here. The rows of the
 *   reads that are no table are: a campaign, a recipient, an email event and
 *   an attributed order's `attribution`.
 * - `Tables[<table>]["write"]` is one object as a store sends it, with what
 *   Orvono fills in free to leave out. The client takes it as it is.
 * - `ReadRows[<table>]` is the row a read answers.
 * - Only the types are used. Nothing of the schema runs in the package.
 */
import type { Tables } from "@orvono/schema";
import type { ResourceKey, TableOf } from "./resources.ts";

export type { Tables };

/**
 * The row a read answers of each table: the schema's
 * `Tables[<table>]["read"]` without `workspace_id`, which no read answers
 * because a key reads one workspace. Every other field is there, with null
 * where Orvono holds none.
 */
export type ReadRows = {
  [Table in TableOf<ResourceKey> | "stores"]: Omit<
    Tables[Table]["read"],
    "workspace_id"
  >;
};

/**
 * An order a campaign or an automation won, as `attributedOrders.get()`
 * answers it: the whole order, as `orders.get()` answers one, and what won it.
 */
export type AttributedOrder = ReadRows["orders"] & {
  attribution: OrderAttribution;
};

/**
 * The campaign or automation Orvono counts an order's revenue for: the
 * `attribution` of an `AttributedOrder`.
 *
 * - No filter can name it: it is an object.
 */
export type OrderAttribution = {
  entity_type: "campaign" | "automation";
  /** The campaign's or the automation's id. A campaign's is its `campaign_id` of `campaigns.get()`. */
  entity_id: string;
  /** What it is called in Orvono. Null when it was deleted since. */
  entity_name: string | null;
  /** What the message that won the order was sent as. */
  channel: "email" | "sms";
  /** What of the message won the order: an email's open or click, or an SMS sent or delivered. */
  type: "open" | "click" | "sent" | "delivery";
};

/** The workspace's store, as a read answers it. */
export type StoreRow = ReadRows["stores"];

/** An email campaign the workspace has sent, as `campaigns.get()` answers it. */
export type Campaign = {
  campaign_id: string;
  name: string;
  /** When it was sent: an ISO timestamp. */
  sent_at: string;
};

/** One email of a campaign and who it went to, as `recipients.get()` answers it. */
export type Recipient = {
  /** The email sent. An `EmailEvent` names it. */
  email_id: string;
  /** The `id` of the customer it was sent to. */
  customer_id: string;
  /** The address it was sent to. */
  email: string;
  /** When it was sent: an ISO timestamp. */
  sent_at: string;
};

/** An open, a click or an unsubscribe of a campaign email, as `emailEvents.get()` answers it. */
export type EmailEvent = {
  event_id: string;
  /** The email it happened to: the `email_id` of a `Recipient`. */
  email_id: string;
  type: "open" | "click" | "unsubscribe";
  /** When it happened: an ISO timestamp. */
  timestamp: string;
};

/** The fields an update replaces: any of a row's but its id. */
export type Fields<SomeRow> = Partial<Omit<SomeRow, "id">>;

/**
 * The fields of the workspace's store an update replaces: its `name`,
 * `email`, `phone`, `url`, `currency`, `timezone`, `money_format` and
 * `address` among them.
 */
export type StoreFields = Fields<Tables["stores"]["write"]>;
