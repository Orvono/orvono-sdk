import type { ReadAnswer, Sent } from "./answers.ts";

/**
 * A read of rows, as a `get()` gives. Await it for a page:
 *
 *   const { data, error, hasMore, nextCursor } = await orvono.campaigns.get();
 *
 * - It answers ONE page: 1000 rows at most unless `limit` says otherwise.
 *   `hasMore` says whether there are more, and `cursor(nextCursor)` reads
 *   the next.
 * - It does not throw for what the API did: `error` is null or says why
 *   there is no `data`.
 * - Nothing is sent until it is awaited, and awaiting it twice sends two
 *   requests.
 */
export class Read<Row> implements PromiseLike<ReadAnswer<Row>> {
  /** What a request is sent with: the filters, `limit` and `cursor`. */
  protected readonly params: URLSearchParams;
  readonly #send: (query: URLSearchParams) => Promise<Sent>;

  /** For the client: a read is made by a `get()`. */
  constructor(
    send: (query: URLSearchParams) => Promise<Sent>,
    params?: { [name: string]: string },
  ) {
    this.#send = send;
    this.params = new URLSearchParams(params);
  }

  /** The most rows a page holds: 1 to 5000, and 1000 when left out. */
  limit(count: number): this {
    this.params.set("limit", String(count));
    return this;
  }

  /** Reads the page after another: give it that page's `nextCursor`, with the same filters. */
  cursor(nextCursor: string): this {
    this.params.set("cursor", nextCursor);
    return this;
  }

  /** Sends the request for one page. What `await` calls. */
  then<Fulfilled = ReadAnswer<Row>, Rejected = never>(
    onfulfilled?:
      | ((answer: ReadAnswer<Row>) => Fulfilled | PromiseLike<Fulfilled>)
      | null,
    onrejected?:
      | ((reason: unknown) => Rejected | PromiseLike<Rejected>)
      | null,
  ): Promise<Fulfilled | Rejected> {
    return this.#send(new URLSearchParams(this.params))
      .then((sent) => readAnswerOf<Row>(sent))
      .then(onfulfilled, onrejected);
  }
}

/**
 * The columns a filter can name: the ones that hold a text, a number or a
 * true or false. A column that holds an object or a list is not one.
 */
export type FilterColumn<Row> = {
  [Column in keyof Row & string]: NonNullable<Row[Column]> extends
    | string
    | number
    | boolean
    ? Column
    : never;
}[keyof Row & string];

/**
 * The columns `gt`, `gte`, `lt` and `lte` can name: a number or a text. The
 * API takes only a timestamp of the texts, and refuses another with a 400.
 */
export type OrderedColumn<Row> = {
  [Column in FilterColumn<Row>]: NonNullable<Row[Column]> extends number
    ? Column
    : string extends NonNullable<Row[Column]>
      ? Column
      : never;
}[FilterColumn<Row>];

/** The columns `like` and `ilike` can name: a text that is not one of a list. */
export type TextColumn<Row> = {
  [Column in FilterColumn<Row>]: string extends NonNullable<Row[Column]>
    ? Column
    : never;
}[FilterColumn<Row>];

/** The columns `in` can name: any a filter can but a true or false. */
export type ListColumn<Row> = {
  [Column in FilterColumn<Row>]: NonNullable<Row[Column]> extends
    | string
    | number
    ? Column
    : never;
}[FilterColumn<Row>];

/** What each operator of `not` is given, for a column that holds `Value`. */
export type NotOperands<Value> = {
  eq: Value;
  neq: Value;
  gt: Value;
  gte: Value;
  lt: Value;
  lte: Value;
  in: readonly Exclude<Value, boolean>[];
  is: null | Extract<Value, boolean>;
  like: string;
  ilike: string;
};

/**
 * A read of one resource, as `get()` of it gives: add filters, and await it
 * for a page of the rows they leave.
 *
 *   const { data, error } = await orvono.customers.get().eq("first_name", "Anna");
 *
 * - Every filter has to hold for a row to be answered. Two on one column
 *   are both asked for: `.gte("total_price", 50).lt("total_price", 200)`.
 * - It checks no filter. The types are the compiler's, and the API answers a
 *   wrong one with a 400 that names the column.
 * - A row with null in a column is answered for no filter of that column
 *   but an `is`: not for a `neq` either.
 */
