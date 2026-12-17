import type { Answer, Sent, WriteAnswer } from "./answers.ts";
import { OrvonoApiError } from "./errors.ts";
import { Query, Read } from "./query.ts";
import { RESOURCES, type ResourceKey, type TableOf } from "./resources.ts";
import {
  syncStore,
  type SyncAnswer,
  type SyncFetchers,
  type SyncOptions,
} from "./sync.ts";
import type {
  AttributedOrder,
  Campaign,
  EmailEvent,
  Fields,
  ReadRows,
  Recipient,
  StoreFields,
  StoreRow,
  Tables,
} from "./types.ts";

const DEFAULT_BASE_URL = "https://app.orvono.com";

/** The path every route of the API sits under. */
const API_PATH = "/api/v1";

/** The most a body may be. The API answers 413 beyond it. */
const MAX_BODY_BYTES = 4_000_000;

/** The seconds to wait after a 429 that names none. */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

/**
 * The longest a 429 is waited out, unless the client is given another. One
 * that names more is answered at once: the limit of a day names an hour, and
 * a script that sleeps an hour looks like one that hangs. The caller is
 * answered the error and its wait.
 */
const DEFAULT_MAX_RETRY_AFTER_SECONDS = 120;

/**
 * How long one request may take, unless the client is given another. Longer
 * than the 45 seconds the API itself waits for a write to be stored: a
 * request given up on before that is sent again while the first is still
 * being stored.
 */
const DEFAULT_TIMEOUT_MS = 60_000;

export type OrvonoOptions = {
  /**
   * A key of the workspace, `orv_…`, made on the API page in Orvono. Left
   * out, it is read from the `ORVONO_API_KEY` environment variable.
   */
  apiKey?: string | undefined;
  /**
   * The origin the API is at, as `http://localhost:3000`: `/api/v1` is added
   * to it. Only for a test: the default is Orvono's.
   */
  baseUrl?: string;
  /** How many times a request is sent again after the first. 3 when left out. */
  maxRetries?: number;
  /** How long one request may take before it counts as not answered. 60 seconds when left out. */
  timeoutMs?: number;
  /**
   * The longest wait a 429 may ask for and still be waited out: 120 seconds
   * when left out. A 429 that asks for more is answered at once, with its
   * wait as the error's `retryAfterSeconds`. 0 answers every 429 at once,
   * for a call that must not sleep, one made while a shopper waits.
   */
  maxRetryAfterSeconds?: number;
};

/** What every request of one client is sent with. */
type Transport = {
  apiKey: string;
  baseUrl: string;
  maxRetries: number;
  timeoutMs: number;
  maxRetryAfterSeconds: number;
};

/**
 * The Orvono API for one workspace: the one its key opens.
 *
 *   const orvono = new Orvono(); // the key is read from ORVONO_API_KEY
 *   const { data, error } = await orvono.customers.get();
 *
 * - No call throws for what the API or the network did. Each answers an
 *   `error`, null when there was none: an `OrvonoApiError` with the API's
 *   line as its `message`, and its `status`. Making a client throws, for
 *   no key or an option that cannot be.
 * - For a server only. The key writes to the workspace's data, so it never
 *   goes into a page, an app or a script a shopper can load, and a client
 *   refuses to be made in a browser.
 * - It checks no row. The types are the compiler's, and the API answers a
 *   wrong row with a 400 that names the field.
 * - A request answered 429, 500, 503 or 504, or not answered in time, is
 *   sent again: the API stores the same row twice as once. A 429 that asks
 *   for more than `maxRetryAfterSeconds` is answered at once.
 */
export class Orvono {
  readonly customers: Resource<"customers">;
  readonly products: Resource<"products">;
  readonly productVariants: Resource<"productVariants">;
  readonly collections: Resource<"collections">;
  readonly collectionProducts: Resource<"collectionProducts">;
  readonly orders: Resource<"orders">;
  readonly discounts: Resource<"discounts">;
  readonly discountCodes: Resource<"discountCodes">;
  /** The workspace's store itself: its name, currency, address and so on. */
  readonly store: Store;
  /** The email campaigns the workspace has sent. Read only. */
  readonly campaigns: Campaigns;
  /** Who a campaign was sent to. Read only. */
  readonly recipients: Recipients;
  /** The opens, clicks and unsubscribes of campaign emails. Read only. */
  readonly emailEvents: EmailEvents;
  /** The orders a campaign or an automation won. Read only. */
  readonly attributedOrders: AttributedOrders;

