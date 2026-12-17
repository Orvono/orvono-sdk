/**
 * A request the Orvono API did not store, or a read it did not answer,
 * after every try. It is the `error` a call answers, and is not thrown:
 *
 *   const { error } = await orvono.orders.create(order);
 *   if (error) console.error(error.status, error.message);
 *
 * - `message` is the API's own. For a wrong body it names every field that
 *   is wrong, a line each, and never a value: `rows.3.id: Invalid input:
 *   expected string, received number`.
 * - It never carries the key or a row.
 */
export class OrvonoApiError extends Error {
  override name = "OrvonoApiError";
  /** The status the API answered. Null when it did not answer, or not in time. */
  readonly status: number | null;
  /** The route as the API names it: `orders/create`. */
  readonly route: string;
  /**
   * In a bulk call: where in the list the refused request began. A line of
   * the API that says `rows.3` means the row at `rowOffset + 3`.
   */
  rowOffset = 0;
  /**
   * For a 429: the seconds the API asks to wait before the next request. A
   * wait of the client's `maxRetryAfterSeconds` or less, two minutes unless
   * it was given another, was already made, as many times as `maxRetries`
   * says. A longer one, the limit of a day, is answered at once. Null for
   * any other status.
   */
  retryAfterSeconds: number | null = null;

  constructor(
    status: number | null,
    route: string,
    message: string,
    cause?: unknown
  ) {
    super(message, { cause });
    this.status = status;
    this.route = route;
  }

  /** What `JSON.stringify` writes of it: an error's own `message` is left out of JSON otherwise. */
  toJSON(): {
    name: string;
    message: string;
    status: number | null;
    route: string;
    rowOffset: number;
    retryAfterSeconds: number | null;
  } {
    return {
      name: this.name,
      message: this.message,
      status: this.status,
      route: this.route,
      rowOffset: this.rowOffset,
      retryAfterSeconds: this.retryAfterSeconds,
    };
  }
}

/**
 * A sync that stopped on its own: a function that does not page as it was
 * asked to, or a delete it refused. Nothing was deleted for the resource.
 * It is the `error` a sync answers, and is not thrown.
 */
export class OrvonoSyncError extends Error {
  override name = "OrvonoSyncError";
  /** The resource it stopped at, as the client names it: `productVariants`. */
  readonly resource: string;

  constructor(resource: string, message: string) {
    super(message);
    this.resource = resource;
  }

  /** What `JSON.stringify` writes of it: an error's own `message` is left out of JSON otherwise. */
  toJSON(): { name: string; message: string; resource: string } {
    return { name: this.name, message: this.message, resource: this.resource };
  }
}
