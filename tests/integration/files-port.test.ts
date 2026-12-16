/**
 * The one files-port suite, run against both `files` adapters, each behind its own fake vendor
 * (decision GRF7). Nothing here reaches Google or Microsoft.
 */
import { googleDriveDefinition } from "@adapters/files/google-drive/definition";
import { microsoftGraphFilesDefinition } from "@adapters/files/microsoft-graph/definition";
import { FakeGoogleDrive } from "@tests/helpers/fake-google-drive";
import { FakeMicrosoftGraph } from "@tests/helpers/fake-microsoft-graph";
import { describeFilesPortSuite } from "@tests/helpers/files-port-suite";

const deps = (handle: (request: Request) => Promise<Response>) => ({
  env: {},
  now: () => 1_000,
  routeFor: () => ({ model: "none" }),
  fetch: (input: RequestInfo | URL, init?: RequestInit) =>
    handle(new Request(input, init)),
});

const google = { accessToken: "ya29.suite", provider: "google" as const };
describeFilesPortSuite("google-drive", {
  world: () => {
    const fake = new FakeGoogleDrive({ accepts: () => true });
    return {
      port: googleDriveDefinition.create(deps((r) => fake.handle(r))),
      access: google,
    };
  },
  refused: () => {
    const fake = new FakeGoogleDrive({ accepts: () => false });
    return {
      port: googleDriveDefinition.create(deps((r) => fake.handle(r))),
      access: google,
    };
  },
  scopeless: () => {
    const fake = new FakeGoogleDrive({
      accepts: () => true,
      withoutScope: () => true,
    });
    return {
      port: googleDriveDefinition.create(deps((r) => fake.handle(r))),
      access: google,
    };
  },
});

const microsoft = { accessToken: "EwB.suite", provider: "microsoft" as const };
const graphWith = (
  options: ConstructorParameters<typeof FakeMicrosoftGraph>[0]
) => {
  const fake = new FakeMicrosoftGraph(options);
  return {
    port: microsoftGraphFilesDefinition.create(deps((r) => fake.handle(r))),
    access: microsoft,
  };
};
describeFilesPortSuite("microsoft-graph", {
  world: () => graphWith({ accepts: () => true }),
  refused: () => graphWith({ accepts: () => false }),
  scopeless: () => graphWith({ accepts: () => true, withoutScope: () => true }),
});
