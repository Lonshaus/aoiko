const RESCUE_LOCK = 'aoiko-rescue';

export type LockResult<T> = { had: true; value: T } | { had: false };

export function hasWebLocks(): boolean {
  return navigator.locks !== undefined;
}
// Web Locks の無い環境では写しを取らないので、奪い合う相手がいない。そのまま実行する。
export async function tryRescueLock<T>(
  waitMs: number,
  act: () => Promise<T>,
): Promise<LockResult<T>> {
  if (!hasWebLocks()) {
    return { had: true, value: await act() };
  }
  const aborter = new AbortController();
  const timer = setTimeout(() => aborter.abort(), waitMs);
  let entered = false;
  try {
    const value = await navigator.locks.request(
      RESCUE_LOCK,
      { signal: aborter.signal },
      async () => {
        entered = true;
        clearTimeout(timer);
        return await act();
      },
    );
    return { had: true, value: value as T };
  } catch (e) {
    if (entered) {
      throw e;
    }
    // 待ち切れたのではなく、要求自体を断られる環境では、誰もロックを持てない。
    return aborter.signal.aborted ? { had: false } : { had: true, value: await act() };
  } finally {
    clearTimeout(timer);
  }
}

export async function withRescueLock<T>(act: () => Promise<T>): Promise<T> {
  return (await navigator.locks.request(RESCUE_LOCK, act)) as T;
}
