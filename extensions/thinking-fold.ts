/**
 * Thinking Fold Extension
 *
 * Behavior for assistant thinking blocks:
 * - While a response is streaming and no answer/tool-call has started yet,
 *   show the thinking text so you can watch it reason.
 * - As soon as visible output (text or a tool call) begins, collapse the
 *   thinking run to Pi's "Thinking..." label.
 * - Completed/historical messages keep thinking collapsed.
 *
 * Collapsed runs can still be expanded by clicking the "Thinking..." label.
 *
 * Pi has no public API for per-stream thinking visibility, so this decorates
 * AssistantMessageComponent.updateContent (the exported class shared with Pi).
 */

import { AssistantMessageComponent, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const ORIGINAL = Symbol.for("pi-usage-footer.thinking-fold.original");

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
	const proto = AssistantMessageComponent?.prototype as any;
	if (!proto || typeof proto.updateContent !== "function") return;

	let original: any;
	let patched: any;

	try {
		// Restore the real original if an earlier load of this extension wrapped it,
		// so edits take effect on /reload without stacking wrappers.
		if (proto[ORIGINAL]) {
			proto.updateContent = proto[ORIGINAL];
		} else {
			proto[ORIGINAL] = proto.updateContent;
		}
		original = proto[ORIGINAL];

		patched = function (this: any, message: any, isStreaming: boolean = this.isStreaming) {
			if (message?.role === "assistant") {
				// process-fold sets this flag when a fully-expanded group needs
				// thinking blocks shown in full (processFold.twoLevel=false).
				const forceShow = this.__processForceShowThinking === true;
				const hide = !forceShow && (!isStreaming || hasVisibleOutput(message));
				const previous = this.hideThinkingBlock;
				this.hideThinkingBlock = hide;
				try {
					return original.call(this, message, isStreaming);
				} finally {
					this.hideThinkingBlock = previous;
				}
			}
			return original.call(this, message, isStreaming);
		};
		proto.updateContent = patched;

		pi.on("session_shutdown", async () => {
			if (proto.updateContent === patched) {
				proto.updateContent = original;
			}
		});
	} catch {
		// Incompatible Pi build: restore and leave built-in behavior alone.
		if (original) proto.updateContent = original;
	}
}
