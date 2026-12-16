/**
 * A preload (`tsx --import`) for a script that lives outside the repository: the workspace jobs'
 * fixture maker kept outside git (`fixture-maker.ts`). A package its own files
 * import is found from this tree's root, as if they sat in it, so the maker runs on the packages of
 * the tree that runs it, whatever `node_modules` sits beside it: in v0.33.20's gate 3 the maker
 * could not find `fflate`, since the `node_modules` beside it linked to a removed checkout (B4X11,
 * SXR3I-88). A file inside the tree or inside any `node_modules` (a
 * package's own imports) resolves as Node resolves it, as do paths, URLs, Node's own modules and a
 * package's `#` imports.
 */
import { isBuiltin, registerHooks } from "node:module";
import { sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** This tree's root, three folders above this file, as Node names it (links resolved), with its `/`. */
const tree = fileURLToPath(new URL("../../../", import.meta.url));
/** Where Node starts looking when the tree's own root imports a package. */
const fromTheTree = pathToFileURL(`${tree}package.json`).href;

/** A package's name (`fflate`, `@scope/name/part`): not a path, a URL, a `#` import or Node's own. */
const namesPackage = (specifier: string) =>
  !/^(?:[./#]|[a-z][a-z\d+.-]*:)/iu.test(specifier) && !isBuiltin(specifier);

/** A file of a script outside the tree, and not of a package. */
const outsideTheTree = (parentURL: string | undefined) => {
  if (parentURL?.startsWith("file:") !== true) return false;
  const path = fileURLToPath(parentURL);
  return !path.startsWith(tree) && !path.split(sep).includes("node_modules");
};

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    namesPackage(specifier) && outsideTheTree(context.parentURL)
      ? nextResolve(specifier, { ...context, parentURL: fromTheTree })
      : nextResolve(specifier, context),
});
