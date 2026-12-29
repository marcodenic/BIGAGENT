import { afterEach, describe, expect, it, vi } from "vitest";
import { animateFace } from "./faceFrames";

function display() {
  let id = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
    callbacks.set(++id, draw);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => callbacks.delete(key));
  return {
    callbacks,
    refresh(now: number) {
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const callback of pending) callback(now);
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("face animation clock", () => {
  it.each([60, 90, 120, 144])("synchronizes staggered mounts at 30 fps on a %i Hz display", hz => {
    const { refresh, callbacks } = display();
    const lead = vi.fn();
    const child = vi.fn();
    const stopLead = animateFace(lead);
    refresh(0);
    const stopChild = animateFace(child);
    try {
      expect(callbacks.size).toBe(1);
      for (let i = 1; i < hz; i++) refresh(i * 1000 / hz);
      expect(lead).toHaveBeenCalledTimes(30);
      expect(child.mock.calls).toEqual(lead.mock.calls.slice(1));
    } finally {
      stopLead();
      stopChild();
    }
    expect(callbacks.size).toBe(0);
  });

  it("stops hidden faces immediately, resumes and never bursts after a stall", () => {
    const { refresh, callbacks } = display();
    const draw = vi.fn();
    const pause = animateFace(draw);
    refresh(1);
    pause();
    refresh(10_000);
    expect(draw).toHaveBeenCalledTimes(1);
    const stop = animateFace(draw);
    refresh(10_001);
    refresh(20_001);
    refresh(20_010);
    stop();
    expect(draw.mock.calls).toEqual([[1], [10_001], [20_001]]);
    expect(callbacks.size).toBe(0);
  });
});
