/**
 * A request the Orvono API did not store, after every try.
 *
 * - `message` is the API's own line. It names a field and never its value.
 * - It never carries the key or a row.
 */
export class OrvonoApiError extends Error {
  override name = "OrvonoApiError";
  /** The status the API answered. Null when it did not answer. */
  readonly status: number | null;
  /** The route as the API names it: `orders/create`. */
  readonly route: string;
  /** In a bulk call: the rows the requests before this one stored. */
  accepted = 0;
  /**
   * In a bulk call: where in the list the refused request began. A line of
   * the API that says `products[3]` means the row at `rowOffset + 3`.
   */
  rowOffset = 0;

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
}

/** A webhook call that is not Orvono's, or is too old to take. */
export class OrvonoWebhookError extends Error {
  override name = "OrvonoWebhookError";
}
