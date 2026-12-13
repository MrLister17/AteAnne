import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { GET, generateStaticParams } from "@/app/icons/startup/[image]/route";
import { startupImages } from "@/ui/pwa/startupImages";
import { THEME_COLOR } from "@/ui/theme/theme";

function render(image: string) {
  return GET(new Request(`http://localhost/icons/startup/${image}`), { params: Promise.resolve({ image }) });
}

describe("iOS startup images", () => {
  it("builds only the advertised files, with distinct media queries and a complete set for every size", async () => {
    const files = new Set(generateStaticParams().map(({ image }) => image));
    expect(files.size).toBe(startupImages.length);
    expect(new Set(startupImages.map(({ media }) => media)).size).toBe(files.size);
    for (const { width, height } of startupImages) {
      for (const theme of ["light", "dark"]) {
        expect(files.has(`${width}x${height}-${theme}.png`)).toBe(true);
        expect(files.has(`${height}x${width}-${theme}.png`)).toBe(true);
      }
    }
    expect((await render("unknown.png")).status).toBe(404);
  });

  for (const theme of ["light", "dark"] as const) {
    it(`centres the receipt on the opaque ${theme} background, including odd pixel widths`, async () => {
      const res = await render(`1179x2556-${theme}.png`);
      const image = sharp(Buffer.from(await res.arrayBuffer()));
      expect(await image.metadata()).toMatchObject({ format: "png", width: 1179, height: 2556, hasAlpha: false });
      const row = await image.extract({ left: 0, top: 1278, width: 1179, height: 1 }).raw().toBuffer();
      const pixel = (x: number) => `#${row.toString("hex", x * 3, x * 3 + 3)}`;
      // A 96-point mark at 3x, with the extra pixel of padding on the right.
      for (const x of [0, 444, 733, 1178]) expect(pixel(x)).toBe(THEME_COLOR[theme]);
      for (const x of [445, 732]) expect(pixel(x)).not.toBe(THEME_COLOR[theme]);
    });
  }
});
