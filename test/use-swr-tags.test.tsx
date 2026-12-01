import { act, screen } from '@testing-library/react'
import useSWR, {
  revalidateTag as globalRevalidateTag,
  SWRConfig,
  unload as globalUnload,
  useSWRConfig
} from 'swr'
import type { TagRevalidator, Unloader } from 'swr'
import { createKey, renderWithConfig, renderWithGlobalCache } from './utils'

describe('useSWR - tags', () => {
  it('revalidates every key associated with a tag', async () => {
    const projectKey = createKey()
    const favoriteKey = createKey()
    const unrelatedKey = createKey()
    let revalidateTag!: TagRevalidator
    let version = 0
    const calls: Record<string, number> = {}
    const fetcher = (key: string) => {
      calls[key] = (calls[key] || 0) + 1
      return `${key}:${version}`
    }

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      const { data: projects } = useSWR(projectKey, fetcher, {
        tags: ['projects'],
        dedupingInterval: 0
      })
      const { data: favorites } = useSWR(favoriteKey, fetcher, {
        tags: ['projects'],
        dedupingInterval: 0
      })
      const { data: unrelated } = useSWR(unrelatedKey, fetcher, {
        tags: ['other'],
        dedupingInterval: 0
      })
      return (
        <>
          <div>projects:{projects}</div>
          <div>favorites:{favorites}</div>
          <div>unrelated:{unrelated}</div>
        </>
      )
    }

    renderWithConfig(<Page />)
    await screen.findByText(`projects:${projectKey}:0`)
    await screen.findByText(`favorites:${favoriteKey}:0`)
    await screen.findByText(`unrelated:${unrelatedKey}:0`)

    version = 1
    await act(() => revalidateTag('projects'))

    await screen.findByText(`projects:${projectKey}:1`)
    await screen.findByText(`favorites:${favoriteKey}:1`)
    screen.getByText(`unrelated:${unrelatedKey}:0`)
    expect(calls).toEqual({
      [projectKey]: 2,
      [favoriteKey]: 2,
      [unrelatedKey]: 1
    })
  })

  it('exposes a tag revalidator for the default cache', async () => {
    const key = createKey()
    const tag = createKey()
    let fetcherCalls = 0

    function Page() {
      const { data } = useSWR(key, () => ++fetcherCalls, {
        tags: [tag],
        dedupingInterval: 0
      })
      return <div>data:{data}</div>
    }

    renderWithGlobalCache(<Page />)
    await screen.findByText('data:1')
    await act(() => globalRevalidateTag(tag))
    await screen.findByText('data:2')
    act(() => globalUnload({ revalidate: false }))
  })

  it('resolves tag functions when the fetcher settles', async () => {
    const key = createKey()
    let revalidateTag!: TagRevalidator
    let currentTag = 'old'
    let fetcherCalls = 0
    let resolve!: (data: string) => void
    const firstResponse = new Promise<string>(_resolve => {
      resolve = _resolve
    })

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      const { data } = useSWR(
        key,
        () => {
          fetcherCalls++
          return fetcherCalls === 1 ? firstResponse : 'updated'
        },
        { tags: () => [currentTag], dedupingInterval: 0 }
      )
      return <div>data:{data}</div>
    }

    renderWithConfig(<Page />)
    currentTag = 'new'
    await act(async () => resolve('initial'))
    await screen.findByText('data:initial')

    await act(() => revalidateTag('old'))
    expect(fetcherCalls).toBe(1)

    await act(() => revalidateTag('new'))
    await screen.findByText('data:updated')
    expect(fetcherCalls).toBe(2)
  })

  it("replaces a key's tag associations after a later fetch", async () => {
    const key = createKey()
    let revalidateTag!: TagRevalidator
    let currentTag = 'old'
    let fetcherCalls = 0

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      const { data } = useSWR(key, () => ++fetcherCalls, {
        tags: () => [currentTag],
        dedupingInterval: 0
      })
      return <div>data:{data}</div>
    }

    renderWithConfig(<Page />)
    await screen.findByText('data:1')

    currentTag = 'new'
    await act(() => revalidateTag('old'))
    await screen.findByText('data:2')

    await act(() => revalidateTag('old'))
    expect(fetcherCalls).toBe(2)

    await act(() => revalidateTag('new'))
    await screen.findByText('data:3')
  })

  it('associates a key when its fetcher rejects', async () => {
    const key = createKey()
    let revalidateTag!: TagRevalidator
    let shouldFail = true
    let fetcherCalls = 0

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      const { data, error } = useSWR(
        key,
        () => {
          fetcherCalls++
          if (shouldFail) throw new Error('failed')
          return 'recovered'
        },
        {
          tags: ['resource'],
          shouldRetryOnError: false,
          dedupingInterval: 0
        }
      )
      return <div>{error ? error.message : `data:${data}`}</div>
    }

    renderWithConfig(<Page />)
    await screen.findByText('failed')

    shouldFail = false
    await act(() => revalidateTag('resource'))
    await screen.findByText('data:recovered')
    expect(fetcherCalls).toBe(2)
  })

  it('makes the association available to settlement callbacks', async () => {
    const key = createKey()
    let revalidateTag!: TagRevalidator
    let fetcherCalls = 0
    let invalidated = false

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      const { data } = useSWR(key, () => ++fetcherCalls, {
        tags: ['resource'],
        dedupingInterval: 0,
        onSuccess: () => {
          if (!invalidated) {
            invalidated = true
            void revalidateTag('resource')
          }
        }
      })
      return <div>data:{data}</div>
    }

    renderWithConfig(<Page />)
    await screen.findByText('data:2')
    expect(fetcherCalls).toBe(2)
  })

  it('scopes tag revalidation to the current cache provider', async () => {
    const keyA = createKey()
    const keyB = createKey()
    let revalidateTagA!: TagRevalidator
    let revalidateTagB!: TagRevalidator
    let callsA = 0
    let callsB = 0

    function Item({ cache }: { cache: 'a' | 'b' }) {
      const config = useSWRConfig()
      if (cache === 'a') revalidateTagA = config.revalidateTag
      else revalidateTagB = config.revalidateTag
      const { data } = useSWR(
        cache === 'a' ? keyA : keyB,
        () => (cache === 'a' ? ++callsA : ++callsB),
        { tags: ['shared'], dedupingInterval: 0 }
      )
      return (
        <div>
          {cache}:{data}
        </div>
      )
    }

    renderWithConfig(
      <>
        <SWRConfig value={{ provider: () => new Map() }}>
          <Item cache="a" />
        </SWRConfig>
        <SWRConfig value={{ provider: () => new Map() }}>
          <Item cache="b" />
        </SWRConfig>
      </>
    )
    await screen.findByText('a:1')
    await screen.findByText('b:1')

    await act(() => revalidateTagA('shared'))
    await screen.findByText('a:2')
    expect(callsB).toBe(1)

    await act(() => revalidateTagB('shared'))
    await screen.findByText('b:2')
  })

  it('clears tag associations on unload', async () => {
    const key = createKey()
    let revalidateTag!: TagRevalidator
    let unload!: Unloader
    let fetcherCalls = 0

    function Page() {
      const config = useSWRConfig()
      revalidateTag = config.revalidateTag
      unload = config.unload
      const { data } = useSWR(key, () => ++fetcherCalls, {
        tags: ['resource'],
        dedupingInterval: 0
      })
      return <div>data:{data}</div>
    }

    renderWithConfig(<Page />)
    await screen.findByText('data:1')

    act(() => unload({ revalidate: false }))
    screen.getByText('data:')
    await act(() => revalidateTag('resource'))
    expect(fetcherCalls).toBe(1)
  })

  it('does not restore associations when a request settles after unload', async () => {
    const key = createKey()
    let revalidateTag!: TagRevalidator
    let unload!: Unloader
    let fetcherCalls = 0
    let resolve!: (data: string) => void
    const response = new Promise<string>(_resolve => {
      resolve = _resolve
    })

    function Page() {
      const config = useSWRConfig()
      revalidateTag = config.revalidateTag
      unload = config.unload
      const { data } = useSWR(
        key,
        () => {
          fetcherCalls++
          return response
        },
        { tags: ['resource'], dedupingInterval: 0 }
      )
      return <div>data:{data}</div>
    }

    renderWithConfig(<Page />)
    screen.getByText('data:')
    act(() => unload({ revalidate: false }))
    await act(async () => resolve('late'))

    await act(() => revalidateTag('resource'))
    expect(fetcherCalls).toBe(1)
    screen.getByText('data:')
  })

  it('limits concurrent tag revalidation to the configured cap and finishes every key', async () => {
    const keyCount = 12
    const concurrency = 4
    const delay = 20
    const tag = createKey()
    const keys = Array.from({ length: keyCount }, () => createKey())

    let revalidateTag!: TagRevalidator
    let version = 0
    let active = 0
    let peak = 0
    let completed = 0
    const calls: string[] = []

    const fetcher = (key: string) => {
      calls.push(key)
      active += 1
      peak = Math.max(peak, active)
      return new Promise<string>(resolve => {
        setTimeout(() => {
          active -= 1
          completed += 1
          resolve(`${key}:v${version}`)
        }, delay)
      })
    }

    function TaggedItem({ k }: { k: string }) {
      const { data } = useSWR(k, fetcher, {
        tags: [tag],
        dedupingInterval: 0
      })
      return <div>{data}</div>
    }

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      return (
        <>
          {keys.map(k => (
            <TaggedItem key={k} k={k} />
          ))}
        </>
      )
    }

    renderWithConfig(<Page />, {
      tagRevalidationConcurrency: concurrency
    })

    // Wait for the initial mount wave to settle, then reset the probe so it
    // only measures the tag-triggered batch.
    await Promise.all(keys.map(k => screen.findByText(`${k}:v0`)))
    active = 0
    peak = 0
    completed = 0
    calls.length = 0

    version = 1
    await act(async () => {
      await revalidateTag(tag)
    })

    expect(peak).toBeLessThanOrEqual(concurrency)
    // The gate is a real sliding window: four requests overlap, so the batch
    // is neither unbounded nor degraded to a serial queue.
    expect(peak).toBe(concurrency)
    expect(completed).toBe(keyCount)
    expect(calls).toHaveLength(keyCount)
    await Promise.all(keys.map(k => screen.findByText(`${k}:v1`)))
  })

  it('isolates a failing key so the rest of the tag batch still settles', async () => {
    const tag = createKey()
    const goodKeyA = createKey()
    const goodKeyB = createKey()
    const badKey = createKey()
    const allKeys = [goodKeyA, goodKeyB, badKey]

    let revalidateTag!: TagRevalidator
    let version = 0
    const calls: Record<string, number> = {}

    const fetcher = (key: string) => {
      calls[key] = (calls[key] || 0) + 1
      if (key === badKey) return Promise.reject(new Error('tag-boom'))
      return Promise.resolve(`fresh:${key}:v${version}`)
    }

    function TaggedItem({ k }: { k: string }) {
      const { data, error } = useSWR(k, fetcher, {
        tags: [tag],
        shouldRetryOnError: false,
        dedupingInterval: 0
      })
      return <div>{error ? `error:${error.message}` : data}</div>
    }

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      return (
        <>
          {allKeys.map(k => (
            <TaggedItem key={k} k={k} />
          ))}
        </>
      )
    }

    renderWithConfig(<Page />, { tagRevalidationConcurrency: 2 })
    await screen.findByText(`fresh:${goodKeyA}:v0`)
    await screen.findByText(`fresh:${goodKeyB}:v0`)
    await screen.findByText('error:tag-boom')

    version = 1
    await act(async () => {
      const results = await revalidateTag(tag)
      expect(results).toHaveLength(allKeys.length)
    })

    await screen.findByText(`fresh:${goodKeyA}:v1`)
    await screen.findByText(`fresh:${goodKeyB}:v1`)
    expect(screen.getAllByText('error:tag-boom')).toHaveLength(1)
    expect(calls[goodKeyA]).toBe(2)
    expect(calls[goodKeyB]).toBe(2)
    expect(calls[badKey]).toBe(2)
  })

  it('reuses the in-flight result when overlapping tag refreshes share a key', async () => {
    const tagA = createKey()
    const tagB = createKey()
    // More keys than the gate cap so some work is still queued when the
    // second overlapping refresh is initiated.
    const keys = Array.from({ length: 6 }, () => createKey())

    let revalidateTag!: TagRevalidator
    const calls: Record<string, number> = {}
    let releaseRefresh: () => void = () => {}
    const refreshGate = new Promise<void>(resolve => {
      releaseRefresh = resolve
    })
    let armed = false

    const fetcher = (key: string) => {
      calls[key] = (calls[key] || 0) + 1
      if (!armed) return Promise.resolve('initial')
      return refreshGate.then(() => 'refreshed')
    }

    function TaggedItem({ k }: { k: string }) {
      const { data } = useSWR(k, fetcher, {
        tags: [tagA, tagB],
        dedupingInterval: 0
      })
      return (
        <div>
          {k}:{data}
        </div>
      )
    }

    function Page() {
      revalidateTag = useSWRConfig().revalidateTag
      return (
        <>
          {keys.map(k => (
            <TaggedItem key={k} k={k} />
          ))}
        </>
      )
    }

    renderWithConfig(<Page />, { tagRevalidationConcurrency: 2 })
    await Promise.all(keys.map(k => screen.findByText(`${k}:initial`)))

    armed = true
    await act(async () => {
      const firstRun = revalidateTag(tagA)
      const secondRun = revalidateTag(tagB)
      releaseRefresh()
      await Promise.all([firstRun, secondRun])
    })

    for (const key of keys) {
      expect(calls[key]).toBe(2)
      await screen.findByText(`${key}:refreshed`)
    }
  })
})
