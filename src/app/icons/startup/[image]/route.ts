import path from "node:path";
import sharp from "sharp";
import { startupImages } from "@/ui/pwa/startupImages";
import { THEME_COLOR } from "@/ui/theme/theme";

// Build only the PNGs linked in the layout. No image processing at launch.
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return startupImages.map(({ file }) => ({ image: file }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ image: string }> }) {
  const { image } = await params;
  const screen = startupImages.find(({ file }) => file === image);
  if (!screen) return new Response(null, { status: 404 });

  const { width, height, scale, theme } = screen;
  const background = THEME_COLOR[theme];
  const side = 96 * scale;
  const left = Math.floor((width - side) / 2);
  const top = Math.floor((height - side) / 2);
  const png = await sharp(path.join(process.cwd(), "public/icons/icon-512.png"))
    .resize(side, side)
    .flatten({ background })
    .extend({ left, right: width - side - left, top, bottom: height - side - top, background })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png" } });
}
