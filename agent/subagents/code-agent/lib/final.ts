/**
 * The one result of one of eve's own file or shell tools. Their type allows a stream of results,
 * which a wrapper of ours has to read to the end; eve's `bash`, `read_file` and `grep` return one.
 */
function isStream<T>(value: T | AsyncIterable<T>): value is AsyncIterable<T> {
  return value instanceof Object && Symbol.asyncIterator in value;
}

export async function oneResult<T>(
  value: Promise<T | AsyncIterable<T>> | T | AsyncIterable<T>
): Promise<T> {
  const settled = await value;
  if (!isStream(settled)) return settled;
  let last: T | undefined;
  for await (const item of settled) last = item;
  if (last === undefined) throw new Error("The tool returned no result.");
  return last;
}
