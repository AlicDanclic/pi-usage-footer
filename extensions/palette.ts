/**
 * Shared blue palette used for process-fold, thinking labels and tool/command
 * summaries. Colors are concrete RGB values so Pi's theme layer can adapt
 * them to the terminal's truecolor / 256-color mode. Hex values come from
 * usage-footer.json `colors` (configurable).
 */
import { rgbColor, type Color } from "@earendil-works/pi-tui";
import type { ColorsConfig } from "./config.ts";

export const DEFAULT_COLOR_HEX: ColorsConfig = {
	groupHeader: "#6fb6ff",
	thinking: "#91d9ff",
	execution: "#4d93e1",
	prompt: "#2a71bd",
	accent: "#6fb6ff",
	highlight: "#b4feff",
};

function hexToColor(value: string | undefined, fallback: string): Color {
	const raw = (value ?? "").trim().replace(/^#/, "");
	const normalized = /^[0-9a-fA-F]{6}$/.test(raw) ? raw : fallback.replace(/^#/, "");
	const numeric = Number.parseInt(normalized, 16);
	return rgbColor((numeric >> 16) & 0xff, (numeric >> 8) & 0xff, numeric & 0xff);
}

export interface Palette {
	groupHeader: Color;
	thinking: Color;
	execution: Color;
	prompt: Color;
	accent: Color;
	highlight: Color;
}

export function buildPalette(colors: Partial<ColorsConfig> = {}): Palette {
	return {
		groupHeader: hexToColor(colors.groupHeader, DEFAULT_COLOR_HEX.groupHeader),
		thinking: hexToColor(colors.thinking, DEFAULT_COLOR_HEX.thinking),
		execution: hexToColor(colors.execution, DEFAULT_COLOR_HEX.execution),
		prompt: hexToColor(colors.prompt, DEFAULT_COLOR_HEX.prompt),
		accent: hexToColor(colors.accent, DEFAULT_COLOR_HEX.accent),
		highlight: hexToColor(colors.highlight, DEFAULT_COLOR_HEX.highlight),
	};
}

export const BLUE_PALETTE = buildPalette();

export function paintText(theme: any, text: string, color: Color, options: Record<string, unknown> = {}): string {
	if (theme && typeof theme.style === "function") {
		try {
			return theme.style(text, { fg: color, ...options });
		} catch {}
	}
	const rgb = color as any;
	if (typeof rgb?.r === "number") {
		return `\x1b[38;2;${Math.round(rgb.r)};${Math.round(rgb.g)};${Math.round(rgb.b)}m${text}\x1b[39m`;
	}
	return text;
}
