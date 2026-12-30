/* The motion kit: the player's switches (`./switches.ts`) and the pieces that answer to them. */

export { applyMotion, clearMotion, MOTION_ATTR, motionState, prefersReducedMotion, rememberedMotion, rememberMotion, screenShakeAllowed, setMotionChoices, subscribeMotion, systemReducesMotion, type MotionChoices, type MotionState } from './switches.ts';
export { ambientPlayState, gateSelector, motionCss } from './css.ts';
export { animate, animationsOf, at, hold, homeEase, lasting, markTempo, moment, putMarksBack, quicken, restartMark, runningOf, STILL, TEMPO_PROPERTY, timerSet, together, weightEase, writeDurations, type AnimateContext, type Clip, type MotionContext, type Running, type Timed } from './animate.ts';
export { fromClock } from './clock.ts';
export { flip, type FlipOptions } from './flip.ts';
export { everyFrame, frameDrawn, nextFrame, perFrame, resetFrames, settlingFrame, type FrameStep } from './frame.ts';
export { claimParticles, PARTICLE_BUDGET, particlePool, particleShare, shared, type ParticlePool } from './particles.ts';
export { animationName, Stage, type StageHold, type StageOptions, type TrackOptions } from './stage.ts';
export { centre, inside, rel, type Box, type Point, type Rect } from './box.ts';
export { afterGlide, standIn, type StandInOptions } from './stand-in.ts';
