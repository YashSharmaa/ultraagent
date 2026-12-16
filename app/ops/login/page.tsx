import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Alert, AlertDescription } from "@web/components/ui/alert";
import { Button } from "@web/components/ui/button";
import { Input } from "@web/components/ui/input";
import { Label } from "@web/components/ui/label";
import controlPlane from "@config/control-plane";
import {
  operatorCookie,
  operatorToken,
  readOperatorSession,
} from "@shared/identity/operator-access";

export const metadata: Metadata = {
  title: `${controlPlane.product.name} operator console`,
  robots: { index: false, follow: false },
};

function isSignedIn(cookie: string | undefined) {
  return readOperatorSession(cookie, Date.now()) !== undefined;
}

/** Nothing about any user account applies here, and a user's session opens nothing. */
export default async function OperatorLoginPage({
  searchParams,
}: PageProps<"/ops/login">) {
  if (!operatorToken()) notFound();
  const jar = await cookies();
  if (isSignedIn(jar.get(operatorCookie.name)?.value)) redirect("/ops");
  const { error } = await searchParams;
  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-8 text-foreground">
      <section className="w-full max-w-sm space-y-6">
        <div className="space-y-2">
          <h1 className="type-page-title">Operator console</h1>
          <p className="type-supporting-body text-muted-foreground">
            For whoever holds this deployment&apos;s operator token. It reads,
            and a change to a prompt also takes a founder&apos;s own sign-in. A
            session lasts 30 minutes, and everything you open or change is
            recorded.
          </p>
        </div>
        {error === "denied" ? (
          <Alert variant="destructive">
            <AlertDescription>That token is not the one.</AlertDescription>
          </Alert>
        ) : null}
        <form action="/ops/session" className="space-y-4" method="post">
          <div className="space-y-2">
            <Label htmlFor="operator-token">Operator token</Label>
            <Input
              autoComplete="off"
              id="operator-token"
              name="token"
              required
              type="password"
            />
          </div>
          <Button type="submit">Sign in</Button>
        </form>
      </section>
    </main>
  );
}
