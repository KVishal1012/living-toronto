import { afterEach, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { CITY } from '../../../shared/city.ts';
import { toX, toZ } from '../../../shared/geo.ts';
import { CameraRig } from '../../../web/src/engine/camera.ts';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['desktop', CITY.view.open, 1152, 720],
  ['phone', CITY.view.openPhone!, 390, 844],
  ['downtown', CITY.places!.find(([name]) => name === 'CN Tower & Downtown')![1], 1152, 720],
] as const)('keeps the whole CN Tower in the %s view', (_, view, width, height) => {
  vi.stubGlobal('addEventListener', vi.fn());
  const rig = new CameraRig(new EventTarget() as HTMLElement, () => null, () => 10);
  rig.cam.aspect = width / height;
  rig.snap(view);
  rig.update(0);
  // Flat local terrain. Leave margins for the title, toolbar and welcome card.
  for (const h of [0, 553.3]) {
    const tip = new Vector3(toX(-79.387057), 10 + h, toZ(43.642566)).project(rig.cam);
    expect(Math.abs(tip.x)).toBeLessThan(0.8);
    expect(tip.y).toBeLessThan(0.8);
    expect(tip.y).toBeGreaterThan(-0.5);
  }
});
