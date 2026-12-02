import { OBJECT, isUndefined } from './shared'

// use WeakMap to store the object->key mapping for values that have no
// serializable content, so the objects can be garbage collected.
// WeakMap uses a hashtable under the hood, so the lookup
// complexity is almost O(1).
const table = new WeakMap<object, number | string>()

const getTypeName = (value: any) => OBJECT.prototype.toString.call(value)

const isObjectTypeName = (typeName: string, type: string) =>
  typeName === `[object ${type}]`

// counter of the key
let counter = 0

const getOpaqueId = (arg: object): string => {
  let result = table.get(arg)
  if (!result) {
    result = ++counter + '~'
    table.set(arg, result)
  }
  return result as string
}

// A stable hash implementation that supports:
// - Fast and ensures unique hash properties
// - Handles unserializable values
// - Handles object key ordering
// - Generates short results
//
// This is not a serialization function, and the result is not guaranteed to be
// parsable.
export const stableHash = (arg: any, stack?: Map<object, number>): string => {
  const type = typeof arg
  const typeName = getTypeName(arg)
  const isDate = isObjectTypeName(typeName, 'Date')
  const isRegex = isObjectTypeName(typeName, 'RegExp')
  const isPlainObject = isObjectTypeName(typeName, 'Object')
  const isMap = isObjectTypeName(typeName, 'Map')
  const isSet = isObjectTypeName(typeName, 'Set')
  let result: any
  let index: any

  if (
    OBJECT(arg) === arg &&
    !isDate &&
    !isRegex &&
    (Array.isArray(arg) || isPlainObject || isMap || isSet)
  ) {
    // Track only the current recursion path. Hashing the same object again
    // after it has changed must produce a different key, so objects can't be
    // permanently cached by identity. The path is also used to stop circular
    // references from recursing forever.
    if (stack && stack.has(arg)) {
      return '^' + stack.get(arg)
    }
    const currentStack = stack || new Map<object, number>()
    currentStack.set(arg, currentStack.size)

    if (Array.isArray(arg)) {
      // Array.
      result = '@'
      for (index = 0; index < arg.length; index++) {
        result += stableHash(arg[index], currentStack) + ','
      }
    } else if (isPlainObject) {
      // Object, sort keys.
      result = '#'
      const keys = OBJECT.keys(arg).sort()
      while (!isUndefined((index = keys.pop() as string))) {
        if (!isUndefined(arg[index])) {
          result += index + ':' + stableHash(arg[index], currentStack) + ','
        }
      }
    } else if (isSet) {
      // Set values are unordered. Hash each value independently and sort the
      // resulting strings so equal contents produce the same key.
      const values: string[] = []
      arg.forEach((value: any) => {
        values.push(stableHash(value, currentStack))
      })
      values.sort()
      result = '%'
      for (index = 0; index < values.length; index++) {
        result += values[index] + ','
      }
    } else if (isMap) {
      // Map entries are normalized by their hashed key/value pairs. Sorting
      // makes insertion order irrelevant while keeping the key in the string.
      const entries: string[] = []
      arg.forEach((value: any, key: any) => {
        entries.push(
          stableHash(key, currentStack) + ':' + stableHash(value, currentStack)
        )
      })
      entries.sort()
      result = '&'
      for (index = 0; index < entries.length; index++) {
        result += entries[index] + ','
      }
    }
    currentStack.delete(arg)
  } else if (OBJECT(arg) === arg && !isDate && !isRegex) {
    // Functions and other objects without serializable content are identified
    // by reference.
    result = getOpaqueId(arg)
  } else {
    result = isDate
      ? arg.toJSON()
      : type == 'symbol'
        ? arg.toString()
        : type == 'string'
          ? JSON.stringify(arg)
          : '' + arg
  }

  return result
}
