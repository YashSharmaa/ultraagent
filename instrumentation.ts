/** Next runs this once when a server starts, and never during a build. */
export async function register() {
  // Next replaces this exact expression at build, which is what lets the Edge
  // bundle drop the Node-only imports below. A helper or env module would defeat it.
  // oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- Next's documented runtime check must be this literal expression.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootControlPlane } = await import("@compose/production");
    // The web app samples its own resources as `web` (observability plan 3.6).
    await bootControlPlane({ serviceClass: "web" });
  }
}
