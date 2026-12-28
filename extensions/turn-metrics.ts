/** Persisted per-turn duration helpers shared by footer and process-fold. */

export const TURN_DURATION_CUSTOM_TYPE = "pi-usage-footer-turn-duration";

export interface TurnDurationRecord {
	durationMs: number;
	timestamp: number;
	aborted: boolean;
	leafId?: string;
}

export function formatTurnDuration(durationMs: number): string {
	if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))}ms`;
	if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`;
	const minutes = Math.floor(durationMs / 60_000);
	const seconds = ((durationMs % 60_000) / 1000).toFixed(1);
	return `${minutes}m ${seconds}s`;
}

export function readTurnDurations(entries: any[]): TurnDurationRecord[] {
	const records: TurnDurationRecord[] = [];
	if (!Array.isArray(entries)) return records;
	for (const entry of entries) {
		if (entry?.type !== "custom" || entry?.customType !== TURN_DURATION_CUSTOM_TYPE) continue;
		const data = entry.data;
		if (!data || typeof data !== "object") continue;
		const durationMs = (data as any).durationMs;
		if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) continue;
		records.push({
			durationMs,
			timestamp: typeof (data as any).timestamp === "number" ? (data as any).timestamp : 0,
			aborted: (data as any).aborted === true,
			leafId: typeof (data as any).leafId === "string" ? (data as any).leafId : undefined,
		});
	}
	return records;
}

export function buildTurnDurationMap(entries: any[]): Map<string, number> {
	const map = new Map<string, number>();
	for (const record of readTurnDurations(entries)) {
		if (record.leafId) map.set(record.leafId, record.durationMs);
	}
	return map;
}
