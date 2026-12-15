import { expect, it, vi } from 'vitest';
import { Clock } from '../../../web/src/ui/clock.ts';

it('keeps render ticks live while fetching the first playback range', async () => {
  const from = 1797335401000, range = { from, to: from + 120000, frames: 9 };
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url);
    return Response.json(url.endsWith('/range') ? range : []);
  });
  try {
    const clock = new Clock({} as never, { clear: vi.fn() } as never, {} as never);
    const pending = clock.seek(from);
    clock.tick(.02);
    expect(clock.isLive).toBe(true);
    await pending;
    expect(clock.isLive).toBe(false);
    expect(requests).not.toContain('/api/history/block?b=0');
    expect(requests).toContain('/api/history/block?b=' + Math.floor(from/300000));
  } finally {
    vi.unstubAllGlobals();
  }
});
