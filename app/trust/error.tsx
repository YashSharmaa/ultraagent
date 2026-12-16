"use client";

import { publicPages } from "@config/public-pages";

const { unavailable } = publicPages.trust;

/**
 * A claim is only as good as what is running, so a page that could not ask makes none. It has
 * no older copy to show, and it does not say why: the server's log does.
 */
export default function TrustError() {
  return (
    <main className="mx-auto grid min-h-48 w-full max-w-3xl place-content-center gap-2 px-4 py-8 text-center">
      <h1 className="type-card-title">{unavailable.title}</h1>
      <p className="type-supporting-body text-muted-foreground">
        {unavailable.body}
      </p>
    </main>
  );
}
