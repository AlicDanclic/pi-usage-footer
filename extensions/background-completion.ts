/**
 * Background Completion Extension
 *
 * Hides configured custom messages (default: `background-completion-batch`)
 * from the TUI transcript. Messages stay in the session and model context;
 * only their visual rendering is skipped. Controlled by
 * `backgroundCompletion.hide` / `backgroundCompletion.customTypes` in
 * usage-footer.json.
 */

import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.ts";
import { patchPrototypeMethods } from "./patch.ts";

const ORIGINAL_ADD_MESSAGE = Symbol.for("pi-usage-footer.background-completion.original.addMessageToChat");

export default function (pi: ExtensionAPI) {
	const config = loadConfig();
	if (!config.backgroundCompletion.hide) return;

	const hiddenTypes = new Set(config.backgroundCompletion.customTypes);
	if (hiddenTypes.size === 0) return;

	const handle = patchPrototypeMethods(InteractiveMode?.prototype as any, [
		{
			method: "addMessageToChat",
			symbol: ORIGINAL_ADD_MESSAGE,
			create: (original) =>
				function (this: any, message: any, ...args: any[]) {
					if (message?.role === "custom" && hiddenTypes.has(message.customType)) {
						return undefined;
					}
					return original.apply(this, [message, ...args]);
				},
		},
	]);

	if (handle.patchedMethods.length > 0) {
		pi.on("session_shutdown", async () => {
			handle.restore();
		});
	}
}
