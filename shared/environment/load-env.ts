/**
 * Loads the layered env files before a script runs (round 3b, W6; decision WCF4), in place of
 * `--env-file-if-exists=.env.local`: `tsx --import ./shared/environment/load-env.ts <script>`, or
 * `node --import ./shared/environment/load-env.ts`. What the shell already set wins; the rest comes
 * from `layerEnv` (`layers.ts`). A bot file holding more than its wiring stops the script, naming
 * the keys and never their values. Nothing is printed otherwise: not a name, not a value.
 */
import { applyLayeredEnv } from "./process.ts";
import { layerEnv, readLayers } from "./layers.ts";

applyLayeredEnv(layerEnv(readLayers(process.cwd())).values);
