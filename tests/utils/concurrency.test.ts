import { describe, expect, it, vi } from 'vitest';
import { mapConcurrently } from '../../src/utils/concurrency.js';

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('mapConcurrently', () => {
  it('keeps the order of the items whatever the order of completion', async () => {
    const result = await mapConcurrently([30, 10, 20], 3, async (delay) => {
      await wait(delay);
      return `item ${String(delay)}`;
    });

    expect(result).toEqual(['item 30', 'item 10', 'item 20']);
  });

  it('runs every item, never more than the limit at once', async () => {
    let running = 0;
    let peak = 0;

    const result = await mapConcurrently([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      running++;
      peak = Math.max(peak, running);
      await wait(5);
      running--;
      return item * 2;
    });

    expect(peak).toBe(3);
    expect(result).toEqual([2, 4, 6, 8, 10, 12, 14]);
  });

  it('starts nothing after a failure, and rejects once the calls in progress are done', async () => {
    const failure = new Error('boom');
    const started: number[] = [];
    const finished: number[] = [];

    const promise = mapConcurrently([1, 2, 3, 4], 2, async (item) => {
      started.push(item);
      if (item === 1) {
        throw failure;
      }
      await wait(20);
      finished.push(item);
      return item;
    });

    await expect(promise).rejects.toBe(failure);
    expect(started).toEqual([1, 2]);
    expect(finished).toEqual([2]);
  });

  it('resolves an empty list without calling the mapper', async () => {
    const mapper = vi.fn(() => Promise.resolve(1));

    expect(await mapConcurrently([], 4, mapper)).toEqual([]);
    expect(mapper).not.toHaveBeenCalled();
  });
});
