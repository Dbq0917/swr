/**
 * @jest-environment @edge-runtime/jest-environment
 */
import { unstable_serialize } from 'swr'
import { stableHash } from 'swr/_internal'

describe('SWR - unstable_serialize', () => {
  it('should serialize arguments correctly', async () => {
    expect(unstable_serialize([])).toBe('')
    expect(unstable_serialize(null)).toBe('')
    expect(unstable_serialize('key')).toBe('key')
    expect(unstable_serialize([1, { foo: 2, bar: 1 }, ['a', 'b', 'c']])).toBe(
      stableHash([1, { foo: 2, bar: 1 }, ['a', 'b', 'c']])
    )
  })

  it('should use the current content of a key object', () => {
    const filter: any = { page: 1, status: 'open' }
    const firstPage = unstable_serialize(filter)

    filter.page = 2
    const secondPage = unstable_serialize(filter)

    expect(firstPage).not.toBe(secondPage)
    expect(secondPage).toBe(unstable_serialize({ status: 'open', page: 2 }))

    filter.filters = { page: 1 }
    const firstFilteredPage = unstable_serialize(filter)
    filter.filters.page = 2
    expect(unstable_serialize(filter)).not.toBe(firstFilteredPage)
  })

  it('should return the same key for structurally equal arguments', () => {
    expect(unstable_serialize([1, { foo: 2, bar: 1 }, ['a', 'b', 'c']])).toBe(
      unstable_serialize([1, { bar: 1, foo: 2 }, ['a', 'b', 'c']])
    )
  })

  it('should serialize Map and Set by their contents', () => {
    expect(unstable_serialize(new Set([1, 2]))).toBe(
      unstable_serialize(new Set([2, 1]))
    )
    expect(unstable_serialize(new Map([['a', 1]]))).toBe(
      unstable_serialize(new Map([['a', 1]]))
    )
    expect(
      unstable_serialize(
        new Map([
          ['a', 1],
          ['b', 2]
        ])
      )
    ).toBe(
      unstable_serialize(
        new Map([
          ['b', 2],
          ['a', 1]
        ])
      )
    )

    const set = new Set([1])
    const first = unstable_serialize(set)
    set.add(2)
    expect(unstable_serialize(set)).not.toBe(first)
  })

  it('should not merge explicit null values with missing values', () => {
    expect(unstable_serialize([{ filter: null }])).not.toBe(
      unstable_serialize([{}])
    )
    expect(unstable_serialize([{ filter: null }])).not.toBe(
      unstable_serialize([{ filter: undefined }])
    )
  })

  it('should handle circular references', () => {
    const a: any = { page: 1 }
    a.self = a
    const b: any = { page: 1 }
    b.self = b

    expect(() => unstable_serialize(a)).not.toThrow()
    expect(unstable_serialize(a)).toBe(unstable_serialize(b))

    const set: Set<any> = new Set()
    set.add(set)
    expect(() => unstable_serialize(set)).not.toThrow()
  })
})
