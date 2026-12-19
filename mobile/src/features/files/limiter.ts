/** Runs at most `max` async jobs at once; the rest wait in order. A job whose signal aborts while waiting never starts. */
export function createLimiter(max: number) {
  let running = 0;
  const queue: (() => void)[] = [];

  const next = () => {
    if (running >= max) return;
    const start = queue.shift();
    if (start) start();
  };

  return function run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        if (signal?.aborted) {
          reject(signal.reason ?? new Error('aborted'));
          next();
          return;
        }
        running++;
        job()
          .then(resolve, reject)
          .finally(() => {
            running--;
            next();
          });
      };
      queue.push(start);
      next();
    });
  };
}
