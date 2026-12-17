import type { Orvono, Resource } from "./client.ts";
import { type OrvonoApiError, OrvonoSyncError } from "./errors.ts";
import { RESOURCES, type ResourceKey, type TableOf } from "./resources.ts";
import type { StoreFields, Tables } from "./types.ts";

/** A row of any resource, as a store sends it. */
type SentRow = Tables[TableOf<ResourceKey>]["write"];

/** A delete of this many rows or fewer is never refused for its share. */
const SMALL_DELETE = 50;

/** The share of what Orvono holds that a sync deletes without being told it may. */
const DEFAULT_MAX_DELETE_SHARE = 0.2;

/**
 * The order the resources are synced in, after the store itself: the Shopify
 * connector's (`syncShopifyStore.ts`), with the products of a collection after the
 * collections and the codes of a discount after the discounts, where the
 * connector syncs them together.
 *
 * - No sync needs what another wrote: a row names another by id, whether or
 *   not that one is in yet. The order is only the same for every store.
 */
const SYNC_ORDER: ResourceKey[] = [
  "products",
  "productVariants",
  "collections",
  "collectionProducts",
  "customers",
  "discounts",
  "discountCodes",
  "orders",
];

/**
 * Which page of the store's rows a sync asks for. Page by whichever of these
 * the store's own data takes.
 */
export type PageRequest = {
  /** The most rows to answer. Fewer means there are no more. */
  limit: number;
  /** 0 for the first page, 1 for the next. */
  page: number;
  /** How many rows the pages before this one carried. */
  offset: number;
  /** The id of the last row of the page before. Null on the first page. */
  afterId: string | null;
};

/** Answers one page of the store's rows of a resource, in the API's shape. No rows when there are no more. */
export type FetchPage<SomeRow> = (
  request: PageRequest,
) => SomeRow[] | Promise<SomeRow[]>;

/** One function for each resource the store has. A resource left out is not touched. */
export type SyncFetchers = {
  [Key in ResourceKey]?: FetchPage<Tables[TableOf<Key>]["write"]>;
} & {
  /**
   * Answers the fields of the store itself: its name, currency, address and
   * so on. Sent first, as an update.
   *
   * Leave it out to keep the store's details in Orvono: the same fields can
   * be changed in the workspace's details there, and a sync that sends them
   * overwrites what a person changed.
   */
  store?: () => StoreFields | Promise<StoreFields>;
};

export type SyncOptions = {
  /** False sends the store's rows and deletes nothing. */
  delete?: boolean;
  /**
   * The share of what Orvono holds that may be deleted, from 0 to 1: 0.2
   * when left out. 1 lets a sync delete everything, also when the store gave
   * no rows.
   */
  maxDeleteShare?: number;
  /**
   * The most rows the store's own data gives a page, when that is fewer than
   * the API takes: a whole number, 1 or more.
   */
  pageSize?: number;
};

/** What a sync did, for each resource it was given a function for and got to. */
export type SyncResult = {
  [Key in ResourceKey]?: { upserted: number; deleted: number };
} & {
  /** 1 when the store's fields were sent. */
  store?: { updated: number };
};

/** A sync's options once checked, with what was left out filled in. */
type CheckedOptions = {
  deletes: boolean;
  maxDeleteShare: number;
  /** Infinity when the store gives as many rows a page as the API takes. */
  pageSize: number;
};

/**
 * What a sync answers.
 *
 * - `data` is never null. With an error it is what was written before the
 *   sync stopped: the resource it stopped at is the last in it, and no
 *   resource after that one is.
 * - `error` is the API's, or an `OrvonoSyncError` when the sync stopped on
 *   its own.
 */
export type SyncAnswer = {
  data: SyncResult;
  error: OrvonoApiError | OrvonoSyncError | null;
};

/**
 * Makes Orvono hold what the store holds: sends every row the store's
 * functions answer, and deletes what Orvono held that they did not.
 *
 * - One resource after the other, in `SYNC_ORDER`. The first that fails ends
 *   the sync, and what the ones before it wrote stays written.
 * - It throws only what a function of the store's threw, and a `TypeError`
 *   for an option that cannot be, before anything is sent: a
 *   `maxDeleteShare` that is not a number would otherwise let every delete
 *   through.
 * - The ids Orvono holds are read before the first page, so a row the store
 *   made while the sync ran is never among the deleted.
 * - A row the store still has is deleted if no page carried it. Paging by
 *   `offset` does that when the store deletes a row while the sync runs:
 *   every row after it moves up one, and the first of the next page is never
 *   answered. Paging by `afterId` cannot skip one. The next sync sends the
 *   row again.
 * - Nothing is deleted when a page failed, when the store gave no rows at
 *   all, or when more than `maxDeleteShare` of what Orvono holds would go: a
 *   function that answers a partial list would otherwise empty the workspace.
 */
