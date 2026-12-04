/**
 * Wraps a promise with a timeout, guaranteeing that the fallback timeout
 * is always cleared when the promise resolves or rejects.
 *
 * In Even Realities SDK 0.0.10+, window.setTimeout is hooked into an internal
 * shadow-timers map for background keep-alive. Clearing timers promptly prevents
 * memory leaks and thundering-herd wakeups when backgrounded.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
    let timerId: number | undefined;
    const timeoutPromise = new Promise<T>(resolve => {
        timerId = window.setTimeout(() => resolve(fallback), ms);
    });

    return Promise.race([
        promise.catch(() => fallback),
        timeoutPromise,
    ]).finally(() => {
        if (timerId !== undefined) {
            window.clearTimeout(timerId);
        }
    });
}
