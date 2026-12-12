"use client";

import { useState } from "react";
import { ActionError, Button, Field, Sheet } from "../components/ui";
import { useInlineAction } from "./EventContext";

type SaveReason = (reason: string) => Promise<unknown>;

/** A correction or reversal keeps its original target and version while the person types. */
export function ReasonAction({ label, title, warning, confirm, success, save, correction = false }: {
  label: string;
  title: string;
  warning: string;
  confirm: string;
  success: string;
  save: SaveReason;
  correction?: boolean;
}) {
  const [request, setRequest] = useState<{ save: SaveReason } | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const { run, error, clearError } = useInlineAction();
  const reason = draft.replace(/\s+/g, " ").trim();
  const limit = correction ? 300 : 200;
  const valid = reason.length >= 3 && reason.length <= limit;

  return (
    <>
      <Button full={correction} variant="tonal" className={correction ? "" : "mt-2"} onClick={() => {
        setDraft("");
        clearError();
        setRequest({ save });
      }}>
        {label}
      </Button>
      {request && (
        <Sheet open title={title} onClose={() => { if (!saving) setRequest(null); }} footer={
          <div className="space-y-2">
            <ActionError message={error} />
            <Button full variant="danger" disabled={!valid} busyLabel="Saving…" onClick={async () => {
              setSaving(true);
              const result = await run(() => request.save(reason), success);
              setSaving(false);
              if (result !== undefined) setRequest(null);
              return result;
            }}>
              {confirm}
            </Button>
          </div>
        }>
          <div className="space-y-4">
            <p className="text-[15px] text-muted">{warning}</p>
            <Field label="Reason" hint={`Enter 3 to ${limit} characters`}>
              {(field) => (
                <textarea {...field} className="field min-h-24" maxLength={limit} disabled={saving} value={draft}
                  onChange={(e) => { setDraft(e.target.value); clearError(); }} />
              )}
            </Field>
          </div>
        </Sheet>
      )}
    </>
  );
}
