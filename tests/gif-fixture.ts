import sharp from "sharp";

/** An animated GIF made here rather than checked in, one solid colour per frame. `loop` 0 loops forever. */
export async function animatedGif(opts: { width: number; height: number; frames?: number; loop?: number }): Promise<Buffer> {
  const colours = ["#4687ff", "#e02f1f", "#2fbf71", "#f5a623"];
  const frames = await Promise.all(
    Array.from({ length: opts.frames ?? 2 }, (_, i) =>
      sharp({ create: { width: opts.width, height: opts.height, channels: 3, background: colours[i % colours.length] } })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(frames, { join: { animated: true } })
    .gif({ loop: opts.loop ?? 0, delay: frames.map(() => 300) })
    .toBuffer();
}

/** How many frames a GIF holds, as sharp reads it. */
export async function frameCount(bytes: Buffer | Uint8Array): Promise<number> {
  return (await sharp(bytes, { animated: true }).metadata()).pages ?? 1;
}
