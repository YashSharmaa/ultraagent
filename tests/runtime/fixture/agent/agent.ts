import { defineAgent } from "eve";
import { fixtureModel } from "./lib/model";
import { assertLayersResolve } from "./lib/layers";

assertLayersResolve();

export default defineAgent({ defaultTools: false, model: fixtureModel(false) });
