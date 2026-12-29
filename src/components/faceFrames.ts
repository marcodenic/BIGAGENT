// Paint all visible faces together. Independent per-face deadlines would let
// a busy board invalidate the window on every refresh even at half rate.
const interval = 1000 / 30;
const faces = new Set<FrameRequestCallback>();
let pending: number | undefined;
let nextFrame = 0;

function tick(now: number) {
  pending = requestAnimationFrame(tick);
  // Allow a little timestamp jitter at the refresh boundary. Carry fractional
  // time forward, but never try to replay missed frames after a stall.
  if (now + 1 < nextFrame) return;
  nextFrame = (now - nextFrame >= interval ? now : nextFrame) + interval;
  for (const draw of faces) draw(now);
}

export function animateFace(draw: FrameRequestCallback) {
  faces.add(draw);
  if (pending === undefined) {
    nextFrame = 0;
    pending = requestAnimationFrame(tick);
  }
  return () => {
    faces.delete(draw);
    if (!faces.size && pending !== undefined) {
      cancelAnimationFrame(pending);
      pending = undefined;
    }
  };
}
