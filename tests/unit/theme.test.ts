/** Appearance choice (D75): Match my phone, Light or Dark, kept on this device only. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import {
  applyThemeChoice,
  hexToRgb,
  parseThemeChoice,
  readThemeChoice,
  resolveTheme,
  THEME_CHOICES,
  THEME_COLOR,
  THEME_COLOR_ATTRIBUTE,
  THEME_COLOR_OVERRIDE,
  THEME_SCRIPT,
  THEME_STORAGE_KEY,
  writeThemeChoice,
} from "@/ui/theme/theme";

/* ------------------------------------------------------------ a tiny stand-in for the DOM */

class FakeElement {
  readonly attributes = new Map<string, string>();
  parent: FakeHead | null = null;
  constructor(readonly tagName: string) {}
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
}

class FakeHead extends FakeElement {
  readonly children: FakeElement[] = [];
  get firstChild() {
    return this.children[0] ?? null;
  }
  append(element: FakeElement) {
    element.remove();
    element.parent = this;
    this.children.push(element);
  }
  prepend(element: FakeElement) {
    element.remove();
    element.parent = this;
    this.children.unshift(element);
  }
  /** Only the one selector the theme code uses: `meta[attribute]`. */
  querySelector(selector: string) {
    const attribute = /^meta\[([\w-]+)\]$/.exec(selector)?.[1];
    if (!attribute) throw new Error(`unsupported selector ${selector}`);
    return this.children.find((c) => c.tagName === "meta" && c.hasAttribute(attribute)) ?? null;
  }
}

/** A page as the root layout serves it: the two per-scheme theme-color metas, nothing chosen yet. */
function fakePage() {
  const head = new FakeHead("head");
  for (const [scheme, color] of Object.entries(THEME_COLOR)) {
    const meta = new FakeElement("meta");
    meta.setAttribute("name", "theme-color");
    meta.setAttribute("content", color);
    meta.setAttribute("media", `(prefers-color-scheme: ${scheme})`);
    head.append(meta);
  }
  const doc = { documentElement: new FakeElement("html"), head, createElement: (tag: string) => new FakeElement(tag) };
  return { doc, asDocument: doc as unknown as Document };
}

/** What the browser and the tests care about: <html data-theme> and every theme-color meta, in order. */
function snapshot(page: ReturnType<typeof fakePage>) {
  return {
    theme: page.doc.documentElement.getAttribute("data-theme"),
    metas: page.doc.head.children.map((m) => Object.fromEntries(m.attributes)),
  };
}

/** The browser's rule: the first theme-color meta whose media applies. */
function browserBarColour(page: ReturnType<typeof fakePage>, phoneIsDark: boolean) {
  const phone = phoneIsDark ? "(prefers-color-scheme: dark)" : "(prefers-color-scheme: light)";
  const meta = page.doc.head.children.find((m) => m.getAttribute("name") === "theme-color" && [null, phone].includes(m.getAttribute("media")));
  return meta?.getAttribute("content") ?? null;
}

