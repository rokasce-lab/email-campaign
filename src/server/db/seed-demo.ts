/**
 * Demo seed: one campaign carried through all five steps to Output, and one
 * stopped at Copywriter review, both built through the app's own server
 * actions. Campaigns that already exist are left as they are, so it is safe to
 * rerun. Run after `npm run seed:admin`.
 *
 *   npm run seed:demo
 *
 * The actions read the session cookie through `next/headers` and call
 * `revalidatePath` from `next/cache`, which only work inside a request. Both
 * resolve to ./demo/request-context.ts here, so the imports below are dynamic:
 * they must load after the hook is in place.
 */
import { registerHooks } from "node:module";

const requestContext = new URL("./demo/request-context.ts", import.meta.url).href;
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "next/headers" || specifier === "next/cache"
      ? { url: requestContext, shortCircuit: true }
      : nextResolve(specifier, context),
});

const { seedDemo } = await import("./demo/seed");
await seedDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
