import { OrvonoApiError } from "./errors.ts";
import { RESOURCES, type ResourceKey } from "./resources.ts";
import type { Fields, Rows } from "./types.ts";

const DEFAULT_BASE_URL = "https://app.orvono.com/api/v1";

/** The most a body may be. The API answers 413 beyond it (orvono-api 0003). */
const MAX_BODY_BYTES = 4_000_000;

/** The seconds to wait after a 429 that names none. */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

export type OrvonoOptions = {
  /** A write key of the workspace, `orv_…`, made on the API page in Orvono. */
  apiKey: string;
  /** Where the API is. Only for a test: the default is Orvono's. */
  baseUrl?: string;
  /** How many times a request is sent again after the first. 3 when left out. */
  maxRetries?: number;
  /** How long one request may take before it counts as not answered. 30 seconds when left out. */
  timeoutMs?: number;
  /** The `fetch` to send with. The runtime's own when left out. */
  fetch?: typeof fetch;
};

/** What every request of one client is sent with. */
type Transport = {
  apiKey: string;
  baseUrl: string;
  maxRetries: number;
  timeoutMs: number;
  fetch: typeof fetch;
};

/**
 * The Orvono API for one workspace: the one its write key opens.
 *
 * - For a server only. The key writes to the workspace's data, so it never
 *   goes into a page, an app or a script a shopper can load, and a client
 *   refuses to be made in a browser.
 * - It checks no row. The types are the compiler's, and the API answers a
 *   wrong row with a 400 that names the field.
 * - A request answered 429, 500 or 503, or not answered in time, is sent
 *   again: the API stores the same row twice as once.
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

  constructor(options: OrvonoOptions) {
    if (typeof options.apiKey !== "string" || options.apiKey === "") {
      throw new TypeError("apiKey is required: a write key of the workspace");
    }
    if ("window" in globalThis && "document" in globalThis) {
      throw new Error(
        "@orvono/sdk is for a server. A write key in a browser is public"
      );
    }
    const transport: Transport = {
      apiKey: options.apiKey,
      baseUrl: (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
      maxRetries: options.maxRetries ?? 3,
      timeoutMs: options.timeoutMs ?? 30_000,
      fetch: options.fetch ?? fetch,
    };
    this.customers = new Resource(transport, "customers");
    this.products = new Resource(transport, "products");
    this.productVariants = new Resource(transport, "productVariants");
    this.collections = new Resource(transport, "collections");
    this.collectionProducts = new Resource(transport, "collectionProducts");
    this.orders = new Resource(transport, "orders");
    this.discounts = new Resource(transport, "discounts");
    this.discountCodes = new Resource(transport, "discountCodes");
  }
}

/** The six routes of one resource. */
export class Resource<Key extends ResourceKey> {
  readonly #transport: Transport;
  readonly #key: Key;

  constructor(transport: Transport, key: Key) {
    this.#transport = transport;
    this.#key = key;
  }