  constructor(options: OrvonoOptions = {}) {
    if ("window" in globalThis && "document" in globalThis) {
      throw new Error(
        "@orvono/sdk is for a server. A write key in a browser is public",
      );
    }
    const apiKey = options.apiKey ?? globalThis.process?.env?.ORVONO_API_KEY;
    if (typeof apiKey !== "string" || apiKey === "") {
      throw new TypeError(
        "No API key: set the ORVONO_API_KEY environment variable to a key of the workspace, or pass it as `apiKey`",
      );
    }
    // An option that cannot be is refused here, where it was written: sent on,
    // a `maxRetries` that is not a number would send a request without end.
    const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(baseUrl) || !URL.canParse(baseUrl)) {
      throw new TypeError("`baseUrl` has to be the origin the API is at");
    }
    const maxRetries = options.maxRetries ?? 3;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new TypeError("`maxRetries` has to be a whole number, 0 or more");
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError(
        "`timeoutMs` has to be a number of milliseconds above 0",
      );
    }
    const maxRetryAfterSeconds =
      options.maxRetryAfterSeconds ?? DEFAULT_MAX_RETRY_AFTER_SECONDS;
    if (
      typeof maxRetryAfterSeconds !== "number" ||
      !(maxRetryAfterSeconds >= 0)
    ) {
      throw new TypeError(
        "`maxRetryAfterSeconds` has to be a number of seconds, 0 or more",
      );
    }
    const transport: Transport = {
      apiKey,
      baseUrl: baseUrl + API_PATH,
      maxRetries,
      timeoutMs,
      maxRetryAfterSeconds,
    };
    this.customers = new Resource(transport, "customers");
    this.products = new Resource(transport, "products");
    this.productVariants = new Resource(transport, "productVariants");
    this.collections = new Resource(transport, "collections");
    this.collectionProducts = new Resource(transport, "collectionProducts");
    this.orders = new Resource(transport, "orders");
    this.discounts = new Resource(transport, "discounts");
    this.discountCodes = new Resource(transport, "discountCodes");
    this.store = new Store(transport);
    this.campaigns = new Campaigns(transport);
    this.recipients = new Recipients(transport);
    this.emailEvents = new EmailEvents(transport);
    this.attributedOrders = new AttributedOrders(transport);
  }

  /**
   * The first load of a store, and putting it right later: sends every row
   * the store has and deletes what it no longer has.
   *
   * - Give one function for each resource the store has. It is called with
   *   `{ limit, page, offset, afterId }` and answers that page of the store's
   *   rows, in the API's shape. No rows means there are no more.
   * - A resource with no function is not touched.
   * - `data` is what it wrote, for each resource it got to. `error` is null,
   *   or why it stopped: the API's, or an `OrvonoSyncError` for a delete
   *   that looks like a function gone wrong, see `SyncOptions`.
   * - A function of yours that throws is not caught: its error is thrown on.
   *   An option that cannot be is thrown too, before anything is sent.
   */
  sync(fetchers: SyncFetchers, options?: SyncOptions): Promise<SyncAnswer> {
    return syncStore(this, fetchers, options);
  }
}

/**
 * The workspace's store. It has two routes, a read and an update: a
 * workspace has one store, made in Orvono with the workspace, so there is
 * none to make, list or delete, and no id to name.
 */
export class Store {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The store as Orvono holds it:
   *
   *   const { data: store, error } = await orvono.store.get();
   *
   * - `data` is null with no `error` when the workspace has no store yet.
   */
  async get(): Promise<Answer<StoreRow | null>> {
    const { data, error } = await reader<StoreRow>(
      this.#transport,
      "store/get",
    );
    return error != null
      ? { data: null, error }
      : { data: data[0] ?? null, error: null };
  }

  /**
   * Replaces the fields sent, each whole, and touches no other.
   *
   * - The same fields can be changed in the workspace's details in Orvono,
   *   and the last to write wins: a store that sends them here on a timer
   *   undoes what a person changed there.
   * - `currency` has to be an ISO 4217 code. Every price is read in it.
   */
  async update(fields: StoreFields): Promise<WriteAnswer> {
    return writeAnswerOf(
      await send(
        this.#transport,
        "PUT",
        "store/update",
        JSON.stringify({ fields }),
      ),
    );
  }
}

