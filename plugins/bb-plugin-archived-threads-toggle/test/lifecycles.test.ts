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

  test('three concurrent toggles flip the state once', async () => {
    const list = fakeThreadList(['active']);
    await Promise.all([toggleArchived(list.fetcher), toggleArchived(list.fetcher), toggleArchived(list.fetcher)]);
    expect(list.current()).toEqual(['active', 'archived']);
  });

  test('a failed toggle does not block the next one', async () => {
    const list = fakeThreadList(['active']);
    let failNextWrite = true;
    const fetcher: typeof list.fetcher = (url, init) => {
      if (url.endsWith('/setPreference') && failNextWrite) {
        failNextWrite = false;
        return Promise.resolve(Response.json({ ok: false, error: { message: 'busy' } }, { status: 503 }));
      }
      return list.fetcher(url, init);
    };
    const first = toggleArchived(fetcher);
    const second = toggleArchived(fetcher);
    await expect(first).rejects.toThrow('busy');
    expect(await second).toBe(true);
    expect(list.current()).toEqual(['active', 'archived']);
  });
});