export async function syncStore(
  orvono: Orvono,
  fetchers: SyncFetchers,
  options: SyncOptions = {},
): Promise<SyncAnswer> {
  const pageSize = options.pageSize ?? Infinity;
  if (
    options.pageSize !== undefined &&
    (!Number.isInteger(pageSize) || pageSize < 1)
  ) {
    throw new TypeError("`pageSize` has to be a whole number, 1 or more");
  }
  const maxDeleteShare = options.maxDeleteShare ?? DEFAULT_MAX_DELETE_SHARE;
  if (
    typeof maxDeleteShare !== "number" ||
    !(maxDeleteShare >= 0 && maxDeleteShare <= 1)
  ) {
    throw new TypeError("`maxDeleteShare` has to be a number from 0 to 1");
  }
  const checked = {
    deletes: options.delete !== false,
    maxDeleteShare,
    pageSize,
  };

  const data: SyncResult = {};
  if (fetchers.store != null) {
    const { error, accepted } = await orvono.store.update(
      await fetchers.store(),
    );
    data.store = { updated: accepted };
    if (error != null) return { data, error };
  }
  for (const key of SYNC_ORDER) {
    const fetchPage = fetchers[key];
    if (fetchPage == null) continue;
    const { upserted, deleted, error } = await syncResource(
      key,
      orvono[key] as Resource<ResourceKey>,
      fetchPage as FetchPage<SentRow>,
      checked,
    );
    data[key] = { upserted, deleted };
    if (error != null) return { data, error };
  }
  return { data, error: null };
}

async function syncResource(
  key: ResourceKey,
  resource: Resource<ResourceKey>,
  fetchPage: FetchPage<SentRow>,
  options: CheckedOptions,
): Promise<{
  upserted: number;
  deleted: number;
  error: OrvonoApiError | OrvonoSyncError | null;
}> {
  const limit = Math.min(RESOURCES[key].bulkLimit, options.pageSize);

  // STEP 1: What Orvono holds, before anything is sent
  const { data: held, error: idsError } = await resource.ids();
  if (idsError != null) return { upserted: 0, deleted: 0, error: idsError };

  // STEP 2: Every page of the store's rows
  const sent = new Set<string>();
  let upserted = 0;
  let offset = 0;
  let afterId: string | null = null;
  let lastPageWasShort = false;
  for (let page = 0; ; page += 1) {
    const rows = await fetchPage({ limit, page, offset, afterId });
    if (rows.length === 0) break;
    if (lastPageWasShort) {
      return {
        upserted,
        deleted: 0,
        error: new OrvonoSyncError(
          key,
          `${key}: a page had fewer than the ${limit} rows asked for, and the next had more. A page shorter than limit has to be the last: pass pageSize if the store gives fewer rows a page`,
        ),
      };
    }
    const ids = rows.map(idOf);
    if (ids.every((id) => id != null && sent.has(id))) {
      return {
        upserted,
        deleted: 0,
        error: new OrvonoSyncError(
          key,
          `${key}: page ${page} carried only rows that were sent already. The function has to answer the page it is asked for, by page, offset or afterId`,
        ),
      };
    }
    const upsert = await resource.bulkUpsert(rows);
    upserted += upsert.accepted;
    if (upsert.error != null) {
      // Where in everything the store gave, not in this page of it.
      upsert.error.rowOffset += offset;
      return { upserted, deleted: 0, error: upsert.error };
    }
    for (const id of ids) {
      if (id != null) sent.add(id);
    }
    offset += rows.length;
    afterId = ids.at(-1) ?? null;
    lastPageWasShort = rows.length < limit;
  }

  // STEP 3: What Orvono held and the store no longer has
  const gone = held.filter((id) => !sent.has(id));
  if (!options.deletes || gone.length === 0) {
    return { upserted, deleted: 0, error: null };
  }
  const { maxDeleteShare } = options;
  if (
    maxDeleteShare < 1 &&
    (sent.size === 0 ||
      gone.length > Math.max(SMALL_DELETE, held.length * maxDeleteShare))
  ) {
    return {
      upserted,
      deleted: 0,
      error: new OrvonoSyncError(
        key,
        `${key}: the store gave ${sent.size} rows, and ${gone.length} of the ${held.length} Orvono holds would be deleted. Nothing was deleted. If that is right, pass maxDeleteShare: 1`,
      ),
    };
  }
  const { error, accepted } = await resource.bulkDelete(gone);
  return { upserted, deleted: accepted, error };
}

/** The id a row is stored under. A collection's product has none of its own: the API makes it from the pair. */
function idOf(row: SentRow): string | null {
  // Read as any object: no row is checked here, and a function may answer one the types refuse.
  const sent: { [field: string]: unknown } = row;
  if (typeof sent.id === "string") return sent.id;
  return typeof sent.collection_id === "string" &&
    typeof sent.product_id === "string"
    ? `${sent.collection_id}:${sent.product_id}`
    : null;
}
