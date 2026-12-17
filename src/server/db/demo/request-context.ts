/**
 * What a script gets in place of Next's request context, so it can call the
 * app's server actions as a signed-in person. `seed-demo.ts` resolves
 * `next/headers` and `next/cache` to this module, as the tests do with
 * `vi.mock`: `signIn` sets the session cookie here and every action reads it.
 */
const jar = new Map<string, string>();

export async function cookies() {
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  };
}

/** Nothing is cached outside a running app. */
export function revalidatePath(): void {}
