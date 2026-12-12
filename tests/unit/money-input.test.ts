/**
 * Edge cases for typed and read amounts. Every money box in the app goes
 * through `parseMajor` (or `Money.parsePesos` for scanned receipts), so a
 * string that parses to the wrong number is a wrong bill.
 */
import { describe, expect, it } from "vitest";
import { Money } from "@/domain/money/Money";
import { minorToInput, parseMajor, stripGrouping } from "@/domain/money/Currency";
import { EntryMath } from "@/domain/receipt/EntryMath";
import { parseQuickSplitDraft } from "@/domain/receipt/QuickSplitDraft";

const parsers: [string, (s: string) => bigint][] = [
  ["parseMajor PHP", (s) => parseMajor(s, "PHP")],
  ["parseMajor THB", (s) => parseMajor(s, "THB")],
  ["Money.parsePesos", (s) => Money.parsePesos(s).centavos],
];

describe("typed amounts", () => {
  it.each(parsers)("%s refuses anything that is not a plain decimal", (_name, parse) => {
    const bad = ["1e3", "1E3", "0.001", "-0", "-5", "+5", "0x10", "1_000", "12.", ".", "", " ", "NaN", "Infinity", "１２", "١٢", "٣.٥", "12 34", "1.2.3", "--1"];
    for (const s of bad) expect(() => parse(s), JSON.stringify(s)).toThrow();
  });

  it.each(parsers)("%s trims spaces and keeps exact centavos", (_name, parse) => {
    expect(parse(" 12 ")).toBe(1200n);
    expect(parse("\t12\n")).toBe(1200n);
    expect(parse("0.01")).toBe(1n);
    expect(parse("0.1")).toBe(10n);
    expect(parse("0")).toBe(0n);
    expect(parse("0.00")).toBe(0n);
    expect(parse("1,000,000")).toBe(100_000_000n);
    expect(parse("999,999.99")).toBe(99_999_999n);
  });

  // A decimal comma ("12,50", from a phone keypad set to another region) used to
  // have its comma deleted and become 1,250.00: a hundred times the price.
  it.each(parsers)("%s treats commas only as thousands separators", (_name, parse) => {
    for (const s of ["12,50", "12,5", "1,2", "1,,000", ",100", "100,", "1,00,000", "1234,567", "1,234,56"]) {
      expect(() => parse(s), JSON.stringify(s)).toThrow();
    }
    expect(parse("1,234")).toBe(123_400n);
    expect(parse("1,234.5")).toBe(123_450n);
    expect(parse("12,345,678.90")).toBe(1_234_567_890n);
  });

  it("allows a space after the peso sign on scanned amounts too", () => {
    expect(Money.parsePesos("₱ 12").centavos).toBe(1200n);
    expect(Money.parsePesos("php 1,234.50").centavos).toBe(123_450n);
    expect(parseMajor("₱ 12", "PHP")).toBe(1200n);
  });

  it("zero-decimal currencies refuse fractions but accept .00", () => {
    expect(parseMajor("12,000", "JPY")).toBe(12_000n);
    expect(parseMajor("¥ 500.00", "JPY")).toBe(500n);
    for (const s of ["12,00", "1.5", "0.01", "12,5"]) expect(() => parseMajor(s, "JPY"), s).toThrow();
  });

  it("parse → minorToInput → parse is the identity for every bound value we generate", () => {
    let seed = 99;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (const code of ["PHP", "JPY", "THB", "IDR"]) {
      for (let i = 0; i < 300; i++) {
        const minor = BigInt(next() % 100_000_001);
        expect(parseMajor(minorToInput(minor, code), code)).toBe(minor);
      }
    }
  });

  it("stripGrouping leaves non-grouped text alone", () => {
    expect(stripGrouping("1,234.5")).toBe("1234.5");
    expect(stripGrouping("12,50")).toBe("12,50");
    expect(stripGrouping("abc")).toBe("abc");
  });

  it("the documented bound is inclusive and one centavo over is refused", () => {
    expect(Money.parsePesos("1,000,000.00").assertWithin().centavos).toBe(100_000_000n);
    expect(() => Money.parsePesos("1,000,000.01").assertWithin()).toThrow(/between/);
    // Very large inputs still parse exactly (no float rounding) before the bound check.
    expect(Money.parsePesos("999999999.99").centavos).toBe(99_999_999_999n);
    expect(parseMajor("9999999999.99", "PHP")).toBe(999_999_999_999n);
  });

  it("wire format round-trips 19-digit values exactly (beyond Number.MAX_SAFE_INTEGER)", () => {
    for (const s of ["9007199254740993", "-9007199254740993", "999999999999999999"]) {
      expect(Money.fromWire(s).toWire()).toBe(BigInt(s).toString());
    }
    for (const s of ["1e3", " 1", "1 ", "0x1", "١", "12.5", "", "+1"]) expect(() => Money.fromWire(s), s).toThrow();
    expect(() => Money.of(0.1)).toThrow();
    expect(() => Money.of(2 ** 53)).toThrow();
  });
});

describe("percent entry", () => {
  it("accepts 0–100 with up to 2 decimals and nothing else", () => {
    expect(EntryMath.parsePercent(" 5 % ")).toBe(500n);
    expect(EntryMath.parsePercent("100")).toBe(10_000n);
    for (const s of ["100.01", "-0", "1e1", "0.001", "", "%", "５", "10,5"]) expect(EntryMath.parsePercent(s), s).toBeNull();
  });

  it("percentOf rounds half up and never goes negative", () => {
    expect(EntryMath.percentOf(1n, "50")).toBe(1n); // 0.5 → 1
    expect(EntryMath.percentOf(1n, "49.99")).toBe(0n);
    expect(EntryMath.percentOf(0n, "100")).toBe(0n);
    expect(EntryMath.percentOf(100_000_000n, "100")).toBe(100_000_000n);
    expect(EntryMath.percentOf(-1n, "10")).toBeNull();
  });
});

describe("quick split amounts", () => {
  it("never turns odd number text into an amount", () => {
    for (const s of ["Lunch 1e3", "Lunch 0.001", "Lunch -0", "Lunch ١٢٣", "Lunch １２３", "Pizza 1000000.01", "Coffee 1.5.5", "Lunch 12,34", "Lunch 12,50"]) {
      expect(parseQuickSplitDraft(s).amount, s).toBeNull();
    }
  });

  it("keeps the smallest and largest valid amounts exact", () => {
    expect(parseQuickSplitDraft("Candy 0.01").amount).toBe("0.01");
    expect(parseQuickSplitDraft("Rent 1,000,000").amount).toBe("1000000");
    expect(parseQuickSplitDraft("Coffee .5").amount).toBe("0.50");
  });
});
