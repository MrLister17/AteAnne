import { describe, expect, it } from "vitest";
import { parseQuickSplitDraft } from "@/domain/receipt/QuickSplitDraft";

describe("parseQuickSplitDraft", () => {
  it("finds the amount and people in a common English phrase", () => {
    expect(parseQuickSplitDraft("Dinner ₱2,400 with Anne and Mark")).toEqual({
      label: "Dinner",
      amount: "2400",
      currency: "PHP",
      payer: null,
      participants: ["me", "Anne", "Mark"],
      peopleCount: null,
      treat: false,
      amountIssue: null,
    });
    expect(parseQuickSplitDraft("Jollibee 1,250 me Anne Mark")).toMatchObject({
      label: "Jollibee", amount: "1250", participants: ["me", "Anne", "Mark"],
    });
  });

  it("understands Taglish participant hints and treats", () => {
    expect(parseQuickSplitDraft("grab 380 hati kami ni Anne at Liza Marie")).toMatchObject({
      label: "grab", amount: "380", participants: ["me", "Anne", "Liza Marie"],
    });
    expect(parseQuickSplitDraft("Snacks 250 libre ko")).toMatchObject({
      label: "Snacks", amount: "250", payer: "me", participants: ["me"], treat: true,
    });
  });

  it("leaves the payer and unnamed people for the user to resolve", () => {
    expect(parseQuickSplitDraft("Anne paid hotel 6,000 for 4.")).toMatchObject({
      label: "hotel", amount: "6000", payer: "Anne", peopleCount: 4, participants: [],
    });
    expect(parseQuickSplitDraft("Lunch 360 paid by Anne split between Mark and Jo")).toMatchObject({
      label: "Lunch", amount: "360", payer: "Anne", participants: ["Mark", "Jo"],
    });
  });

  it("keeps currency and exact decimals through the editable amount", () => {
    expect(parseQuickSplitDraft("Coffee 203.05 THB with Anne")).toMatchObject({ currency: "THB", amount: "203.05" });
    expect(parseQuickSplitDraft("Lunch 2400", "JPY")).toMatchObject({ currency: "JPY", amount: "2400" });
    expect(parseQuickSplitDraft("€ .25 tip")).toMatchObject({ label: "tip", currency: "EUR", amount: "0.25" });
  });

  it("keeps unresolved amounts editable without selecting an arbitrary amount", () => {
    for (const text of ["Lunch 350 and coffee 100", "Room 101 ₱1,200"]) {
      expect(parseQuickSplitDraft(text)).toMatchObject({ amount: null, amountIssue: "ambiguous" });
    }
    for (const text of ["Lunch 0", "Lunch 12,00.45", "Lunch 1.234", "Lunch -₱500", "Lunch - ₱500", "Lunch 1000000.01", "Lunch ¥500.25", "Lunch USD 500 PHP"]) {
      expect(parseQuickSplitDraft(text)).toMatchObject({ amount: null, amountIssue: "invalid" });
    }
    expect(parseQuickSplitDraft("Hotel for 4")).toMatchObject({ label: "Hotel", peopleCount: 4, amount: null, amountIssue: "missing" });
  });
});
