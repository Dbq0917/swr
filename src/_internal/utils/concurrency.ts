/**
 * A bounded concurrency gate shared by every tag revalidation running against
 * the same cache. Tasks queued with `run` start at most `limit` at a time;
 * as soon as a running task settles, the next queued task is released.
 *
 * The gate only bounds in-flight work. A rejected task rejects the promise
 * returned by that `run` call but always releases its slot, so one failure
 * never blocks the rest of the queue.
 */
export interface ConcurrencyGate {
  /** Runs `task` under the shared concurrency limit. */
  run<T>(task: () => Promise<T> | T): Promise<T>
  /** Number of tasks currently executing. */
  readonly active: number
  /** Number of tasks waiting for a free slot. */
  readonly queued: number
}

export function createConcurrencyGate(limit: number): ConcurrencyGate {
  const maxConcurrency =
    typeof limit === 'number' && Number.isFinite(limit) && limit > 0
      ? Math.floor(limit)
      : 1

  let activeCount = 0
  const waiting: Array<() => void> = []

  const pump = () => {
    while (activeCount < maxConcurrency && waiting.length > 0) {
      const execute = waiting.shift() as () => void
      activeCount += 1
      execute()
    }
  }

  const release = () => {
    activeCount -= 1
    pump()
  }

  return {
    get active() {
      return activeCount
    },
    get queued() {
      return waiting.length
    },
    run<T>(task: () => Promise<T> | T): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push(() => {
          let settled = false
          const finish = (settle: () => void) => {
            if (settled) return
            settled = true
            release()
            settle()
          }

          try {
            const result = task()
            Promise.resolve(result).then(
              value => finish(() => resolve(value)),
              error => finish(() => reject(error))
            )
          } catch (error) {
            finish(() => reject(error))
          }
        })
        pump()
      })
    }
  }
}
