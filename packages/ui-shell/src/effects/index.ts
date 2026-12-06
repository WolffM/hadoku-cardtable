/* The effects a game draws a blow with: a projectile on its sling, its slam, a crash and the table shaking. */

export type { Point } from '../motion/index.ts';
export { damageSize, motionContext, seedOf } from './context.ts';
export { along, fly, impact, slingFrames, type ProjectileLook } from './projectile.ts';
export { crash, crashParticles, CRASH_MS, rocks, shake, shakeMsOf } from './crash.ts';
