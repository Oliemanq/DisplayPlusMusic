/**
 * Environment detection for Even Realities app.
 * Returns true if running inside the Even App WebView with the Flutter bridge available.
 */
export const isEvenAppEnvironment = (): boolean => {
    return (
        typeof window !== 'undefined' &&
        typeof (window as any).flutter_inappwebview?.callHandler === 'function'
    );
};
