"use client";

import Link from "next/link";
import { useState } from "react";
import { allocator } from "@/domain/allocation/LargestRemainderAllocator";
import { formatMinorNumber } from "@/domain/money/Currency";
import { PageShell } from "../components/Shell";
import { Card, Field, Notice } from "../components/ui";
import { toMinor } from "../format";

const PEOPLE = [
  { id: "you", name: "You (paid)" },
  { id: "anne", name: "Anne" },
  { id: "mark", name: "Mark" },
];
const currency = "PHP";
const pesos = (minor: bigint) => `₱${formatMinorNumber(minor, currency)}`;

/** An isolated local preview, with no event, identity, or save API. */
export function QuickSplitDemo() {
  const [amount, setAmount] = useState("2,400");
  const [selected, setSelected] = useState(PEOPLE.map(({ id }) => id));
  const minor = toMinor(amount, currency);
  const valid = minor !== null && BigInt(minor) > 0n && selected.length > 0;
  const shares = valid ? allocator.allocate(BigInt(minor), selected.map((key) => ({ key, weight: 1 }))) : null;

  return (
    <PageShell title="Try a sample split">
      <div className="space-y-4">
        <Notice tone="info" title="Sample only">
          Change the amount or who shares it to see the result, nothing is saved
        </Notice>
        <Card className="space-y-4">
          <h2 className="text-[20px] font-bold">Dinner with friends</h2>
          <Field label="Dinner total (PHP)">
            {(field) => <input {...field} className="field" inputMode="decimal" maxLength={16} value={amount} onChange={(event) => setAmount(event.target.value)} />}
          </Field>
          <fieldset className="space-y-2">
            <legend className="mb-2 font-semibold">Who shares this expense?</legend>
            {PEOPLE.map(({ id, name }) => (
              <label key={id} className="flex min-h-11 items-center gap-3 rounded-xl bg-surface-2 px-3 py-2">
                <input type="checkbox" className="size-5 shrink-0 accent-[var(--violet)]" checked={selected.includes(id)}
                  onChange={(event) => setSelected((current) => event.target.checked ? PEOPLE.map((person) => person.id).filter((key) => key === id || current.includes(key)) : current.filter((key) => key !== id))} />
                <span className="flex-1">{name}</span>
                {shares?.has(id) && <strong className="tnum">{pesos(shares.get(id)!)}</strong>}
              </label>
            ))}
          </fieldset>
          <p role="status" className="text-[15px] text-muted">
            {minor === null || BigInt(minor) <= 0n ? "Enter a positive dinner total"
              : !selected.length ? "Choose at least one person to see their share"
                : `${pesos(BigInt(minor))} across ${selected.length} ${selected.length === 1 ? "person" : "people"}`}
          </p>
        </Card>
        <Link href="/quick-split" prefetch={false} className="btn btn-primary w-full">Start my own split</Link>
      </div>
    </PageShell>
  );
}