/**
 * The email campaigns the workspace has sent, for any workspace, whatever
 * its store is synced from.
 */
export class Campaigns {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Reads the sent email campaigns, the newest first:
   *
   *   const { data: campaigns, error } = await orvono.campaigns.get();
   *
   * - Only a campaign that has been sent is answered, and no SMS campaign.
   */
  get(): Read<Campaign> {
    return reader(this.#transport, "campaigns/get");
  }
}

/** Who a campaign was sent to. */
export class Recipients {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Reads who one campaign was sent to, a row for each email sent:
   *
   *   const { data, error } = await orvono.recipients.get(campaign.campaign_id);
   *
   * - `campaignId` is a `campaign_id` of `campaigns.get()`.
   * - What it answers can be 15 minutes old.
   */
  get(campaignId: string): Read<Recipient> {
    return reader(this.#transport, "recipients/get", {
      campaign_id: campaignId,
    });
  }
}

/** The opens, clicks and unsubscribes of campaign emails. */
export class EmailEvents {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Reads the opens, clicks and unsubscribes of campaign emails, the oldest
   * first, from `since` on or from the start when it is left out:
   *
   *   const { data, error, hasMore, nextCursor } =
   *     await orvono.emailEvents.get({ since });
   *
   * - `since` is an ISO timestamp, and only where a first read begins. Every
   *   page names a `nextCursor`, the last too: keep it, and read on from it
   *   with `.cursor(nextCursor)`, in the next run as well.
   * - A `nextCursor` is not a timestamp and `since` does not take one. With
   *   a cursor, `since` is not read.
   * - An event can be answered twice: a new read begins a little before the
   *   last one ended, for events that arrive late. Keep each by its
   *   `event_id`.
   * - An event names its email by `email_id`. `recipients.get()` says which
   *   customer that email was sent to.
   * - Opens and clicks made by a mail scanner are left out. What it answers
   *   can be 15 minutes old.
   */
  get(options: { since?: string | undefined } = {}): Read<EmailEvent> {
    return reader(
      this.#transport,
      "email_events/get",
      options.since == null ? {} : { since: options.since },
    );
  }
}

/**
 * The orders a campaign or an automation won, for any workspace, whatever
 * its store is synced from.
 */
export class AttributedOrders {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Reads the orders Orvono counts for a campaign or an automation, the
   * newest first by `created_at`, each the whole order with its
   * `attribution`. Add filters to what it gives, as to `orders.get()`, and
   * await it:
   *
   *   const { data, error, hasMore, nextCursor } = await orvono.attributedOrders
   *     .get()
   *     .gte("created_at", "2026-12-01T00:00:00.000Z");
   *
   * - An order nothing won is not answered, and neither is a test order nor
   *   one paid after its campaign stopped counting revenue. The `total_price`
   *   of the rows adds up to the revenue Orvono's own pages show.
   * - A filter names a column of the order. None can name `attribution`.
   * - An order is answered some minutes after it is paid, not at once.
   */
  get(): Query<AttributedOrder> {
    return new Query((query) =>
      send(this.#transport, "GET", "attributed_orders/get", null, query),
    );
  }
}

/** The seven routes of one resource. */
export class Resource<Key extends ResourceKey> {
  readonly #transport: Transport;
  readonly #key: Key;

  constructor(transport: Transport, key: Key) {
    this.#transport = transport;
    this.#key = key;
  }

