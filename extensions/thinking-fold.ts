/**
 * Thinking Fold Extension
 *
 * - While streaming before visible output starts, show thinking text.
 * - Once visible output (text or tool call) begins, collapse thinking to Pi's
 *   "Thinking..." label using the configured thinking color.
 * - Completed/historical messages keep thinking collapsed.
 * - Collapsed runs can still be expanded by clicking the "Thinking..." label.
 */

import { AssistantMessageComponent, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.ts";
import { buildPalette, paintText } from "./palette.ts";
import { patchPrototypeMethods } from "./patch.ts";

const ORIGINAL = Symbol.for("pi-usage-footer.thinking-fold.original.updateContent");

function hasVisibleOutput(message: { content?: unknown }): boolean {
	const content = message.content;
	if (!Array.isArray(content)) return false;
	return content.some((block: any) => {
		if (!block) return false;
		if (block.type === "text") return typeof block.text === "string" && block.text.trim().length > 0;
		return block.type === "toolCall";
	});
}

export default function (pi: ExtensionAPI) {
	const config = loadConfig();
	const palette = buildPalette(config.colors);
	let activeTheme: any;

	pi.on("session_start", async (_event, ctx) => {
		activeTheme = (ctx.ui as any)?.theme;
	});

	const handle = patchPrototypeMethods(AssistantMessageComponent?.prototype as any, [
		{
			method: "updateContent",
			symbol: ORIGINAL,
			create: (original) =>
				function (this: any, message: any, isStreaming: boolean = this.isStreaming) {
					if (message?.role === "assistant") {
						const forceShow = this.__processForceShowThinking === true;
						const hide = !forceShow && (!isStreaming || hasVisibleOutput(message));
						const previous = this.hideThinkingBlock;
						const previousLabel = this.hiddenThinkingLabel;
						this.hideThinkingBlock = hide;
						if (
							hide &&
							typeof previousLabel === "string" &&
							previousLabel.trim().length > 0 &&
							!previousLabel.includes("\x1b[")
						) {
							this.hiddenThinkingLabel = paintText(activeTheme, previousLabel, palette.thinking);
						}
						try {
							return original.call(this, message, isStreaming);
						} finally {
							this.hideThinkingBlock = previous;
							this.hiddenThinkingLabel = previousLabel;
						}
					}
					return original.call(this, message, isStreaming);
				},
		},
	]);

	if (handle.patchedMethods.length > 0) {
		pi.on("session_shutdown", async () => {
			handle.restore();
		});
	}
}
