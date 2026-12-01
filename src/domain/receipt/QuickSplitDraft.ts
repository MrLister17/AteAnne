import { CURRENCIES, HOME_CURRENCY, isCurrency, minorToInput, parseMajor } from "../money/Currency";
import { MAX_RECEIPT_CENTAVOS } from "../money/Money";

export interface QuickSplitDraft {
  label: string;
  /** Editable major-unit amount, with no currency or grouping separator. */
  amount: string | null;
  currency: string;
  /** Unverified name hint, or "me" for the person using the composer. */
  payer: string | null;
  /** Unverified name hints. An empty array leaves participant selection to the composer. */
  participants: string[];
  peopleCount: number | null;
  treat: boolean;
  amountIssue: "missing" | "ambiguous" | "invalid" | null;
}

const currencyTokens = new Map(CURRENCIES.flatMap(({ code, symbol }) => [[code.toUpperCase(), code], [symbol.toUpperCase(), code]]));
currencyTokens.set("$", "USD");
currencyTokens.set("PESO", "PHP");
currencyTokens.set("PESOS", "PHP");
const tokenPattern = Array.from(currencyTokens.keys())
  .sort((left, right) => right.length - left.length)
  .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const amountPattern = new RegExp(
  `(?<sign>[+-]\\s*)?(?:(?<prefix>${tokenPattern})\\s*)?(?<number>(?:[+-]\\s*)?(?:\\d(?:[\\d.,]*\\d)?|\\.\\d+))(?:\\s*(?<suffix>${tokenPattern}))?(?![\\p{L}\\p{N}]|[.,]\\d)`,
  "giu",
);
const amountInput = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
const embeddedAmount = /[\p{L}\p{N}.]$/u;
const treatPhrase = /\b(?:libre ko(?:\s+ito)?|my treat)\b/i;
const countPhrase = /\b(?:for|split(?:\s+among)?|hati(?:\s+sa)?)\s+(\d{1,3})(?:\s+(?:people|persons|pax|tao|ways))?(?![\p{L}\p{N}]|[.,]\d|\s*[%₱])/iu;
const namesPhrase = /(?:^|\s)(hati kami ni|hati (?:kami )?(?:with|ni|kina|kay)|(?:split )?(?:with|between|among)|for|para (?:kay|kina))\s+/i;
const payerPhrase = /(?:^|\s)(?:paid by|binayaran ni|bayad ni)\s+/i;
const participantSeparators = /\s*(?:,|&|\/|\band\b|\bat\b|\btsaka\b|\bsaka\b)\s*/iu;

function clean(value: string): string {
  return value.trim().replace(/^[,;:–—\s]+|[.,;:!?–—\s]+$/g, "").trim();
}

function nameHint(value: string): string {
  const name = clean(value).replace(/^(?:si|ni)\s+/i, "");
  return /^(?:me|i|myself|you|ako|ko)$/i.test(name) ? "me" : name;
}

function participantHints(value: string, bare: boolean): string[] {
  const names = bare && !participantSeparators.test(value) && /^(?:me|ako)\s+/i.test(value)
    ? clean(value).split(/\s+/)
    : value.split(participantSeparators);
  const distinct = new Map<string, string>();
  for (const name of names.map(nameHint).filter(Boolean)) {
    distinct.set(name.toLowerCase(), distinct.get(name.toLowerCase()) ?? name);
  }
  return [...distinct.values()];
}

/** Interpret only common one-expense phrases. Names, defaults and all money are reviewed before saving. */
export function parseQuickSplitDraft(input: string, defaultCurrency = HOME_CURRENCY): QuickSplitDraft {
  const line = input.trim().replace(/\s+/g, " ");
  const treat = treatPhrase.test(line);
  const withNoTreat = line.replace(treatPhrase, " ");
  const count = countPhrase.exec(withNoTreat);
  const body = withNoTreat.replace(countPhrase, " ").trim();
  const candidates = [...body.matchAll(amountPattern)].filter(({ index }) => !embeddedAmount.test(body.slice(0, index)));
  const first = candidates[0];
  const last = candidates.at(-1);
  const prefix = currencyTokens.get(first?.groups?.prefix?.toUpperCase() ?? "");
  const suffix = currencyTokens.get(first?.groups?.suffix?.toUpperCase() ?? "");
  const currency = prefix ?? suffix ?? (isCurrency(defaultCurrency) ? defaultCurrency : HOME_CURRENCY);

  let amount: string | null = null;
  let amountIssue: QuickSplitDraft["amountIssue"] = "missing";
  if (candidates.length > 1) {
    amountIssue = "ambiguous";
  } else if (first?.groups) {
    amountIssue = "invalid";
    const raw = first.groups.number;
    const normalized = raw.startsWith(".") ? `0${raw}` : raw;
    if (!first.groups.sign && !(prefix && suffix && prefix !== suffix) && amountInput.test(normalized)) {
      try {
        const minor = parseMajor(normalized, currency);
        if (minor > 0n && minor <= MAX_RECEIPT_CENTAVOS) {
          amount = minorToInput(minor, currency);
          amountIssue = null;
        }
      } catch {
        // The editable amount remains blank if the currency cannot represent this value.
      }
    }
  }

  let before = first ? body.slice(0, first.index).trim() : body;
  let after = last ? body.slice(last.index + last[0].length).trim() : "";
  const leadingPayer = /^(.{1,80}?)\s+(?:paid(?:\s+for)?|nagbayad(?:\s+ng)?)\b\s*/i.exec(before);
  let payer = leadingPayer ? nameHint(leadingPayer[1]) : null;
  if (leadingPayer) before = before.slice(leadingPayer[0].length);

  const trailingPayer = payerPhrase.exec(after);
  if (trailingPayer) {
    const payerEnd = trailingPayer.index + trailingPayer[0].length;
    const payerText = after.slice(payerEnd);
    const nextPhrase = namesPhrase.exec(payerText);
    payer = nameHint(payerText.slice(0, nextPhrase?.index));
    after = `${after.slice(0, trailingPayer.index)} ${nextPhrase ? payerText.slice(nextPhrase.index) : ""}`.trim();
  }

  // Name clauses usually follow the amount. A leading amount can still be followed by a label.
  const names = namesPhrase.exec(after);
  const nameText = names ? after.slice(names.index + names[0].length) : before ? after : "";
  const participants = participantHints(nameText, !names);
  if (names && /with|^hati kami ni$/i.test(names[1]) && !participants.includes("me")) participants.unshift("me");
  const labelEnd = names ? after.slice(0, names.index) : before ? "" : after;

  return {
    label: clean([before, labelEnd].filter(Boolean).join(" ")),
    amount,
    currency,
    payer: treat ? "me" : payer || null,
    participants: treat ? ["me"] : participants,
    peopleCount: count ? Number(count[1]) : null,
    treat,
    amountIssue,
  };
}
