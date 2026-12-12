/**
 * Appearance (D75): "Match my phone" (the default), "Light" or "Dark".
 *
 * The choice lives on this device only (localStorage, never sent to the server).
 * "Match my phone" stores nothing: CSS follows the phone by itself through
 * `prefers-color-scheme`, and the root layout's per-scheme theme-color metas do
 * the same for the browser bar, so it works even before any script runs.
 * A chosen theme sets `data-theme` on <html> (globals.css then applies that
 * theme's tokens and `color-scheme`, even against the phone's setting) and puts
 * a theme-color meta of its own in front of the per-scheme ones.
 *
 * THEME_SCRIPT applies a saved choice while the page is still being parsed, so
 * the first paint already has the right theme. It must stay in step with
 * `applyThemeChoice`; tests/unit/theme.test.ts runs both and compares them.
 * This module has no React or browser globals, so the server layout can import it.
 */

export type ThemeChoice = "system" | "light" | "dark";
export type Theme = "light" | "dark";

/** In the order the picker shows them. */
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

/** localStorage key; no entry means "Match my phone". */
export const THEME_STORAGE_KEY = "ateanne:theme";

/** The page background in each theme (globals.css `--bg`), which the browser bar matches. */
export const THEME_COLOR: Readonly<Record<Theme, string>> = { light: "#fbf7f2", dark: "#15121b" };

/** Marks the theme-color meta this module adds, so it is the only one it ever changes or removes. */
export const THEME_COLOR_ATTRIBUTE = "data-theme-color";

/** "#15121b" → "rgb(21, 18, 27)". */
export function hexToRgb(hex: string): string {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`Expected a #rrggbb colour, got ${hex}`);
  return `rgb(${match.slice(1).map((part) => parseInt(part, 16)).join(", ")})`;
}

/**
 * The browser bar colour for a chosen theme, written as rgb() on purpose.
 * When React mounts the layout's theme-color metas it adopts an existing <meta>
 * whose name and content match (it doesn't compare `media`), so the added meta
 * must never spell a colour the way the layout does, or React would claim it
 * and could later remove it under our feet.
 */
export const THEME_COLOR_OVERRIDE: Readonly<Record<Theme, string>> = {
  light: hexToRgb(THEME_COLOR.light),
  dark: hexToRgb(THEME_COLOR.dark),
};

/** Anything stored or passed in that isn't "light" or "dark" means "Match my phone". */
export function parseThemeChoice(value: unknown): ThemeChoice {
  return value === "light" || value === "dark" ? value : "system";
}

/** The theme the screen shows for a choice, given whether the phone is set to dark. */
export function resolveTheme(choice: ThemeChoice, phoneIsDark: boolean): Theme {
  return choice === "system" ? (phoneIsDark ? "dark" : "light") : choice;
}

/** The saved choice, or "Match my phone" when nothing is saved or storage is blocked. */
export function readThemeChoice(storage: Pick<Storage, "getItem"> | null | undefined): ThemeChoice {
  try {
    return parseThemeChoice(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

/**
 * Saves the choice on this device ("Match my phone" removes the entry). Returns
 * false when storage is blocked: the choice then lasts until the page is closed.
 */
export function writeThemeChoice(storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined, choice: ThemeChoice): boolean {
  if (!storage) return false;
  try {
    if (choice === "system") storage.removeItem(THEME_STORAGE_KEY);
    else storage.setItem(THEME_STORAGE_KEY, choice);
    return true;
  } catch {
    return false;
  }
}

/** Shows a choice: `data-theme` on <html> and this module's theme-color meta. Safe to call again with the same choice. */
export function applyThemeChoice(doc: Document, choice: ThemeChoice): void {
  const root = doc.documentElement;
  let meta = doc.head.querySelector(`meta[${THEME_COLOR_ATTRIBUTE}]`);
  if (choice === "system") {
    root.removeAttribute("data-theme");
    meta?.remove();
    return;
  }
  root.setAttribute("data-theme", choice);
  if (!meta) {
    meta = doc.createElement("meta");
    meta.setAttribute("name", "theme-color");
    meta.setAttribute(THEME_COLOR_ATTRIBUTE, "");
  }
  meta.setAttribute("content", THEME_COLOR_OVERRIDE[choice]);
  // The browser uses the first theme-color meta that applies, so this one goes first.
  if (doc.head.firstChild !== meta) doc.head.prepend(meta);
}

const js = (value: string) => JSON.stringify(value);

/** Runs in <head> during parsing (root layout): the same as `applyThemeChoice(document, readThemeChoice(localStorage))` on a fresh page. */
export const THEME_SCRIPT =
  "(function(){try{" +
  `var c=localStorage.getItem(${js(THEME_STORAGE_KEY)});` +
  'if(c!=="light"&&c!=="dark")return;' +
  'var d=document,m=d.createElement("meta");' +
  'd.documentElement.setAttribute("data-theme",c);' +
  'm.setAttribute("name","theme-color");' +
  `m.setAttribute(${js(THEME_COLOR_ATTRIBUTE)},"");` +
  `m.setAttribute("content",c==="dark"?${js(THEME_COLOR_OVERRIDE.dark)}:${js(THEME_COLOR_OVERRIDE.light)});` +
  "d.head.prepend(m)" +
  "}catch(e){}})()";
