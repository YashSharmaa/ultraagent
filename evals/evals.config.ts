import { defineEvalConfig } from "eve/evals";
import { judgeModel } from "./judge-model";

export default defineEvalConfig({
  // Our own judge route, through the dev market's port, and no gateway.
  judge: { model: judgeModel() },
  maxConcurrency: 4,
  timeoutMs: 180_000,
});
