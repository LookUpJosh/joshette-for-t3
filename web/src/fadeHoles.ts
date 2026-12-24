export interface Hole { x: number; y: number; w: number; h: number; r: number }

const n = (v: number) => +v.toFixed(1);

/** A clip path covering a `w` by `h` area except for the holes. Holes outside the area are left out. */
export function holesPath(w: number, h: number, holes: Hole[]): string {
  let d = `M0 0H${n(w)}V${n(h)}H0Z`;
  for (const { x, y, w: hw, h: hh, r: radius } of holes) {
    if (hw < 1 || hh < 1 || x >= w || y >= h || x + hw <= 0 || y + hh <= 0) continue;
    const r = n(Math.min(radius, hw / 2, hh / 2)), a = `A${r} ${r} 0 0 1 `;
    d += `M${n(x + r)} ${n(y)}H${n(x + hw - r)}${a}${n(x + hw)} ${n(y + r)}V${n(y + hh - r)}${a}${n(x + hw - r)} ${n(y + hh)}` +
      `H${n(x + r)}${a}${n(x)} ${n(y + hh - r)}V${n(y + r)}${a}${n(x + r)} ${n(y)}Z`;
  }
  return `path(evenodd, "${d}")`;
}
