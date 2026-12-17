"use client";

import { Button } from "@aurora-reactkit/components/button";
import { errorMessage } from "@/lib/error-message";

/**
 * The last line of defence: an error nothing caught. Shows the message when
 * it was meant for the person (see `lib/error-message.ts`) and offers a retry,
 * instead of Next's blank default screen.
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto max-w-lg p-8">
      <div className="card space-y-3 p-6">
        <h1 className="headingSm">Something went wrong</h1>
        <p className="bodySm">{errorMessage(error)}</p>
        <div className="flex gap-2">
          <Button type="button" variant="accent" size="sm" onClick={() => reset()}>
            Try again
          </Button>
          <Button asChild variant="neutral" appearance="outline" size="sm">
            <a href="/campaigns">Back to campaigns</a>
          </Button>
        </div>
      </div>
    </main>
  );
}
