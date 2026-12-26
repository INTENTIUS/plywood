/** A value with only the parts a test names. Arrays and functions keep their shape; a list's items may be partial too. */
type Part<T> = T extends (...args: never[]) => unknown ? T : T extends readonly (infer I)[] ? readonly Part<I>[] : T extends object ? { [K in keyof T]?: Part<T[K]> } : T;
type FakeFunction<F> = F extends (...args: infer A) => infer R ? (...args: A) => R extends Promise<infer P> ? Promise<Part<P>> : Part<R> : F;

/** The functions of a chant module a fake may answer: chant's own parameters, and the part of each answer the test needs. */
export type FakeParts<T> = { [K in keyof T]?: FakeFunction<T[K]> };

/**
 * A fake of a chant module from the functions a test calls. Each is checked
 * against chant's own name and parameters, so a change of chant's types fails
 * here. A function left out is undefined, so a call to it fails by name.
 */
export function fakeOf<T>(parts: FakeParts<T>): T {
  return parts as unknown as T;
}
