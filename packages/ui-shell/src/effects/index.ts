/* The effects a game draws a blow with: a projectile on its sling, its slam, a crash and the table shaking; and its arrows. */

export type { Point } from '../motion/index.ts';
export { damageSize, motionContext, seedOf, shownFor } from './context.ts';
export { along, fly, impact, slingFrames, type ProjectileLook } from './projectile.ts';
export { crash, crashParticles, CRASH_MS, rocks, shake, shakeMsOf } from './crash.ts';
export { ADJACENT_PX, aimAt, aimBetween, ARC_MIN, arrowEnds, arrowShape, bendToward, breathe, crack, CRACKS, DASH, edgeNearest, GAP, GHOST, HOP_MIN, markArrow, newArrow, ORIGIN_DOWN, positionArrow, removeArrow, RIM_OVER, shakeFromTail, SOLID, SPREAD, TIP_INSET, writeArrow, type ArrowEnds, type ArrowShape, type Side } from './arrow.ts';
