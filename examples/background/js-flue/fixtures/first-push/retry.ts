export interface RetryOptions {
  attempts: number;
  delayMs: number;
}

export async function retry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  var lastError: unknown;
  for (let i = 1; i < options.attempts; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      await sleep(options.delayMs * i * i);
    }
  }
  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
