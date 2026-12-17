/**
 * What a call answers. No call throws for what the API or the network did:
 * it answers an `error`, and null for it when there was none.
 *
 *   const { data, error } = await orvono.customers.get();
 *   if (error) return console.error(error.message);
 */
import type { OrvonoApiError } from "./errors.ts";

/** What a call that reads one thing answers: the thing, or why there is none. */
export type Answer<Data> =
  | { data: Data; error: null }
  | { data: null; error: OrvonoApiError };

/** What a `get` answers: one page of rows, and where the next begins. */
export type ReadAnswer<Row> =
  | {
      /** The rows of this page: 1000 at most unless `limit` says otherwise. */
      data: Row[];
      error: null;
      /** True when there are rows after these. */
      hasMore: boolean;
      /**
       * What `cursor` takes to read the next page. Null on the last, but for
       * `emailEvents`, whose last page names where the next read begins.
       */
      nextCursor: string | null;
    }
  | { data: null; error: OrvonoApiError; hasMore: false; nextCursor: null };

/** What a write answers. It has no `data`: the API answers no row. */
export type WriteAnswer = {
  error: OrvonoApiError | null;
  /**
   * The rows the API took. Never null: with an error it is 0, or for a bulk
   * call the rows the requests before the refused one stored.
   */
  accepted: number;
};

/**
 * What one request gave: the body of the API's answer, or why there is none.
 *
 * - The API answers every request `{ data, error }`, and a page of a read
 *   `hasMore` and `nextCursor` beside them. `body` is that of a request that
 *   worked, so its `data` is never null.
 */
export type Sent =
  | { body: { data: unknown; [key: string]: unknown }; error: null }
  | { body: null; error: OrvonoApiError };