  /**
   * Reads the rows Orvono holds, in the order of their ids. Add filters to
   * what it gives, and await it:
   *
   *   const { data, error, hasMore, nextCursor } = await orvono.customers
   *     .get()
   *     .eq("first_name", "Anna");
   *
   * - It answers ONE page of 1000 rows at most, not every row. `hasMore`
   *   says whether there are more, and `.cursor(nextCursor)` on the same
   *   read asks for the next page.
   * - A row is as Orvono holds it: every field, with null where it has none,
   *   and `source`, which says where the row came from.
   */
  get(): Query<ReadRows[TableOf<Key>]> {
    const route = `${RESOURCES[this.#key].path}/get`;
    return new Query((query) =>
      send(this.#transport, "GET", route, null, query),
    );
  }

  /**
   * Stores one object: the fields it carries, and the API's defaults for the
   * ones it leaves out. An id that exists is changed, so a create is an upsert.
   */
  async create(row: Tables[TableOf<Key>]["write"]): Promise<WriteAnswer> {
    return writeAnswerOf(
      await send(
        this.#transport,
        "POST",
        `${RESOURCES[this.#key].path}/create`,
        JSON.stringify({ row }),
      ),
    );
  }

  /**
   * Replaces the fields sent, each whole, and touches no other.
   *
   * - It never makes a row: an id Orvono holds no row for is refused with a
   *   404. `create` makes one, and changes the one that exists.
   */
  async update(
    id: string,
    fields: Fields<Tables[TableOf<Key>]["write"]>,
  ): Promise<WriteAnswer> {
    return writeAnswerOf(
      await send(
        this.#transport,
        "PUT",
        `${RESOURCES[this.#key].path}/update`,
        JSON.stringify({ id, fields }),
      ),
    );
  }

  async delete(id: string): Promise<WriteAnswer> {
    return writeAnswerOf(
      await send(
        this.#transport,
        "DELETE",
        `${RESOURCES[this.#key].path}/delete`,
        JSON.stringify({ id }),
      ),
    );
  }

  /**
   * Stores a list of any length, in as many requests as the API's limits ask
   * for, one after another.
   *
   * - One wrong row refuses its whole request, and no request after it is
   *   sent. `accepted` is then the rows the requests before it stored, and
   *   the error's `rowOffset` where in the list the refused one began.
   */
  bulkUpsert(rows: Tables[TableOf<Key>]["write"][]): Promise<WriteAnswer> {
    return this.#bulk(
      "POST",
      `${RESOURCES[this.#key].path}/bulk_upsert`,
      "rows",
      rows,
    );
  }

  /** Deletes a list of ids of any length, as `bulkUpsert` stores one. */
  bulkDelete(ids: string[]): Promise<WriteAnswer> {
    return this.#bulk(
      "DELETE",
      `${RESOURCES[this.#key].path}/bulk_delete`,
      "ids",
      ids,
    );
  }

  /**
   * Every id Orvono holds for the workspace that came through the API. What
   * the store no longer has is in it and not in the store.
   *
   * - It counts as a read, toward the limits a `get` counts toward.
   */
  async ids(): Promise<Answer<string[]>> {
    const { body, error } = await send(
      this.#transport,
      "GET",
      `${RESOURCES[this.#key].path}/ids`,
      null,
    );
    if (error != null) return { data: null, error };
    return { data: Array.isArray(body.data) ? body.data : [], error: null };
  }

  async #bulk(
    method: "POST" | "DELETE",
    route: string,
    listKey: string,
    items: unknown[],
  ): Promise<WriteAnswer> {
    const open = `{${JSON.stringify(listKey)}:[`;
    const close = "]}";
    const requests = jsonChunks(
      items,
      RESOURCES[this.#key].bulkLimit,
      MAX_BODY_BYTES - open.length - close.length,
    );
    let accepted = 0;
    let rowOffset = 0;
    for (const chunk of requests) {
      const { body, error } = await send(
        this.#transport,
        method,
        route,
        open + chunk.join(",") + close,
      );
      if (error != null) {
        error.rowOffset = rowOffset;
        return { error, accepted };
      }
      accepted += acceptedOf(body.data);
      rowOffset += chunk.length;
    }
    return { error: null, accepted };
  }
}

/**
 * Sends one request, again when the API asks for it, and gives the body of
 * its answer or the error. It throws for neither the API nor the network.
 *
 * - 429: waits the seconds `Retry-After` names, unless they are more than
 *   the client's `maxRetryAfterSeconds`. 500, 503, 504 and no answer: waits
 *   1, 2 and 4 seconds. Any other refusal is answered at once: sending the
 *   same wrong body again changes nothing. A 502 is the API's own for a
 *   write it could not store and does not ask to have again.
 * - An answer that began and did not arrive whole in time is not sent again.
 *   Its error has no status: the 200 its headers carried is not what the
 *   request came to.
 * - The error carries the API's line and never the key, the body or the
 *   query: a filter's value is not in its `route`.
 */