function memoryStorage(initial?: string) {
  const values = new Map<string, string>(initial === undefined ? [] : [[THEME_STORAGE_KEY, initial]]);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

const blockedStorage = {
  getItem: (): string | null => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

/* ------------------------------------------------------------ the choice */

describe("theme choice (D75)", () => {
  it("offers Match my phone first, then Light and Dark", () => {
    expect(THEME_CHOICES).toEqual(["system", "light", "dark"]);
  });

  it("reads only light and dark as a choice; anything else means Match my phone", () => {
    expect(parseThemeChoice("light")).toBe("light");
    expect(parseThemeChoice("dark")).toBe("dark");
    for (const other of [null, undefined, "", "system", "Dark", "LIGHT", "blue", 1, {}]) expect(parseThemeChoice(other)).toBe("system");
  });

  it("Match my phone follows the phone, and Light or Dark win over it", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("is saved on this device under one key, and Match my phone saves nothing", () => {
    const storage = memoryStorage();
    expect(writeThemeChoice(storage, "dark")).toBe(true);
    expect([...storage.values]).toEqual([[THEME_STORAGE_KEY, "dark"]]);
    expect(readThemeChoice(storage)).toBe("dark");
    expect(writeThemeChoice(storage, "light")).toBe(true);
    expect(readThemeChoice(storage)).toBe("light");
    expect(writeThemeChoice(storage, "system")).toBe(true);
    expect(storage.values.size).toBe(0);
    expect(readThemeChoice(storage)).toBe("system");
  });

  it("falls back to Match my phone when storage is missing, blocked or holds something else", () => {
    expect(readThemeChoice(null)).toBe("system");
    expect(readThemeChoice(undefined)).toBe("system");
    expect(readThemeChoice(blockedStorage)).toBe("system");
    expect(readThemeChoice(memoryStorage("sepia"))).toBe("system");
    expect(writeThemeChoice(null, "dark")).toBe(false);
    expect(writeThemeChoice(blockedStorage, "dark")).toBe(false);
    expect(writeThemeChoice(blockedStorage, "system")).toBe(false);
  });
});

/* ------------------------------------------------------------ showing it */

describe("applying a theme choice to the page (D75)", () => {
  it("Dark marks <html> and puts a dark browser bar colour ahead of the per-scheme ones", () => {
    const page = fakePage();
    applyThemeChoice(page.asDocument, "dark");
    expect(page.doc.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(page.doc.head.children).toHaveLength(3);
    expect(Object.fromEntries(page.doc.head.children[0].attributes)).toEqual({ name: "theme-color", [THEME_COLOR_ATTRIBUTE]: "", content: "rgb(21, 18, 27)" });
    // The phone is light, but the bar is dark: the added meta comes first and has no media.
    expect(browserBarColour(page, false)).toBe("rgb(21, 18, 27)");
    expect(browserBarColour(page, true)).toBe("rgb(21, 18, 27)");
  });

  it("Light wins on a dark phone", () => {
    const page = fakePage();
    applyThemeChoice(page.asDocument, "light");
    expect(page.doc.documentElement.getAttribute("data-theme")).toBe("light");
    expect(browserBarColour(page, true)).toBe("rgb(251, 247, 242)");
  });

  it("switching reuses its one meta, and Match my phone hands back to the phone", () => {
    const page = fakePage();
    const served = snapshot(page);
    applyThemeChoice(page.asDocument, "dark");
    applyThemeChoice(page.asDocument, "dark");
    applyThemeChoice(page.asDocument, "light");
    expect(page.doc.head.children.filter((m) => m.hasAttribute(THEME_COLOR_ATTRIBUTE))).toHaveLength(1);
    expect(browserBarColour(page, true)).toBe("rgb(251, 247, 242)");
    applyThemeChoice(page.asDocument, "system");
    expect(snapshot(page)).toEqual(served);
    expect(browserBarColour(page, true)).toBe(THEME_COLOR.dark);
    expect(browserBarColour(page, false)).toBe(THEME_COLOR.light);
  });

  it("moves its meta back to the front if something was put ahead of it", () => {
    const page = fakePage();
    applyThemeChoice(page.asDocument, "dark");
    const other = new FakeElement("meta");
    other.setAttribute("name", "theme-color");
    other.setAttribute("content", "#ff0000");
    page.doc.head.prepend(other);
    applyThemeChoice(page.asDocument, "dark");
    expect(page.doc.head.children[0].hasAttribute(THEME_COLOR_ATTRIBUTE)).toBe(true);
    expect(browserBarColour(page, false)).toBe("rgb(21, 18, 27)");
  });

  it("spells the added colour differently from the layout's, so React never adopts that meta", () => {
    expect(hexToRgb("#15121b")).toBe("rgb(21, 18, 27)");
    expect(hexToRgb("#FBF7F2")).toBe("rgb(251, 247, 242)");
    expect(() => hexToRgb("#fff")).toThrow();
    for (const theme of ["light", "dark"] as const) {
      expect(THEME_COLOR_OVERRIDE[theme]).toBe(hexToRgb(THEME_COLOR[theme]));
      expect(THEME_COLOR_OVERRIDE[theme]).not.toBe(THEME_COLOR[theme]);
      expect(Object.values(THEME_COLOR)).not.toContain(THEME_COLOR_OVERRIDE[theme]);
    }
  });
});

/* ------------------------------------------------------------ the inline script */

function runThemeScript(storage: unknown) {
  const page = fakePage();
  const sandbox = { document: page.doc } as Record<string, unknown>;
  Object.defineProperty(sandbox, "localStorage", {
    get() {
      if (storage === "throws") throw new Error("SecurityError: cookies are blocked");
      return storage;
    },
  });
  vm.runInNewContext(THEME_SCRIPT, sandbox);
  return page;
}

describe("theme script in <head> (D75)", () => {
  const cases: [string, unknown][] = [
    ["nothing saved", memoryStorage()],
    ["Light saved", memoryStorage("light")],
    ["Dark saved", memoryStorage("dark")],
    ["an old or odd value", memoryStorage("system")],
    ["something else", memoryStorage("<script>")],
    ["storage that throws", blockedStorage],
    ["storage that can't even be reached", "throws"],
  ];

  it.each(cases)("does exactly what applyThemeChoice does on a fresh page: %s", (_, storage) => {
    const byScript = runThemeScript(storage);
    const byModule = fakePage();
    applyThemeChoice(byModule.asDocument, readThemeChoice(storage === "throws" ? null : (storage as Storage)));
    expect(snapshot(byScript)).toEqual(snapshot(byModule));
  });

  it("applies Dark before anything is painted, with the browser bar to match", () => {
    const page = runThemeScript(memoryStorage("dark"));
    expect(page.doc.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(browserBarColour(page, false)).toBe("rgb(21, 18, 27)");
  });

  it("is safe to inline: no closing tag or comment opener, and it never throws", () => {
    expect(THEME_SCRIPT).not.toMatch(/<\/script|<!--/i);
    expect(() => runThemeScript("throws")).not.toThrow();
  });

  it("is allowed by the Content-Security-Policy", async () => {
    const rules = await nextConfig.headers!();
    const csp = rules.flatMap((r) => r.headers).find((h) => h.key === "Content-Security-Policy")!.value;
    const scriptSrc = csp.split(";").map((d) => d.trim().split(/\s+/)).find(([name]) => name === "script-src")!.slice(1);
    const hash = `'sha256-${createHash("sha256").update(THEME_SCRIPT, "utf8").digest("base64")}'`;
    // Browsers ignore 'unsafe-inline' as soon as a hash or nonce is listed, so the script then needs its own hash.
    const strict = scriptSrc.some((source) => /^'(nonce|sha256|sha384|sha512)-/.test(source));
    if (strict) expect(scriptSrc, `add ${hash} to script-src for the theme script`).toContain(hash);
    else expect(scriptSrc).toContain("'unsafe-inline'");
  });
});

/* ------------------------------------------------------------ the stylesheet */

describe("theme tokens in globals.css (D75)", () => {
  const css = readFileSync(path.resolve(__dirname, "../../src/app/globals.css"), "utf8");
  const root = css.slice(css.indexOf(":root {"));
  const dark = root.indexOf("@variant dark {");

  it("writes the dark token list once", () => {
    expect(css.match(/@variant dark\b/g)).toHaveLength(1);
    expect(css.match(/--bg:/g)).toHaveLength(2);
    expect(css).not.toMatch(/\[data-theme="dark"\]\s*\{/);
  });

  it("applies dark for a dark phone unless Light is chosen, and whenever Dark is chosen", () => {
    const variant = css.slice(css.indexOf("@custom-variant dark {"), css.indexOf(":root {"));
    expect(variant).toContain("@media (prefers-color-scheme: dark)");
    expect(variant).toContain(':not(:where([data-theme="light"], [data-theme="light"] *))');
    expect(variant).toContain(':where([data-theme="dark"], [data-theme="dark"] *)');
  });

  it("uses the page background as the browser bar colour in both themes", () => {
    const bg = (block: string) => /--bg:\s*(#[0-9a-f]{6})/i.exec(block)![1].toLowerCase();
    expect({ light: bg(root.slice(0, dark)), dark: bg(root.slice(dark)) }).toEqual(THEME_COLOR);
  });

  it("sets color-scheme with each theme, so form controls and scrollbars match", () => {
    expect(root.slice(0, dark)).toMatch(/color-scheme:\s*light;/);
    expect(root.slice(dark, root.indexOf("}", dark))).toMatch(/color-scheme:\s*dark;/);
  });
});
