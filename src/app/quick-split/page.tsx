import { QuickSplit } from "@/ui/quick-split/QuickSplit";
import { QuickSplitDemo } from "@/ui/quick-split/QuickSplitDemo";

export const metadata = { title: "Split one expense" };

export default async function QuickSplitPage({ searchParams }: { searchParams: Promise<{ event?: string | string[]; demo?: string | string[] }> }) {
  const { event, demo } = await searchParams;
  if (demo === "1") return <QuickSplitDemo />;
  const eventId = typeof event === "string" && /^[a-z0-9]{1,40}$/i.test(event) ? event : "";
  return <QuickSplit initialEvent={eventId} />;
}
