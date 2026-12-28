/**
 * Shared prototype patch helper.
 *
 * Capability-checks each target method, keeps a stable symbol for the original
 * function, avoids stacking wrappers across /reload, and restores only if our
 * wrapper is still the active method (so another extension's later patch is not
 * overwritten).
 */

export interface ProtoPatchSpec {
	method: string;
	symbol: symbol;
	create: (original: (...args: any[]) => any) => (...args: any[]) => any;
}

export interface ProtoPatchHandle {
	restore(): void;
	patchedMethods: string[];
}

export function patchPrototypeMethods(proto: any, specs: ProtoPatchSpec[]): ProtoPatchHandle {
	const applied: Array<{ method: string; original: (...args: any[]) => any; patched: (...args: any[]) => any }> = [];

	if (proto) {
		for (const spec of specs) {
			try {
				if (typeof proto[spec.method] !== "function") continue;
				if (proto[spec.symbol]) {
					proto[spec.method] = proto[spec.symbol];
				} else {
					proto[spec.symbol] = proto[spec.method];
				}
				const original = proto[spec.symbol];
				const patched = spec.create(original);
				if (typeof patched !== "function") continue;
				proto[spec.method] = patched;
				applied.push({ method: spec.method, original, patched });
			} catch {
				// Skip this method; native behavior remains intact.
			}
		}
	}

	let restored = false;
	return {
		restore() {
			if (restored) return;
			restored = true;
			for (const item of applied) {
				try {
					if (proto[item.method] === item.patched) {
						proto[item.method] = item.original;
					}
				} catch {
					// Best-effort restore.
				}
			}
		},
		patchedMethods: applied.map((item) => item.method),
	};
}
