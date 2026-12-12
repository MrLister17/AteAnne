import Link from "next/link";
import { Icon } from "@/ui/components/Icon";

export const metadata = { title: "Not found" };

/** A wrong or old link lands here with a way back, instead of the framework's bare 404. */
export default function NotFound() {
  return (
    <main className="safe-top safe-bottom mx-auto w-full max-w-[520px] px-4 pt-16 text-center" data-testid="not-found">
      <Icon name="info" size={40} className="mx-auto text-muted" />
      <h1 className="mt-4 text-[22px] font-bold">This page doesn’t exist</h1>
      <p className="mt-2 text-muted">The link may be old or mistyped, so go back to your events or join with a code</p>
      <div className="mt-6 grid gap-2">
        <Link href="/" className="btn btn-primary w-full">
          All events
        </Link>
        <Link href="/join" className="btn btn-secondary w-full">
          Join with a code
        </Link>
      </div>
    </main>
  );
}
