// Full-screen portrait CSS width, height and scale. Use the rendered size, even
// on displays that downsample it. See https://iosref.com/res and Apple's
// https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/
const screens = [
  // iPhone
  [320, 568, 2], [375, 667, 2], [414, 896, 2],
  [360, 780, 3], [375, 812, 3], [390, 844, 3], [393, 852, 3], [402, 874, 3],
  [414, 736, 3], [414, 896, 3], [420, 912, 3], [428, 926, 3], [430, 932, 3],
  [440, 956, 3], [466, 678, 3], [669, 951, 3],
  // iPad
  [744, 1133, 2], [756, 1158, 2], [768, 1024, 2], [810, 1080, 2], [820, 1180, 2],
  [834, 1112, 2], [834, 1194, 2], [834, 1210, 2], [1024, 1366, 2], [1032, 1376, 2],
] as const;

// iOS chooses its image before the page can read a saved Appearance choice.
export const startupImages = screens.flatMap(([short, long, scale]) =>
  (["portrait", "landscape"] as const).flatMap((orientation) => {
    const landscape = orientation === "landscape";
    const width = (landscape ? long : short) * scale;
    const height = (landscape ? short : long) * scale;
    return (["light", "dark"] as const).map((theme) => {
      const file = `${width}x${height}-${theme}.png`;
      const query = (w: number, h: number) =>
        `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${scale})` +
        ` and (orientation: ${orientation}) and (prefers-color-scheme: ${theme})`;
      // Some landscape windows keep portrait screen dimensions, others swap the axes.
      const media = landscape ? `${query(short, long)}, ${query(long, short)}` : query(short, long);
      return { file, media, width, height, scale, theme };
    });
  }),
);
