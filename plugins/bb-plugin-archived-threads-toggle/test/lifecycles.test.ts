import { describe, expect, test } from 'bun:test';
import { nextLifecycles, toggleArchived, type Lifecycle } from '../lib/lifecycles';

// A fake thread list. Each request takes a macrotask, and a read sees the value
// current when it is answered, so unserialized toggles really do interleave.
function fakeThreadList(initial: Lifecycle[]) {
  let lifecycles = initial;
  const urls: string[] = [];
  const fetcher = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    urls.push(url);
    await new Promise(resolve => setTimeout(resolve, 1));
    if (url.endsWith('/listPreferences')) return Response.json({ ok: true, result: { preferences: { threadLifecycles: lifecycles } } });
    lifecycles = body.value;
    return Response.json({ ok: true, result: body });
  };
  return { fetcher, urls, current: () => lifecycles };
}

describe('archived toggle', () => {
  test('adds archived to active and drops it again', () => {
    expect(nextLifecycles(['active'])).toEqual(['active', 'archived']);
    expect(nextLifecycles(['active', 'archived'])).toEqual(['active']);
    expect(nextLifecycles(['archived'])).toEqual(['active']);
  });

  test("writes bb's thread-list threadLifecycles preference", async () => {
    const list = fakeThreadList(['active']);
    expect(await toggleArchived(list.fetcher)).toBe(true);
    expect(list.current()).toEqual(['active', 'archived']);
    expect(list.urls).toEqual([
      '/api/v1/plugins/thread-list/rpc/listPreferences',
      '/api/v1/plugins/thread-list/rpc/setPreference',
    ]);
    expect(await toggleArchived(list.fetcher)).toBe(false);
    expect(list.current()).toEqual(['active']);
  });

  test('surfaces a thread-list error', async () => {
    const fetcher = async () => Response.json({ ok: false, error: { message: 'Plugin thread-list is disabled' } }, { status: 409 });
    await expect(toggleArchived(fetcher)).rejects.toThrow('Plugin thread-list is disabled');
  });

  test('two concurrent toggles end where they started, from either state', async () => {
    for (const start of [['active'], ['active', 'archived']] as Lifecycle[][]) {
      const list = fakeThreadList(start);
      await Promise.all([toggleArchived(list.fetcher), toggleArchived(list.fetcher)]);
      expect(list.current()).toEqual(start);
    }
  });

  test('three concurrent toggles run in order: flip, flip back, flip', async () => {
    const list = fakeThreadList(['active']);
    const results = await Promise.all([toggleArchived(list.fetcher), toggleArchived(list.fetcher), toggleArchived(list.fetcher)]);
    expect(results).toEqual([true, false, true]);
    expect(list.current()).toEqual(['active', 'archived']);
    const read = '/api/v1/plugins/thread-list/rpc/listPreferences';
    const write = '/api/v1/plugins/thread-list/rpc/setPreference';
    expect(list.urls).toEqual([read, write, read, write, read, write]);
  });

  test('a failed write between two toggles leaves the state intact and does not wedge the chain', async () => {
    const list = fakeThreadList(['active']);
    let writes = 0;
    const fetcher: typeof list.fetcher = (url, init) => {
      if (url.endsWith('/setPreference') && ++writes === 2) {
        return Promise.resolve(Response.json({ ok: false, error: { message: 'busy' } }, { status: 503 }));
      }
      return list.fetcher(url, init);
    };
    const settled = await Promise.allSettled([
      toggleArchived(fetcher),
      toggleArchived(fetcher),
      toggleArchived(fetcher),
    ]);
    expect(settled[0]).toEqual({ status: 'fulfilled', value: true });
    expect(settled[1].status).toBe('rejected');
    expect(((settled[1] as PromiseRejectedResult).reason as Error).message).toBe('busy');
    expect(settled[2]).toEqual({ status: 'fulfilled', value: false });
    expect(list.current()).toEqual(['active']);
  });
});
