import { describe, expect, it } from 'vitest';

import { capacitySampler } from './capacity.ts';
import type { TelemetryContext } from '../telemetry/telemetry.ts';

describe('capacitySampler', () => {
	it('reports each gauge peak, the latest reading, and request rate and latency for the window', () => {
		const events: [string, TelemetryContext][] = [];
		let t = 0;
		let rooms = 3;
		const sampler = capacitySampler({
			gauges: { rooms: () => rooms },
			report: (e, c) => events.push([e, c]),
			now: () => t,
			memory: () => ({ rss: 300 * 1024 * 1024, heapUsed: 100 * 1024 * 1024, heapTotal: 140 * 1024 * 1024, external: 60 * 1024 * 1024, arrayBuffers: 40 * 1024 * 1024 }),
		});
		sampler.sample();
		rooms = 9;
		sampler.sample();
		rooms = 4;
		sampler.sample();
		sampler.record('/api/rooms', 4, 200);
		sampler.record('/api/rooms', 8, 200);
		sampler.record('/api/rooms', 30, 503);
		t = 300_000;
		sampler.flush();
		sampler.stop();

		expect(events).toHaveLength(1);
		expect(events[0][1]).toMatchObject({
			minutes: 5,
			samples: 3,
			// RSS the heap does not explain is in the rest: what V8 reserved, Buffers and other native memory.
			peak: { rooms: 9, rssMb: 300, heapMb: 100, heapTotalMb: 140, externalMb: 60, arrayBuffersMb: 40 },
			now: { rooms: 4 },
			requests: 3,
			perMin: 1,
			maxMs: 30,
			errors5xx: 1,
			uncounted: 0,
		});
	});

	it('counts an `uncountedPath` request under `uncountedField`, never timing it — the app chooses both', () => {
		const events: [string, TelemetryContext][] = [];
		let t = 0;
		const sampler = capacitySampler({
			gauges: {},
			report: (e, c) => events.push([e, c]),
			now: () => t,
			uncountedPath: (path) => path.startsWith('/api/art/'),
			uncountedField: 'artRedirects',
		});
		sampler.record('/api/rooms', 5, 200);
		sampler.record('/api/art/x', 900, 302);
		sampler.record('/api/art/y', 900, 500);
		t = 300_000;
		sampler.flush();
		sampler.stop();

		expect(events[0][1]).toMatchObject({ requests: 1, maxMs: 5, errors5xx: 0, artRedirects: 2 });
		expect(events[0][1].uncounted).toBeUndefined();
	});
});
