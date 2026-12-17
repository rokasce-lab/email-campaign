import { Note } from "@/components/note";
import { Button } from "@aurora-reactkit/components/button";
import { Input } from "@aurora-reactkit/components/input";
import { redirect } from "next/navigation";
import { getCurrentUser, signIn } from "@/server/auth";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  if (await getCurrentUser()) redirect("/campaigns");
  const { error } = await searchParams;

  async function attempt(formData: FormData) {
    "use server";
    const user = await signIn(
      String(formData.get("email") ?? ""),
      String(formData.get("password") ?? ""),
    );
    if (!user) redirect("/login?error=1");
    redirect("/campaigns");
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6">
      <h1 className="headingSm">Content Factory</h1>
      <p className="mt-1 bodySm text-tertiary">
        Campaign content workflow — brief to approved HTML.
      </p>

      <form action={attempt} className="card mt-6 space-y-4 p-5">
        {error && (
          <Note role="alert" tone="critical">
            Email or password is incorrect.
          </Note>
        )}
        <div className="space-y-1">
          <label className="label" htmlFor="email">Email</label>
          <Input id="email" name="email" type="email" required size="sm" autoComplete="username" />
        </div>
        <div className="space-y-1">
          <label className="label" htmlFor="password">Password</label>
          <Input id="password" name="password" type="password" required size="sm" autoComplete="current-password" />
        </div>
        <Button type="submit" variant="accent" size="sm" className="w-full">Sign in</Button>
      </form>

      <p className="mt-4 bodyXs text-tertiary">
        Local accounts for now. Company SSO swaps in behind the same interface
        once the IdP registration lands.
      </p>
    </main>
  );
}
