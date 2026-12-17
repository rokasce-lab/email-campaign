/**
 * One-off: the demo hero was a 1200×900 export for the old 600×450 slot. This
 * cuts the team's 1200×675 (16:9) band out of it, keeping the incoming-call
 * text and the Call Protection card. Rerun it only on that original file.
 *
 *   npx tsx scripts/crop-demo-hero.ts <1200x900 source.png> <out.png>
 */
import fs from "node:fs";
import sharp from "sharp";

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error("usage: crop-demo-hero.ts <source.png> <out.png>");
const meta = await sharp(from).metadata();
if (meta.width !== 1200 || meta.height !== 900) throw new Error(`expected 1200×900, got ${meta.width}×${meta.height}`);
const out = await sharp(from).extract({ left: 0, top: 150, width: 1200, height: 675 }).png({ palette: true }).toBuffer();
fs.writeFileSync(to, out);
console.log(`${to}: 1200×675, ${(out.byteLength / 1024).toFixed(0)} KB`);
