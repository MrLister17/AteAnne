import { QuickSplit } from "@/ui/quick-split/QuickSplit";

export const metadata = { title: "Quick split" };

export default async function QuickSplitPage({ searchParams }: { searchParams: Promise<{ event?: string | string[] }> }) {
  const { event } = await searchParams;
  const eventId = typeof event === "string" && /^[a-z0-9]{1,40}$/i.test(event) ? event : "";
  return <QuickSplit initialEvent={eventId} />;
}
