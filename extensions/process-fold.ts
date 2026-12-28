/**
 * Process Fold Extension
 *
 * Groups every model run's process (thinking, intermediate narration, and
 * tool/command executions, including `!bash`) into a single first-level fold:
 *
 *   ▸ 思考 · 12.3s
 *   <visible assistant answer(s)>
 *
 * - While a run is streaming, Pi renders everything live as usual.
 * - When the run settles (agent_settled), the process components are moved
 *   into one ProcessFoldGroup.
 * - First click expands the group into spaced, still-folded items
 *   (`Thinking...` and compact tool/command summary lines); clicking an
 *   individual item expands it fully.
 * - With processFold.twoLevel=false, the first click expands everything fully.
 * - Collapsing resets individual thinking/tool expansion state so reopening
 *   always starts from the folded view again.
 * - Historical sessions, `/reload`, and `/tree` rebuilds are grouped through
 *   renderSessionEntries().
 * - `processFold.grouping="message"` merges all model runs in one user-message
 *   segment into one fold; default `"run"` gives each run its own fold.
 *
 * Pi has no public API for grouping transcript components, so this patches
 * exported InteractiveMode methods through the shared patch helper. All work
 * is wrapped in try/catch and skipped on incompatible Pi builds.
 */

import {
	AssistantMessageComponent,
	BashExecutionComponent,
	InteractiveMode,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, Spacer, Text, visibleWidth } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig, type ProcessFoldConfig } from "./config.ts";
import { buildPalette, paintText, type Palette } from "./palette.ts";
import { patchPrototypeMethods } from "./patch.ts";
import { buildTurnDurationMap, formatTurnDuration } from "./turn-metrics.ts";

const GROUP_FLAG = "__piProcessFoldGroup";
const FINALIZED_FLAG = "__piProcessFoldFinalized";
const RUN_STARTED_AT = "__piProcessFoldRunStartedAt";
const ORIG_RENDER_INITIAL = Symbol.for("pi-usage-footer.process-fold.original.renderInitialMessages");
const ORIG_RENDER_SESSION_ENTRIES = Symbol.for("pi-usage-footer.process-fold.original.renderSessionEntries");
const ORIG_HANDLE_EVENT = Symbol.for("pi-usage-footer.process-fold.original.handleEvent");

let activeTheme: any;

interface GroupMeta {
	thinkingCount: number;
	toolCount: number;
	durationMs?: number;
}

function getOriginalMessage(component: any): any {
	if (!component) return undefined;
	if (component.__processOriginalMessage === undefined) {
		component.__processOriginalMessage = component.lastMessage;
	}
	return component.__processOriginalMessage;
}

function hasThinking(component: any): boolean {
	const message = getOriginalMessage(component);
	const content = message?.content;
	if (!Array.isArray(content)) return false;
	return content.some(
		(block: any) => block?.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim().length > 0,
	);
}

function isFinalAssistantMessage(component: any): boolean {
	const message = getOriginalMessage(component);
	if (!message) return true;
	return message.stopReason !== "toolUse";
}

function thinkingOnlyMessage(message: any): any {
	const content = Array.isArray(message?.content)
		? message.content.filter(
				(block: any) =>
					block?.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim().length > 0,
			)
		: [];
	return { ...message, content };
}

function prepareIntermediateAssistant(component: any): void {
	const original = getOriginalMessage(component);
	if (!original) return;
	component.__processFilteredMessage = thinkingOnlyMessage(original);
}

function isExecutionComponent(component: any): boolean {
	if (component instanceof ToolExecutionComponent) return true;
	return typeof BashExecutionComponent === "function" && component instanceof BashExecutionComponent;
}

function styleSummary(text: string, style: string, palette: Palette): string {
	switch (style) {
		case "dim":
			return `\x1b[2m${text}\x1b[0m`;
		case "bold":
			return `\x1b[1m${text}\x1b[0m`;
		case "accent":
			return paintText(activeTheme, text, palette.groupHeader);
		default:
			return text;
	}
}

