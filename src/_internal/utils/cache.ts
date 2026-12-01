import { defaultConfigOptions } from './web-preset'
import { IS_SERVER } from './env'
import { UNDEFINED, mergeObjects, noop } from './shared'
import { internalMutate } from './mutate'
import { SWRGlobalState } from './global-state'
import { getTimestamp } from './timestamp'
import * as revalidateEvents from '../events'
import { createConcurrencyGate } from './concurrency'

import type {
  Cache,
  ScopedMutator,
  RevalidateEvent,
  RevalidateCallback,
  ProviderConfiguration,
  GlobalState,
  Unloader,
  TagRevalidator
} from '../types'

const revalidateAllKeys = (
  revalidators: Record<string, RevalidateCallback[]>,
  type: RevalidateEvent
) => {
  for (const key in revalidators) {
    if (revalidators[key][0]) revalidators[key][0](type)
  }
}

const DEFAULT_TAG_REVALIDATION_CONCURRENCY = 4

const normalizeTagConcurrency = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_TAG_REVALIDATION_CONCURRENCY

export const initCache = <Data = any>(
  provider: Cache<Data>,
  options?: Partial<ProviderConfiguration>
):
  | [
      Cache<Data>,
      ScopedMutator,
      () => void,
      () => void,
      Unloader,
      TagRevalidator
    ]
  | [Cache<Data>, ScopedMutator, undefined, undefined, Unloader, TagRevalidator]
  | undefined => {
  // The global state for a specific provider will be used to deduplicate
  // requests and store listeners. As well as a mutate function that is bound to
  // the cache.

  // The provider's global state might be already initialized. Let's try to get the
  // global state associated with the provider first.
  if (!SWRGlobalState.has(provider)) {
    const opts = mergeObjects(defaultConfigOptions, options)

    // If there's no global state bound to the provider, create a new one with the
    // new mutate function.
    const EVENT_REVALIDATORS = Object.create(null)

    const mutate = internalMutate.bind(UNDEFINED, provider) as ScopedMutator
    let unmount = noop

    const tagKeys: Record<string, Set<string>> = Object.create(null)
    const keyTags: Record<string, Set<string>> = Object.create(null)
    const registerTags = (key: string, tags: string[]) => {
      const previousTags = keyTags[key]
      if (previousTags) {
        for (const tag of previousTags) {
          const keys = tagKeys[tag]
          keys.delete(key)
          if (!keys.size) delete tagKeys[tag]
        }
      }

      const nextTags = new Set(tags)
      if (nextTags.size) {
        keyTags[key] = nextTags
        for (const tag of nextTags) {
          const keys = tagKeys[tag] || new Set<string>()
          tagKeys[tag] = keys
          keys.add(key)
        }
      } else {
        delete keyTags[key]
      }
    }
    // One gate per cache bounds the whole tag fan-out. Without it a tag
    // attached to thousands of keys would flatten into thousands of
    // simultaneous requests and exhaust the browser connection pool.
    const tagConcurrencyGate = createConcurrencyGate(
      normalizeTagConcurrency(options?.tagRevalidationConcurrency)
    )
    // Per-key promises for tag revalidations still in flight. Overlapping
    // refreshes that touch the same key (the same tag fired twice, or keys
    // shared by several tags) join the running work and reuse its result.
    const tagKeyRevalidations = new Map<string, Promise<unknown>>()
    // Whole-tag runs currently settling, so concurrent calls for one tag
    // share a single batched run instead of flattening the key set again.
    const tagRevalidationRuns = new Map<
      string,
      Promise<Array<any | undefined>>
    >()

    const revalidateTagKey = (key: string): Promise<any | undefined> => {
      const inFlight = tagKeyRevalidations.get(key)
      if (inFlight) return inFlight as Promise<any | undefined>

      // The gate keeps the peak in-flight count at the configured limit;
      // the rejection handler isolates a single key failure so the rest of
      // the batch still runs and the aggregate promise always settles.
      const task = tagConcurrencyGate
        .run(() => internalMutate(provider, key))
        .then(
          value => value,
          () => undefined
        )
      tagKeyRevalidations.set(key, task)
      task.then(
        () => tagKeyRevalidations.delete(key),
        () => tagKeyRevalidations.delete(key)
      )
      return task
    }

    const revalidateTag: TagRevalidator = tag => {
      const keys = tagKeys[tag]
      if (!keys || keys.size === 0) return Promise.resolve([])

      const runningRun = tagRevalidationRuns.get(tag)
      if (runningRun) return runningRun

      // `tagKeys` stores a Set, but deduplicate explicitly so the batch is
      // always a unique key list regardless of how it is collected.
      const uniqueKeys = [...new Set(keys)]
      const run = Promise.all(uniqueKeys.map(revalidateTagKey))

      tagRevalidationRuns.set(tag, run)
      run.then(
        () => tagRevalidationRuns.delete(tag),
        () => tagRevalidationRuns.delete(tag)
      )
      return run
    }

    const subscriptions: Record<string, ((current: any, prev: any) => void)[]> =
      Object.create(null)
    const subscribe = (
      key: string,
      callback: (current: any, prev: any) => void
    ) => {
      const subs = subscriptions[key] || []
      subscriptions[key] = subs

      subs.push(callback)
      return () => {
        const index = subs.indexOf(callback)
        if (index >= 0) {
          // O(1): swap with the last element and pop
          subs[index] = subs[subs.length - 1]
          subs.pop()
        }
      }
    }
    const setter = (key: string, value: any, prev: any) => {
      provider.set(key, value)
      const subs = subscriptions[key]
      if (subs) {
        for (const fn of subs) {
          fn(value, prev)
        }
      }
    }

    const unload: Unloader = unloadOptions => {
      const state = SWRGlobalState.get(provider) as GlobalState
      const [, MUTATION, FETCH, PRELOAD] = state
      const ts = getTimestamp()

      // Bump the unload generation so in-flight writes that bypass the
      // request markers (e.g. `useSWRInfinite` page responses) know to
      // discard themselves when they resolve.
      state[8]++

      // Invalidate all in-flight requests and mutations first, so nothing
      // that resolves after this point can write back to the cache: fetches
      // fail the concurrent request marker check, and mutations fail the
      // timestamp race check. Mutation timestamps are overwritten instead of
      // deleted because ongoing mutations read them on resolution.
      for (const key in FETCH) delete FETCH[key]
      for (const key in PRELOAD) delete PRELOAD[key]
      for (const key in MUTATION) MUTATION[key] = [ts, ts]
      for (const tag in tagKeys) delete tagKeys[tag]
      for (const key in keyTags) delete keyTags[key]
      tagKeyRevalidations.clear()
      tagRevalidationRuns.clear()

      // Delete all entries — including the special `useSWRInfinite` and
      // `useSWRSubscription` keys — and notify the subscribers of each key
      // so mounted hooks re-render with the empty cache. Subscribers receive
      // the same empty state object that cache reads resolve to for missing
      // entries.
      const emptyState = {}
      for (const key of [...provider.keys()]) {
        const prev = provider.get(key)
        provider.delete(key)
        const subs = subscriptions[key]
        if (subs) {
          for (const fn of subs) {
            fn(emptyState, prev)
          }
        }
      }

      // The unload event runs last so the fresh requests it may start are
      // not invalidated by the cleanup above. It always fires — even without
      // revalidation — and to every hook on the key, so each one can drop
      // the previous data kept by `keepPreviousData`. Only the first hook
      // revalidates, consistent with how mutations revalidate a key.
      const revalidate = !unloadOptions || unloadOptions.revalidate !== false
      for (const key in EVENT_REVALIDATORS) {
        const revalidators = EVENT_REVALIDATORS[key]
        for (let i = 0; i < revalidators.length; i++) {
          revalidators[i](revalidateEvents.UNLOAD_EVENT, {
            revalidate: revalidate && !i
          })
        }
      }
    }

    const initProvider = () => {
      if (!SWRGlobalState.has(provider)) {
        // Update the state if it's new, or if the provider has been extended.
        SWRGlobalState.set(provider, [
          EVENT_REVALIDATORS,
          Object.create(null),
          Object.create(null),
          Object.create(null),
          mutate,
          setter,
          subscribe,
          unload,
          0,
          registerTags,
          revalidateTag
        ])
        if (!IS_SERVER) {
          // When listening to the native events for auto revalidations,
          // we intentionally put a delay (setTimeout) here to make sure they are
          // fired after immediate JavaScript executions, which can be
          // React's state updates.
          // This avoids some unnecessary revalidations such as
          // https://github.com/vercel/swr/issues/1680.
          const releaseFocus = opts.initFocus(
            setTimeout.bind(
              UNDEFINED,
              revalidateAllKeys.bind(
                UNDEFINED,
                EVENT_REVALIDATORS,
                revalidateEvents.FOCUS_EVENT
              )
            )
          )
          const releaseReconnect = opts.initReconnect(
            setTimeout.bind(
              UNDEFINED,
              revalidateAllKeys.bind(
                UNDEFINED,
                EVENT_REVALIDATORS,
                revalidateEvents.RECONNECT_EVENT
              )
            )
          )
          unmount = () => {
            // eslint-disable-next-line @typescript-eslint/no-unused-expressions
            releaseFocus && releaseFocus()
            // eslint-disable-next-line @typescript-eslint/no-unused-expressions
            releaseReconnect && releaseReconnect()
            // When un-mounting, we need to remove the cache provider from the state
            // storage too because it's a side-effect. Otherwise, when re-mounting we
            // will not re-register those event listeners.
            SWRGlobalState.delete(provider)
          }
        }
      }
    }
    initProvider()

    // This is a new provider, we need to initialize it and setup DOM events
    // listeners for `focus` and `reconnect` actions.

    // We might want to inject an extra layer on top of `provider` in the future,
    // such as key serialization, auto GC, etc.
    // For now, it's just a `Map` interface without any modifications.
    return [provider, mutate, initProvider, unmount, unload, revalidateTag]
  }

  const state = SWRGlobalState.get(provider) as GlobalState
  return [provider, state[4], UNDEFINED, UNDEFINED, state[7], state[10]]
}
