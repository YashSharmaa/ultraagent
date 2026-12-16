import { defineSandbox } from "eve/sandbox";
import { BlobSandbox } from "@agent/lib/media/blob-sandbox";

export const environment = BlobSandbox.environment();

export default defineSandbox(() => environment.open());
