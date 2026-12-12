"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { SegmentedChoice } from "../components/ui";
import { applyThemeChoice, readThemeChoice, THEME_CHOICES, THEME_STORAGE_KEY, writeThemeChoice, type ThemeChoice } from "./theme";

/* Appearance on this device (D75): the choice, the picker, and keeping <html> in step. */

const LABEL: Record<ThemeChoice, string> = { system: "Match my phone", light: "Light", dark: "Dark" };
const OPTIONS = THEME_CHOICES.map((value) => ({ value, label: LABEL[value] }));

let current: ThemeChoice | null = null;
const listeners = new Set<() => void>();

function deviceStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // blocked (cookies off): the choice lasts until the page closes
  }
}

function getThemeChoice(): ThemeChoice {
  if (current === null) current = readThemeChoice(deviceStorage());
  return current;
}

function show(choice: ThemeChoice) {
  current = choice;
  applyThemeChoice(document, choice);
  for (const listener of listeners) listener();
}

export function setThemeChoice(choice: ThemeChoice) {
  writeThemeChoice(deviceStorage(), choice);
  show(choice);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The choice on this device; "Match my phone" while rendering on the server and hydrating. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, getThemeChoice, () => "system");
}

/**
 * Rendered once in the root layout. The inline script already applied the saved
 * choice before the first paint; this puts it back if React resets <html> and
 * <head> (its development remount, or a client render of the whole page after
 * an error), and follows a choice made in another tab.
 */
export function ThemeSync() {
  useLayoutEffect(() => {
    applyThemeChoice(document, getThemeChoice());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) show(readThemeChoice(deviceStorage()));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return null;
}

/** Match my phone, Light or Dark, as a radio group. Kept on this device only. */
export function AppearancePicker({ className }: { className?: string }) {
  const choice = useThemeChoice();
  return <SegmentedChoice legend="Appearance" options={OPTIONS} value={choice} onChange={setThemeChoice} className={className} />;
}
