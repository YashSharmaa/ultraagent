import { defineParentSandbox } from "eve/sandbox";

/**
 * The worker's own sandbox, the blob store's (`agent/sandbox.ts`), shared. A declared subagent with
 * no file here gets the framework's default instead, and a production build made where no Docker
 * runs records no provider for that at all. The framework stores a picture a tool hands the model in
 * the session's sandbox, so with none there `computer_action`'s screenshot reached the model as a
 * note in its place (decision HX25). Shared, it is kept where the worker's other files
 * are, under a name nobody can work out, and goes when the worker's session does. It still has no
 * shell: `spawn` refuses, so no script a model wrote runs here either (BW3).
 */
export default defineParentSandbox();
