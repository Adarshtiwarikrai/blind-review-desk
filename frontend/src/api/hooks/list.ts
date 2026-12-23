/**
 * Body of a list endpoint that is not paginated (members, criteria). The contract does not say
 * whether such a list is a bare array or wrapped in `{ items }`, so both are accepted.
 */
export type ListBody<T> = T[] | { items: T[] };

export function unwrapList<T>(body: ListBody<T>): T[] {
  return Array.isArray(body) ? body : body.items;
}
