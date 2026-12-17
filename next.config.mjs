/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // better-sqlite3 and sharp are native modules — keep them external to the
  // server bundle so the .node binaries resolve from node_modules at runtime.
  // handlebars does dynamic requires that webpack cannot trace.
  serverExternalPackages: ["better-sqlite3", "sharp", "handlebars"],
  // Nothing here uses next/image, but the optimizer behind /_next/image is on
  // by default, answers without a session (the middleware does not cover it)
  // and hands whatever it is pointed at to the image decoders. That is an
  // unauthenticated parser for no benefit — switch it off.
  images: { unoptimized: true },
  // A checkout can sit inside another one (git worktrees do), and Next would
  // otherwise guess the root from whichever lockfile it finds first.
  outputFileTracingRoot: import.meta.dirname,
  // The assembler reads .hbs files off disk; make sure they are traced.
  outputFileTracingIncludes: {
    "/**": ["./src/server/templates/**/*.hbs"],
  },
  experimental: {
    // Reference images are allowed up to 5 MB and GIF slots 1 MB; the default
    // server-action body limit is 1 MB and answers 413 above it.
    serverActions: { bodySizeLimit: "6mb" },
  },
};
export default nextConfig;