function applyThinkingVisibility(
	component: any,
	groupExpanded: boolean,
	isFinal: boolean,
	forceExpandThinking: boolean,
	palette: Palette,
): void {
	if (!component) return;
	component.thinkingVisibilityOverrides?.clear?.();
	component.__processForceShowThinking = forceExpandThinking;
	if (component.__processOrigHiddenLabel === undefined) {
		component.__processOrigHiddenLabel = component.hiddenThinkingLabel;
	}
	const originalLabel = component.__processOrigHiddenLabel || "Thinking...";
	if (isFinal) {
		component.hiddenThinkingLabel = groupExpanded
			? paintText(activeTheme, originalLabel, palette.thinking)
			: "";
	} else {
		component.hiddenThinkingLabel = paintText(activeTheme, originalLabel, palette.thinking);
	}
	const message = isFinal
		? getOriginalMessage(component)
		: (component.__processFilteredMessage ?? thinkingOnlyMessage(getOriginalMessage(component)));
	if (message) component.updateContent(message, false);
}

/** Wraps a child component, trimming outer blank lines and preserving mouse hit-testing. */
class FoldItem implements Component {
	private readonly child: any;
	private lastWidth: number | undefined;
	private rawLines: string[] = [];
	private topTrim = 0;
	private visibleHeight = 0;

	constructor(child: any) {
		this.child = child;
	}

	render(width: number): string[] {
		const raw = [...(this.child.render(width) as string[])];
		let top = 0;
		while (top < raw.length && visibleWidth(raw[top]) === 0) top++;
		let bottom = raw.length;
		while (bottom > top && visibleWidth(raw[bottom - 1]) === 0) bottom--;
		this.lastWidth = width;
		this.rawLines = raw;
		this.topTrim = top;
		this.visibleHeight = bottom - top;
		return raw.slice(top, bottom);
	}

	handleMouse(event: any) {
		if (this.lastWidth !== event.width) this.render(event.width);
		if (event.y < 0 || event.y >= this.visibleHeight) return undefined;
		return this.child.handleMouse?.({
			...event,
			y: event.y + this.topTrim,
			height: this.rawLines.length,
		});
	}

	invalidate(): void {
		this.child.invalidate?.();
	}
}

class ProcessFoldGroup extends Container {
	expanded = false;
	private summaryText: Text;
	private summaryRegion: MouseRegion;
	private itemWrappers: FoldItem[] = [];
	private toggleCallbacks: Array<(expanded: boolean) => void> = [];
	private readonly config: ProcessFoldConfig;
	private readonly palette: Palette;
	private meta: GroupMeta;
	private readonly ui: any;

	constructor(
		ui: any,
		processChildren: any[],
		config: ProcessFoldConfig,
		palette: Palette,
		meta: GroupMeta,
		onToggle: (expanded: boolean) => void,
	) {
		super();
		(this as any)[GROUP_FLAG] = true;
		this.ui = ui;
		this.config = config;
		this.palette = palette;
		this.meta = { ...meta };
		this.toggleCallbacks = [onToggle];
		for (const child of processChildren) this.itemWrappers.push(new FoldItem(child));
		this.summaryText = new Text(this.summaryFor(false), 1, 0);
		this.summaryRegion = new MouseRegion(this.summaryText, (event) => {
			if (event.type === "click" && event.button === "left") {
				this.setExpanded(!this.expanded);
				return { handled: true };
			}
			return undefined;
		});
		this.addChild(this.summaryRegion);
	}

	private summaryFor(expanded: boolean): string {
		const arrow = expanded ? "▾" : "▸";
		let text = `${arrow} ${this.config.label}`;
		if (this.config.showDuration && this.meta.durationMs !== undefined) {
			text += ` · ${formatTurnDuration(this.meta.durationMs)}`;
		}
		if (this.config.showCounts) {
			text += ` · ${this.meta.thinkingCount} 思考 / ${this.meta.toolCount} 调用`;
		}
		return styleSummary(text, this.config.style, this.palette);
	}

