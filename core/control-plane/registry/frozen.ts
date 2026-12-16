/**
 * A deep copy of the registry's data that nothing can change afterwards (decision PRG93). The
 * registry's words are data a caller hands it (the deployed seeds, the database's rows): a view
 * that kept the caller's own objects would mint whatever words were written into one of them later,
 * so a snapshot, the cached source and the deployed seeds each keep a copy of their own, frozen all
 * the way down. Strings are copied as they are, so every word reaches the model byte for byte.
 */

function frozenAll<T>(value: T): T {
  if (value instanceof Object && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozenAll(inner);
  }
  return value;
}

/** A structured clone of plain data (objects, arrays, strings, numbers), frozen at every level. */
export function frozenCopy<T>(value: T): T {
  return frozenAll(structuredClone(value));
}