  /**
   * Stores one object: the fields it carries, and the API's defaults for the
   * ones it leaves out. An id that exists is changed, so a create is an upsert.
   */
  async create(row: Rows[Key]): Promise<{ accepted: number }> {
    const { path, singular } = RESOURCES[this.#key];
    const answer = await send(
      this.#transport,
      "POST",
      `${path}/create`,
      JSON.stringify({ [singular]: row })
    );
    return { accepted: acceptedOf(answer) };
  }

  /** Replaces the fields sent, each whole, and touches no other. */
  async update(
    id: string,
    fields: Fields<Rows[Key]>
  ): Promise<{ accepted: number }> {
    const answer = await send(
      this.#transport,
      "PUT",
      `${RESOURCES[this.#key].path}/update`,
      JSON.stringify({ id, fields })
    );
    return { accepted: acceptedOf(answer) };
  }

  async delete(id: string): Promise<{ accepted: number }> {
    const answer = await send(
      this.#transport,
      "DELETE",
      `${RESOURCES[this.#key].path}/delete`,
      JSON.stringify({ id })
    );
    return { accepted: acceptedOf(answer) };
  }

  /**
   * Stores a list of any length, in as many requests as the API's limits ask
   * for, one after another.
   *
   * - One wrong row refuses its whole request, and no request after it is
   *   sent. The error says how many rows the requests before it stored and
   *   where in the list the refused one began.
   */
  bulkUpsert(rows: Rows[Key][]): Promise<{ accepted: number }> {
    const { path } = RESOURCES[this.#key];
    return this.#bulk(`${path}/bulk_upsert`, path, rows);
  }

  /** Deletes a list of ids of any length, as `bulkUpsert` stores one. */
  bulkDelete(ids: string[]): Promise<{ accepted: number }> {
    return this.#bulk(`${RESOURCES[this.#key].path}/bulk_delete`, "ids", ids);
  }

  /** Every id Orvono holds for the workspace. What the store no longer has is in it and not in the store. */
  async ids(): Promise<string[]> {
    const answer = await send(
      this.#transport,
      "GET",
      `${RESOURCES[this.#key].path}/ids`,
      null
    );
    return isRecord(answer) && Array.isArray(answer.ids) ? answer.ids : [];
  }

  async #bulk(
    route: string,
    listKey: string,
    items: unknown[]
  ): Promise<{ accepted: number }> {
    const open = `{${JSON.stringify(listKey)}:[`;
    const close = "]}";
    const requests = jsonChunks(
      items,
      RESOURCES[this.#key].bulkLimit,
      MAX_BODY_BYTES - open.length - close.length
    );
    let accepted = 0;
    let rowOffset = 0;
    for (const chunk of requests) {
      try {
        const answer = await send(
          this.#transport,
          "POST",
          route,
          open + chunk.join(",") + close
        );
        accepted += acceptedOf(answer);
      } catch (error) {
        if (error instanceof OrvonoApiError) {
          error.accepted = accepted;
          error.rowOffset = rowOffset;
        }
        throw error;
      }
      rowOffset += chunk.length;
    }
    return { accepted };
  }
}

/**
 * Sends one request, again when the API asks for it, and gives its answer.
 *
 * - 429: waits the seconds `Retry-After` names. 500, 503 and no answer: waits
 *   1, 2 and 4 seconds. Any other refusal is thrown at once: sending the same
 *   wrong body again changes nothing.
 * - The error carries the API's line and never the key or the body.
 */
async function send(
  transport: Transport,
  method: "GET" | "POST" | "PUT" | "DELETE",
  route: string,
  body: string | null
): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response | null = null;
    let cause: unknown;
    try {
      response = await transport.fetch(`${transport.baseUrl}/${route}`, {
        method,
        headers: {
          Authorization: `Bearer ${transport.apiKey}`,
          ...(body == null ? {} : { "Content-Type": "application/json" }),
        },
        body,
        signal: AbortSignal.timeout(transport.timeoutMs),
      });
    } catch (error) {
      cause = error;
    }
    if (response?.ok) return response.json();

    const status = response?.status ?? null;
    const sentAgain =
      status == null || status === 429 || status === 500 || status === 503;
    if (!sentAgain || attempt >= transport.maxRetries) {
      throw new OrvonoApiError(
        status,
        route,
        response == null
          ? "The Orvono API did not answer"
          : await errorLine(response),
        cause
      );
    }
    const waitMs =
      status === 429 && response != null
        ? retryAfterMs(response)
        : 1000 * 2 ** attempt;
    await response?.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

/** The API's line for a refusal: the `error` of its JSON body. */
async function errorLine(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") return body.error;
  } catch {
    // Not JSON: the status is all there is to say.
  }
  return `The Orvono API answered ${response.status}`;
}

function retryAfterMs(response: Response): number {
  const header = response.headers.get("retry-after");
  const seconds = header == null ? NaN : Number(header);
  return (
    (Number.isFinite(seconds) && seconds >= 0
      ? seconds
      : DEFAULT_RETRY_AFTER_SECONDS) * 1000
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
  maxBytes: number
): Generator<string[]> {
  const encoder = new TextEncoder();
  let chunk: string[] = [];
  let bytes = 0;
  for (const item of items) {
    const json = JSON.stringify(item);
    const size = encoder.encode(json).length + 1; // the comma
    if (chunk.length > 0 && (chunk.length >= limit || bytes + size > maxBytes)) {
      yield chunk;
      chunk = [];
      bytes = 0;
    }
    chunk.push(json);
    bytes += size;
  }
  if (chunk.length > 0) yield chunk;
}

function acceptedOf(answer: unknown): number {
  return isRecord(answer) && typeof answer.accepted === "number"
    ? answer.accepted
    : 0;
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null;
}
