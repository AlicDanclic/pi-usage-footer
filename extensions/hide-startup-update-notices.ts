/**
 * Hide Pi's startup update notices.
 *
 * Suppresses the TUI "Update Available" and "Package Updates Available"
 * notices shown during startup. The same checks remain available on demand
 * through `/usage update`. Controlled by `updates.hideStartupNotifications`
 * in usage-footer.json (default: true).
 */

import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.ts";
import { patchPrototypeMethods } from "./patch.ts";

const ORIGINAL_NEW_VERSION = Symbol.for("pi-usage-footer.update-notices.original.showNewVersionNotification");
const ORIGINAL_PACKAGE_UPDATES = Symbol.for("pi-usage-footer.update-notices.original.showPackageUpdateNotification");

export default function (pi: ExtensionAPI) {
	const config = loadConfig();
	if (!config.updates.hideStartupNotifications) return;

	const noop = () => undefined;
	const handle = patchPrototypeMethods(InteractiveMode?.prototype as any, [
		{ method: "showNewVersionNotification", symbol: ORIGINAL_NEW_VERSION, create: () => noop },
		{ method: "showPackageUpdateNotification", symbol: ORIGINAL_PACKAGE_UPDATES, create: () => noop },
	]);

	if (handle.patchedMethods.length > 0) {
		pi.on("session_shutdown", async () => {
			handle.restore();
		});
	}
}
