/**
 * Process Fold Extension
 *
 * Groups the whole process of one user turn (thinking + intermediate assistant
 * text + tool calls/results across all model calls) into a single fold:
 *
 *   ▸ 思考
 *   <final answer>
 *
 * - While the turn is running, Pi renders everything live as usual.
 * - When the turn settles (agent_settled), the process components are moved
 *   into one ProcessFoldGroup.
 * - First click expands the group into still-folded items (Thinking... and
 *   compact tool summary lines); clicking an individual item expands it fully.
 * - With processFold.twoLevel=false, the first click expands everything fully.
 * - Collapsing resets individual thinking/tool expansion state so reopening
 *   always starts from the folded view again.
 * - Historical turns are grouped when renderInitialMessages() runs.
 *
 * Pi has no public API for grouping transcript components, so this patches the
 * exported InteractiveMode methods after capability checks. All grouping work
 * is wrapped in try/catch and skipped on incompatible Pi builds.
 */

import {
	AssistantMessageComponent,
	InteractiveMode,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig, type ProcessFoldConfig } from "./config.ts";

const GROUP_FLAG = "__piProcessFoldGroup";
const FINALIZED_FLAG = "__piProcessFoldFinalized";
const ORIG_RENDER_INITIAL = Symbol.for("pi-usage-footer.process-fold.original.renderInitialMessages");
const ORIG_HANDLE_EVENT = Symbol.for("pi-usage-footer.process-fold.original.handleEvent");

function hasThinking(component: any): boolean {
	const message = component?.lastMessage;
	const content = message?.content;
	if (!Array.isArray(content)) return false;
	return content.some(
		(block: any) => block?.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim().length > 0,
	);
}

function styleSummary(text: string, style: string): string {
	switch (style) {
		case "dim":
			return `\x1b[2m${text}\x1b[0m`;
		case "bold":
			return `\x1b[1m${text}\x1b[0m`;
		case "accent":
			return `\x1b[36m${text}\x1b[0m`;
		default:
			return text;
	}
}

function applyThinkingVisibility(
	component: any,
	groupExpanded: boolean,
	isFinal: boolean,
	forceExpandThinking: boolean,
): void {
	if (!component) return;
	// Reset any per-run click override so reopening the group starts folded.
	component.thinkingVisibilityOverrides?.clear?.();
	component.__processForceShowThinking = forceExpandThinking;
	if (component.__processOrigHiddenLabel === undefined) {
		component.__processOrigHiddenLabel = component.hiddenThinkingLabel;
	}
	if (isFinal) {
		// Collapsed group: hide the final assistant's thinking run entirely.
		// Expanded group: show its "Thinking..." label unless fully expanded.
		component.hiddenThinkingLabel = groupExpanded ? component.__processOrigHiddenLabel : "";
	} else {
		component.hiddenThinkingLabel = component.__processOrigHiddenLabel;
	}
	const message = component.lastMessage;
	if (message) component.updateContent(message, false);
}

class ProcessFoldGroup extends Container {
	expanded = false;
	private summaryText: Text;
	private summaryRegion: MouseRegion;
	private processChildren: any[];
	private summaryBuilder: (expanded: boolean) => string;
	private onToggle: (expanded: boolean) => void;
	private ui: any;

	constructor(
		ui: any,
		processChildren: any[],
		summaryBuilder: (expanded: boolean) => string,
		onToggle: (expanded: boolean) => void,
	) {
		super();
		(this as any)[GROUP_FLAG] = true;
		this.ui = ui;
		this.processChildren = processChildren;
		this.summaryBuilder = summaryBuilder;
		this.onToggle = onToggle;
		this.summaryText = new Text(this.summaryBuilder(false), 1, 0);
		this.summaryRegion = new MouseRegion(this.summaryText, (event) => {
			if (event.type === "click" && event.button === "left") {
				this.setExpanded(!this.expanded);
				return { handled: true };
			}
			return undefined;
		});
		this.addChild(this.summaryRegion);
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.clear();
		this.addChild(this.summaryRegion);
		if (expanded) {
			for (const child of this.processChildren) this.addChild(child);
		}
		this.summaryText.setText(this.summaryBuilder(expanded));
		this.onToggle(expanded);
		this.invalidate();
		this.ui?.requestRender?.();
	}
}