	private rebuildChildren(): void {
		this.clear();
		this.addChild(this.summaryRegion);
		if (this.expanded) {
			for (const wrapper of this.itemWrappers) {
				this.addChild(new Spacer(1));
				this.addChild(wrapper);
			}
		}
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.rebuildChildren();
		this.summaryText.setText(this.summaryFor(expanded));
		for (const callback of this.toggleCallbacks) callback(expanded);
		this.invalidate();
		this.ui?.requestRender?.();
	}

	merge(
		processChildren: any[],
		metaDelta: GroupMeta,
		onToggle: (expanded: boolean) => void,
	): void {
		for (const child of processChildren) this.itemWrappers.push(new FoldItem(child));
		this.meta.thinkingCount += metaDelta.thinkingCount;
		this.meta.toolCount += metaDelta.toolCount;
		if (metaDelta.durationMs !== undefined) {
			this.meta.durationMs = (this.meta.durationMs ?? 0) + metaDelta.durationMs;
		}
		this.toggleCallbacks.push(onToggle);
		this.summaryText.setText(this.summaryFor(this.expanded));
		if (this.expanded) this.rebuildChildren();
		onToggle(this.expanded);
		this.invalidate();
		this.ui?.requestRender?.();
	}
}

function finalizeTurnGroups(
	instance: any,
	config: ProcessFoldConfig,
	palette: Palette,
	requestedDurationMs?: number,
): void {
	const chat = instance?.chatContainer;
	if (!chat || !Array.isArray(chat.children)) return;

	const children = [...chat.children];
	const sessionManager = instance?.sessionManager ?? instance?.session?.sessionManager;
	const entries = typeof sessionManager?.getEntries === "function" ? sessionManager.getEntries() : [];
	const durationMap = buildTurnDurationMap(entries);

	const durationFor = (component: any, fallback?: number): number | undefined => {
		const messageId = component?.messageId;
		if (typeof messageId === "string" && durationMap.has(messageId)) {
			return durationMap.get(messageId);
		}
		return fallback;
	};

	const makeToggle = (
		executions: any[],
		intermediates: any[],
		finals: any[],
	) => (expanded: boolean) => {
		const fullyExpand = !config.twoLevel && expanded;
		for (const execution of executions) {
			if (typeof execution.setExpanded === "function") execution.setExpanded(fullyExpand);
		}
		for (const assistant of intermediates) {
			applyThinkingVisibility(assistant, expanded, false, fullyExpand, palette);
		}
		for (const assistant of finals) {
			applyThinkingVisibility(assistant, expanded, true, fullyExpand, palette);
		}
	};

	const buildRunOutput = (
		runChildren: any[],
		fallbackDuration?: number,
	): any[] => {
		const finalAssistant = runChildren[runChildren.length - 1];
		if (!(finalAssistant instanceof AssistantMessageComponent)) {
			return runChildren;
		}

		const intermediates: any[] = [];
		const executions: any[] = [];
		const processChildren: any[] = [];
		const dropped: any[] = [];
		for (const child of runChildren.slice(0, -1)) {
			if (child instanceof AssistantMessageComponent) {
				getOriginalMessage(child);
				if (!hasThinking(child)) {
					dropped.push(child);
					continue;
				}
				prepareIntermediateAssistant(child);
				intermediates.push(child);
				processChildren.push(child);
			} else if (isExecutionComponent(child)) {
				executions.push(child);
				processChildren.push(child);
			}
		}

		const finalHasThinking = hasThinking(finalAssistant);
		finalAssistant[FINALIZED_FLAG] = true;
		const durationMs = durationFor(finalAssistant, fallbackDuration);
		const droppedSet = new Set(dropped);

		if (processChildren.length === 0 && !finalHasThinking) {
			return runChildren.filter((child) => !droppedSet.has(child));
		}

		const thinkingCount = (finalHasThinking ? 1 : 0) + intermediates.length;
		const toolCount = executions.length;
		const group = new ProcessFoldGroup(
			instance.ui,
			processChildren,
			config,
			palette,
			{ thinkingCount, toolCount, durationMs },
			makeToggle(executions, intermediates, [finalAssistant]),
		);
		const moved = new Set(processChildren);
		const output: any[] = [];
		let inserted = false;
		for (const child of runChildren) {
			if (moved.has(child)) {
				if (!inserted) {
					output.push(group);
					inserted = true;
				}
				continue;
			}
			if (droppedSet.has(child)) continue;
			if (child === finalAssistant && !inserted) {
				output.push(group);
				inserted = true;
			}
			output.push(child);
		}
		if (!inserted) output.push(group);
		group.setExpanded(false);
		return output;
	};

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

		if (config.grouping === "message") {
			// Merge all model runs inside one user-message segment into one group.
			const existingGroup = seg.find((child) => child?.[GROUP_FLAG]) as ProcessFoldGroup | undefined;
			let startIdx = 0;
			for (let i = seg.length - 1; i >= 0; i--) {
				const child = seg[i];
				if (child instanceof AssistantMessageComponent && child?.[FINALIZED_FLAG]) {
					startIdx = i + 1;
					break;
				}
			}

			const pending = seg.slice(startIdx);
			const intermediates: any[] = [];
			const executions: any[] = [];
			const finals: any[] = [];
			const processChildren: any[] = [];
			const dropped = new Set<any>();
			let thinkingCount = 0;
			let toolCount = 0;
			let durationMs: number | undefined;
			const pendingFinalAssistants: any[] = [];
			for (const child of pending) {
				if (child instanceof AssistantMessageComponent && !child?.[FINALIZED_FLAG]) {
					getOriginalMessage(child);
					if (isFinalAssistantMessage(child)) pendingFinalAssistants.push(child);
				}
			}
			const lastPendingFinal = pendingFinalAssistants[pendingFinalAssistants.length - 1];

			for (const child of pending) {
				if (child?.[GROUP_FLAG] || (child instanceof AssistantMessageComponent && child?.[FINALIZED_FLAG])) {
					continue;
				}
				if (child instanceof AssistantMessageComponent) {
					getOriginalMessage(child);
					if (isFinalAssistantMessage(child)) {
						child[FINALIZED_FLAG] = true;
						finals.push(child);
						if (hasThinking(child)) thinkingCount++;
						const d = durationFor(child, child === lastPendingFinal ? requestedDurationMs : undefined);
						if (d !== undefined) durationMs = (durationMs ?? 0) + d;
					} else if (hasThinking(child)) {
						prepareIntermediateAssistant(child);
						intermediates.push(child);
						processChildren.push(child);
						thinkingCount++;
					} else {
						dropped.add(child);
					}
				} else if (isExecutionComponent(child)) {
					executions.push(child);
					processChildren.push(child);
					toolCount++;
				}
			}

			const needsGroup = processChildren.length > 0 || finals.some((child) => hasThinking(child));
			let createdGroup: ProcessFoldGroup | undefined;
			if (needsGroup) {
				if (existingGroup) {
					existingGroup.merge(
						processChildren,
						{ thinkingCount, toolCount, durationMs },
						makeToggle(executions, intermediates, finals),
					);
				} else {
					createdGroup = new ProcessFoldGroup(
						instance.ui,
						processChildren,
						config,
						palette,
						{ thinkingCount, toolCount, durationMs },
						makeToggle(executions, intermediates, finals),
					);
				}
			}

			const moved = new Set(processChildren);
			const updatedPending: any[] = [];
			let inserted = Boolean(existingGroup);
			for (const child of pending) {
				if (moved.has(child)) {
					if (!inserted && createdGroup) {
						updatedPending.push(createdGroup);
						inserted = true;
					}
					continue;
				}
				if (dropped.has(child)) continue;
				if (
					!inserted &&
					createdGroup &&
					((child instanceof AssistantMessageComponent && finals.includes(child)) || child === pending[pending.length - 1])
				) {
					updatedPending.push(createdGroup);
					inserted = true;
				}
				updatedPending.push(child);
			}
			if (!inserted && createdGroup) updatedPending.push(createdGroup);
			if (createdGroup) createdGroup.setExpanded(false);

			newChildren.push(...seg.slice(0, startIdx), ...updatedPending);
			cursor = segment.end;
			continue;
		}

		// Default "run" grouping: one group per model run.
		let run: any[] = [];
		const lastFinalIndex = (() => {
			let idx = -1;
			seg.forEach((child, index) => {
				if (
					child instanceof AssistantMessageComponent &&
					!child?.[FINALIZED_FLAG] &&
					isFinalAssistantMessage(child)
				) {
					idx = index;
				}
			});
			return idx;
		})();

		const flushRaw = () => {
			if (run.length > 0) {
				newChildren.push(...run);
				run = [];
			}
		};

		seg.forEach((child, index) => {
			const isExistingGroup = Boolean(child?.[GROUP_FLAG]);
			const isFinalizedAssistant =
				child instanceof AssistantMessageComponent && Boolean(child?.[FINALIZED_FLAG]);
			if (isExistingGroup || isFinalizedAssistant) {
				flushRaw();
				newChildren.push(child);
				return;
			}

			if (child instanceof AssistantMessageComponent) {
				getOriginalMessage(child);
				run.push(child);
				if (isFinalAssistantMessage(child)) {
					const fallback = index === lastFinalIndex ? requestedDurationMs : undefined;
					newChildren.push(...buildRunOutput(run, fallback));
					run = [];
				}
				return;
			}
			if (isExecutionComponent(child)) {
				run.push(child);
				return;
			}
			// Keep unrelated components in order while still allowing the surrounding
			// run to be grouped.
			run.push(child);
		});
		flushRaw();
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
	const palette = buildPalette(config.colors);

	const proto = InteractiveMode?.prototype as any;
	if (
		!proto ||
		typeof proto.renderInitialMessages !== "function" ||
		typeof proto.handleEvent !== "function" ||
		typeof AssistantMessageComponent !== "function" ||
		typeof ToolExecutionComponent !== "function" ||
		typeof UserMessageComponent !== "function"
	) {
		return;
	}

	pi.on("session_start", async (_event, ctx) => {
		activeTheme = (ctx.ui as any)?.theme;
	});

	const safeFinalize = (instance: any, durationMs?: number) => {
		try {
			finalizeTurnGroups(instance, config.processFold, palette, durationMs);
		} catch {
			// Never break rendering or event handling if Pi internals change.
		}
	};

	const handle = patchPrototypeMethods(proto, [
		{
			method: "renderInitialMessages",
			symbol: ORIG_RENDER_INITIAL,
			create: (original) =>
				function (this: any, ...args: any[]) {
					const result = original.apply(this, args);
					safeFinalize(this);
					return result;
				},
		},
		{
			method: "renderSessionEntries",
			symbol: ORIG_RENDER_SESSION_ENTRIES,
			create: (original) =>
				function (this: any, ...args: any[]) {
					const result = original.apply(this, args);
					safeFinalize(this);
					return result;
				},
		},
		{
			method: "handleEvent",
			symbol: ORIG_HANDLE_EVENT,
			create: (original) =>
				async function (this: any, event: any) {
					const result = await original.call(this, event);
					if (event?.type === "agent_start") {
						if (typeof this[RUN_STARTED_AT] !== "number") this[RUN_STARTED_AT] = Date.now();
					}
					if (event?.type === "agent_settled") {
						const started = this[RUN_STARTED_AT];
						const durationMs = typeof started === "number" ? Date.now() - started : undefined;
						this[RUN_STARTED_AT] = undefined;
						safeFinalize(this, durationMs);
					}
					return result;
				},
		},
	]);

	if (handle.patchedMethods.length > 0) {
		pi.on("session_shutdown", async () => {
			handle.restore();
		});
	}
}