export class Query<Row> extends Read<Row> {
  /** The rows where the column is the value. */
  eq<Column extends FilterColumn<Row>>(
    column: Column,
    value: NonNullable<Row[Column]>,
  ): this {
    return this.#filter(column, "eq", value);
  }

  /** The rows where the column is another value. */
  neq<Column extends FilterColumn<Row>>(
    column: Column,
    value: NonNullable<Row[Column]>,
  ): this {
    return this.#filter(column, "neq", value);
  }

  /** The rows where the column is more than the value, or a timestamp after it. */
  gt<Column extends OrderedColumn<Row>>(
    column: Column,
    value: NonNullable<Row[Column]>,
  ): this {
    return this.#filter(column, "gt", value);
  }

  /** The rows where the column is the value or more, or a timestamp at it or after. */
  gte<Column extends OrderedColumn<Row>>(
    column: Column,
    value: NonNullable<Row[Column]>,
  ): this {
    return this.#filter(column, "gte", value);
  }

  /** The rows where the column is less than the value, or a timestamp before it. */
  lt<Column extends OrderedColumn<Row>>(
    column: Column,
    value: NonNullable<Row[Column]>,
  ): this {
    return this.#filter(column, "lt", value);
  }

  /** The rows where the column is the value or less, or a timestamp at it or before. */
  lte<Column extends OrderedColumn<Row>>(
    column: Column,
    value: NonNullable<Row[Column]>,
  ): this {
    return this.#filter(column, "lte", value);
  }

  /** The rows where the column is one of the values. The API refuses an empty list. */
  in<Column extends ListColumn<Row>>(
    column: Column,
    values: readonly NonNullable<Row[Column]>[],
  ): this {
    return this.#filter(column, "in", values);
  }

  /** The rows where the column is null, or where a true or false column is the one given. */
  is<Column extends FilterColumn<Row>>(
    column: Column,
    value: null | Extract<Row[Column], boolean>,
  ): this {
    return this.#filter(column, "is", value);
  }

  /** The rows where the column matches the pattern. `%` and `*` both stand for any text. */
  like<Column extends TextColumn<Row>>(column: Column, pattern: string): this {
    return this.#filter(column, "like", pattern);
  }

  /** As `like`, with upper and lower case read as the same. */
  ilike<Column extends TextColumn<Row>>(column: Column, pattern: string): this {
    return this.#filter(column, "ilike", pattern);
  }

  /**
   * The rows another filter leaves out: `.not("status", "in", ["cancelled"])`,
   * `.not("email", "is", null)`.
   */
  not<
    Column extends FilterColumn<Row>,
    Operator extends keyof NotOperands<unknown>,
  >(
    column: Column,
    operator: Operator,
    value: NotOperands<NonNullable<Row[Column]>>[Operator],
  ): this {
    return this.#filter(column, `not.${operator}`, value);
  }

  /** Adds `column=operator.value`, as the API reads a filter. */
  #filter(column: string, operator: string, value: unknown): this {
    this.params.append(
      column,
      `${operator}.${Array.isArray(value) ? listOf(value) : String(value)}`,
    );
    return this;
  }
}

/**
 * A list as the API reads one: `("a","b")`, `(1,2)`. A text is always in
 * quotes, so one with a comma in it, or an empty one, is still one item.
 */
function listOf(values: unknown[]): string {
  const items = values.map((value) =>
    typeof value === "string"
      ? `"${value.replace(/[\\"]/g, "\\$&")}"`
      : String(value),
  );
  return `(${items.join(",")})`;
}

/**
 * A read's answer, from what its request gave: the API's own body, read
 * field by field. What the body lacks is read as no rows and no more.
 */
function readAnswerOf<Row>(sent: Sent): ReadAnswer<Row> {
  if (sent.error != null) {
    return { data: null, error: sent.error, hasMore: false, nextCursor: null };
  }
  const { data, hasMore, nextCursor } = sent.body;
  return {
    data: Array.isArray(data) ? data : [],
    error: null,
    hasMore: hasMore === true,
    nextCursor: typeof nextCursor === "string" ? nextCursor : null,
  };
}