function finalizeTurnGroups(instance: any, config: ProcessFoldConfig): void {
	const chat = instance?.chatContainer;
	if (!chat || !Array.isArray(chat.children)) return;

	const children = [...chat.children];

	// Partition top-level children at user-message boundaries.
	const segments: Array<{ start: number; end: number; children: any[] }> = [];
	let segmentStart = 0;
	for (let i = 0; i < children.length; i++) {
		if (children[i] instanceof UserMessageComponent) {
			if (i > segmentStart) {
				segments.push({ start: segmentStart, end: i, children: children.slice(segmentStart, i) });
			}
			segmentStart = i;
		}
	}
	if (segmentStart < children.length) {
		segments.push({ start: segmentStart, end: children.length, children: children.slice(segmentStart) });
	}

	const newChildren: any[] = [];
	let cursor = 0;

	for (const segment of segments) {
		while (cursor < segment.start) newChildren.push(children[cursor++]);

		const seg = segment.children;
		if (seg.some((child) => child?.[GROUP_FLAG])) {
			for (const child of seg) newChildren.push(child);
			cursor = segment.end;
			continue;
		}

		const assistantIndices: number[] = [];
		const toolIndices: number[] = [];
		seg.forEach((child, index) => {
			if (child instanceof AssistantMessageComponent) assistantIndices.push(index);
			else if (child instanceof ToolExecutionComponent) toolIndices.push(index);
		});

		if (assistantIndices.length === 0) {
			for (const child of seg) newChildren.push(child);
			cursor = segment.end;
			continue;
		}

		const finalIndex = assistantIndices[assistantIndices.length - 1];
		const finalAssistant = seg[finalIndex];
		// Already grouped in an earlier pass; skip rescans of old turns.
		if (finalAssistant?.[FINALIZED_FLAG]) {
			for (const child of seg) newChildren.push(child);
			cursor = segment.end;
			continue;
		}

		const intermediateIndices = assistantIndices.slice(0, -1);
		const toolComponents = toolIndices.map((i) => seg[i]);
		const processChildren = [...intermediateIndices.map((i) => seg[i]), ...toolComponents];
		processChildren.sort((a, b) => seg.indexOf(a) - seg.indexOf(b));

		const finalHasThinking = hasThinking(finalAssistant);
		if (processChildren.length === 0 && !finalHasThinking) {
			for (const child of seg) newChildren.push(child);
			cursor = segment.end;
			continue;
		}

		const intermediateComponents = intermediateIndices.map((i) => seg[i]);
		const thinkingCount =
			(hasThinking(finalAssistant) ? 1 : 0) +
			intermediateComponents.reduce((count, comp) => count + (hasThinking(comp) ? 1 : 0), 0);
		const toolCount = toolComponents.length;

		const summaryBuilder = (expanded: boolean) => {
			const arrow = expanded ? "▾" : "▸";
			let text = `${arrow} ${config.label}`;
			if (config.showCounts) {
				text += ` · ${thinkingCount} 思考 / ${toolCount} 调用`;
			}
			return styleSummary(text, config.style);
		};

		const group = new ProcessFoldGroup(
			instance.ui,
			processChildren,
			summaryBuilder,
			(expanded) => {
				const fullyExpand = !config.twoLevel && expanded;
				for (const tool of toolComponents) {
					if (typeof tool.setExpanded === "function") tool.setExpanded(fullyExpand);
				}
				for (const assistant of intermediateComponents) {
					applyThinkingVisibility(assistant, expanded, false, fullyExpand);
				}
				applyThinkingVisibility(finalAssistant, expanded, true, fullyExpand);
			},
		);

		// Replace moved process components with the group, inserted before the
		// first process component (or before the final assistant if none).
		const moved = new Set(processChildren);
		let inserted = false;
		for (const child of seg) {
			if (moved.has(child)) {
				if (!inserted) {
					newChildren.push(group);
					inserted = true;
				}
				continue;
			}
			if (child === finalAssistant && !inserted) {
				newChildren.push(group);
				inserted = true;
			}
			newChildren.push(child);
		}
		if (!inserted) newChildren.push(group);

		finalAssistant[FINALIZED_FLAG] = true;
		group.setExpanded(false);
		cursor = segment.end;
	}

	while (cursor < children.length) newChildren.push(children[cursor++]);

	const changed =
		newChildren.length !== children.length || newChildren.some((child, index) => child !== children[index]);
	if (changed) {
		chat.children = newChildren;
		chat.invalidate?.();
		instance.ui?.requestRender?.();
	}
}

export default function (pi: ExtensionAPI) {
	const config = loadConfig();
	if (!config.processFold.enabled) return;

	const proto = InteractiveMode?.prototype as any;
	if (
		!proto ||
		typeof proto.renderInitialMessages !== "function" ||
		typeof proto.handleEvent !== "function" ||
		typeof AssistantMessageComponent !== "function" ||
		typeof ToolExecutionComponent !== "function" ||
		typeof UserMessageComponent !== "function"
	) {
		// Incompatible Pi build: leave the built-in transcript untouched.
		return;
	}

	const safeFinalize = (instance: any) => {
		try {
			finalizeTurnGroups(instance, config.processFold);
		} catch {
			// Never break rendering or event handling if Pi internals change.
		}
	};

	// Patch renderInitialMessages so restored/historical sessions get grouped.
	try {
		if (proto[ORIG_RENDER_INITIAL]) {
			proto.renderInitialMessages = proto[ORIG_RENDER_INITIAL];
		} else {
			proto[ORIG_RENDER_INITIAL] = proto.renderInitialMessages;
		}
		const originalRenderInitial = proto[ORIG_RENDER_INITIAL];
		const patchedRenderInitial = function (this: any, ...args: any[]) {
			const result = originalRenderInitial.apply(this, args);
			safeFinalize(this);
			return result;
		};
		proto.renderInitialMessages = patchedRenderInitial;

		// Patch handleEvent to capture the InteractiveMode instance and group the
		// turn once the agent settles.
		if (proto[ORIG_HANDLE_EVENT]) {
			proto.handleEvent = proto[ORIG_HANDLE_EVENT];
		} else {
			proto[ORIG_HANDLE_EVENT] = proto.handleEvent;
		}
		const originalHandleEvent = proto[ORIG_HANDLE_EVENT];
		const patchedHandleEvent = async function (this: any, event: any) {
			const result = await originalHandleEvent.call(this, event);
			if (event?.type === "agent_settled") safeFinalize(this);
			return result;
		};
		proto.handleEvent = patchedHandleEvent;

		pi.on("session_shutdown", async () => {
			if (proto.renderInitialMessages === patchedRenderInitial) {
				proto.renderInitialMessages = originalRenderInitial;
			}
			if (proto.handleEvent === patchedHandleEvent) {
				proto.handleEvent = originalHandleEvent;
			}
		});
	} catch {
		// Capability check passed but patching failed (e.g. frozen prototype).
		if (proto[ORIG_RENDER_INITIAL]) proto.renderInitialMessages = proto[ORIG_RENDER_INITIAL];
		if (proto[ORIG_HANDLE_EVENT]) proto.handleEvent = proto[ORIG_HANDLE_EVENT];
	}
}
