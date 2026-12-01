// Maps every item with at most `limit` calls in progress; the results keep the
// order of the items. After a failure no new call starts, and the calls in
// progress are awaited before the first error is thrown, so that nothing keeps
// running once the returned promise settles.
export async function mapConcurrently<Item, Result>(
  items: readonly Item[],
  limit: number,
  mapper: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  const errors: unknown[] = [];
  // Shared by the workers, so that each item is taken once
  const pending = items.entries();

  const work = async (): Promise<void> => {
    for (const [index, item] of pending) {
      if (errors.length > 0) {
        return;
      }
      try {
        results[index] = await mapper(item);
      } catch (error) {
        errors.push(error);
      }
    }
  };

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => work()));
  if (errors.length > 0) {
    throw errors[0];
  }
  return results;
}
