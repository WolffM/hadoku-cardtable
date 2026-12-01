/**
 * Adapter: game-server's binding of `@hadoku/service-kernel/telemetry`.
 *
 * The plain re-exports stay because the published `@wolffm/game-server/telemetry` is a contract:
 * bomberman's server imports `callerContext`, `report`, `installTelemetry` and `Report` from it.
 * What is its own is the closed set of surfaces a seal refusal ever names — the kernel's own
 * `reportSealRefused` takes an open string, since it knows no game's surface names.
 */
import type { Request } from 'express';

import {
	callerContext,
	installTelemetry,
	report,
	reportingAlerts,
	reportSealRefused as kernelReportSealRefused,
	type Level,
	type Report,
	type TelemetryContext,
} from '@hadoku/service-kernel/telemetry';

export { callerContext, installTelemetry, report, reportingAlerts };
export type { Level, Report, TelemetryContext };

type Headers = Request['headers'];

/**
 * A seal below the edge refused a caller. With the edge in front this should
 * never fire: one means a direct hit on the tunnel host, or an edge rule wider
 * than this server's floor — both worth a look.
 */
export function reportSealRefused(
	surface: 'http' | 'draft-socket' | 'play-socket' | 'browser' | 'stream',
	headers: Headers,
	path: string | null,
): void {
	kernelReportSealRefused(surface, headers, path);
}