async function send(
  transport: Transport,
  method: "GET" | "POST" | "PUT" | "DELETE",
  route: string,
  body: string | null,
  query?: URLSearchParams,
): Promise<Sent> {
  const search = query == null || query.size === 0 ? "" : `?${query}`;
  for (let attempt = 0; ; attempt += 1) {
    let response: Response | null = null;
    let timeout: AbortSignal | null = null;
    let cause: unknown;
    try {
      timeout = AbortSignal.timeout(transport.timeoutMs);
      response = await fetch(`${transport.baseUrl}/${route}${search}`, {
        method,
        headers: {
          Authorization: `Bearer ${transport.apiKey}`,
          ...(body == null ? {} : { "Content-Type": "application/json" }),
        },
        body,
        signal: timeout,
      });
    } catch (error) {
      cause = error;
    }
    if (response?.ok) {
      let body: unknown;
      let unread: unknown;
      try {
        body = await response.json();
      } catch (error) {
        unread = error;
      }
      if (hasData(body)) return { body, error: null };
      if (unread !== undefined && timeout?.aborted) {
        return {
          body: null,
          error: new OrvonoApiError(
            null,
            route,
            "The Orvono API's answer did not arrive in time",
            unread,
          ),
        };
      }
      // Not the API's `{ data, error }`: read as rows, it would be none, and
      // a caller could not tell that from a workspace that holds none.
      return {
        body: null,
        error: new OrvonoApiError(
          response.status,
          route,
          "The Orvono API's answer could not be read",
          unread,
        ),
      };
    }

    const status = response?.status ?? null;
    const retryAfterSeconds =
      status === 429 && response != null ? retryAfterOf(response) : null;
    const sentAgain =
      status == null ||
      status === 500 ||
      status === 503 ||
      status === 504 ||
      (retryAfterSeconds != null &&
        retryAfterSeconds <= transport.maxRetryAfterSeconds);
    if (!sentAgain || attempt >= transport.maxRetries) {
      const error = new OrvonoApiError(
        status,
        route,
        response == null
          ? "The Orvono API did not answer"
          : await errorLine(response),
        cause,
      );
      error.retryAfterSeconds = retryAfterSeconds;
      return { body: null, error };
    }

    await response?.body?.cancel();
    await new Promise((resolve) =>
      setTimeout(resolve, 1000 * (retryAfterSeconds ?? 2 ** attempt)),
    );
  }
}

/** The API's line for a refusal: the `message` of the `error` of its JSON body. */
async function errorLine(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (
      isRecord(body) &&
      isRecord(body.error) &&
      typeof body.error.message === "string"
    ) {
      return body.error.message;
    }
  } catch {
    // Not JSON: the status is all there is to say.
  }
  return `The Orvono API answered ${response.status}`;
}

/** The seconds a 429 asks to wait. */
function retryAfterOf(response: Response): number {
  const header = response.headers.get("retry-after");
  const seconds = header == null ? NaN : Number(header);
  return Number.isFinite(seconds) && seconds >= 0
    ? seconds
    : DEFAULT_RETRY_AFTER_SECONDS;
}

/** A read of a route that takes no filter, with the parameters it always has. */
function reader<Row>(
  transport: Transport,
  route: string,
  params?: { [name: string]: string },
): Read<Row> {
  return new Read(
    (query) => send(transport, "GET", route, null, query),
    params,
  );
}

/**
 * The items as JSON texts, in lists of at most `limit` items and `maxBytes`
 * once joined by commas. An item larger than `maxBytes` is a list of its own,
 * for the API to refuse.
 */
function* jsonChunks(
  items: unknown[],
  limit: number,
  maxBytes: number,
): Generator<string[]> {
  const encoder = new TextEncoder();
  let chunk: string[] = [];
  let bytes = 0;
  for (const item of items) {
    const json = JSON.stringify(item);
    const size = encoder.encode(json).length + 1; // the comma
    if (
      chunk.length > 0 &&
      (chunk.length >= limit || bytes + size > maxBytes)
    ) {
      yield chunk;
      chunk = [];
      bytes = 0;
    }
    chunk.push(json);
    bytes += size;
  }
  if (chunk.length > 0) yield chunk;
}

/** A write's answer, from what its one request gave. */
function writeAnswerOf(sent: Sent): WriteAnswer {
  return sent.error != null
    ? { error: sent.error, accepted: 0 }
    : { error: null, accepted: acceptedOf(sent.body.data) };
}

/** The rows a write took: the `accepted` of its answer's `data`. */
function acceptedOf(data: unknown): number {
  return isRecord(data) && typeof data.accepted === "number"
    ? data.accepted
    : 0;
}

/** Whether a body is the API's for a request that worked: one that carries `data`. */
function hasData(
  body: unknown,
): body is { data: unknown; [key: string]: unknown } {
  return isRecord(body) && body.data != null;
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null;
}
