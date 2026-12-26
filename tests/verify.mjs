#!/usr/bin/env node
/**
 * Verification script for pi-usage-footer.
 *
 * Uses synthetic session files + tmux to test historical rendering, parallel
 * tool calls, error tool results, compaction summary, regular/fullscreen TUI
 * modes, two-level expansion, state reset, config overrides, and /footer.
 *
 * Requirements: node, tmux, pi (no model calls are made).
 *
 * Usage: node tests/verify.mjs
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORK_DIR = mkdtempSync(join(tmpdir(), "pi-usage-footer-test-"));
const PANE_WIDTH = 140;
const PANE_HEIGHT = 60;
let failures = 0;
const sessionsToCleanup = new Set();

function log(message) {
	process.stdout.write(`${message}\n`);
}

function pass(name) {
	log(`  ✓ ${name}`);
}

function fail(name, detail) {
	failures++;
	log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
}

function expect(name, condition, detail) {
	if (condition) pass(name);
	else fail(name, detail);
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function tmux(...args) {
	return execFileSync("tmux", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function killSession(name) {
	try {
		tmux("kill-session", "-t", name);
	} catch {}
	sessionsToCleanup.delete(name);
}

function shq(value) {
	return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function launch(name, piArgs, env = {}, cwd = PACKAGE_DIR) {
	killSession(name);
	const envPrefix = Object.entries(env)
		.map(([k, v]) => `${k}=${shq(v)}`)
		.join(" ");
	const command = `cd ${shq(cwd)} && ${envPrefix ? `env ${envPrefix} ` : ""}pi ${piArgs.map(shq).join(" ")}`;
	tmux("new-session", "-d", "-s", name, "-x", String(PANE_WIDTH), "-y", String(PANE_HEIGHT), command);
	sessionsToCleanup.add(name);
}

function capture(name) {
	try {
		return tmux("capture-pane", "-pt", name);
	} catch {
		return "";
	}
}

async function waitFor(name, predicate, timeoutMs = 10000) {
	const deadline = Date.now() + timeoutMs;
	let last = "";
	while (Date.now() < deadline) {
		last = capture(name);
		if (predicate(last)) return last;
		await sleep(150);
	}
	return last;
}

function findRow(text, needle) {
	const lines = text.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const col = lines[i].indexOf(needle);
		if (col >= 0) return { row: i + 1, col: col + 2 };
	}
	return undefined;
}

async function click(name, needle) {
	const visible = capture(name);
	const hit = findRow(visible, needle);
	if (!hit) throw new Error(`Could not find clickable text: ${needle}`);
	const press = [...Buffer.from(`\x1b[<0;${hit.col};${hit.row}M`, "utf8")].map((b) => b.toString(16));
	const release = [...Buffer.from(`\x1b[<0;${hit.col};${hit.row}m`, "utf8")].map((b) => b.toString(16));
	tmux("send-keys", "-t", name, "-H", ...press);
	await sleep(80);
	tmux("send-keys", "-t", name, "-H", ...release);
	await sleep(350);
}

function writeDefaultConfig() {
	const path = join(WORK_DIR, "default-config.json");
	writeFileSync(path, "{}");
	return path;
}

let entrySeq = 0;
let parentId = null;
let baseMs = Date.parse("2026-01-01T00:00:00Z");

function resetSessionBuilder() {
	entrySeq = 0;
	parentId = null;
	baseMs = Date.parse("2026-01-01T00:00:00Z");
}

function addEntry(entries, fields, customId) {
	const id = customId ?? `e${String(++entrySeq).padStart(4, "0")}`;
	const timestamp = fields.timestamp ?? new Date(baseMs + entrySeq * 1000).toISOString();
	const entry = { ...fields, id, parentId, timestamp };
	parentId = id;
	entries.push(entry);
	return entry;
}

function userMessage(entries, text) {
	return addEntry(entries, {
		type: "message",
		message: { role: "user", content: [{ type: "text", text }], timestamp: baseMs + entrySeq * 1000 },
	});
}

function assistantMessage(entries, { content, stopReason = "stop", usage = {}, durationMs = 1200 }) {
	return addEntry(entries, {
		type: "message",
		message: {
			role: "assistant",
			content,
			api: "openai-completions",
			provider: "opendesign",
			model: "deepseek-v4.1-flash-eco",
			usage: {
				input: 100,
				output: 20,
				cacheRead: 50,
				cacheWrite: 0,
				totalTokens: 170,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				...usage,
			},
			stopReason,
			timestamp: baseMs + entrySeq * 1000,
			durationMs,
		},
	});
}

function toolResult(entries, { toolCallId, toolName, text, isError = false, durationMs = 12 }) {
	return addEntry(entries, {
		type: "message",
		message: {
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text }],
			isError,
			durationMs,
			timestamp: baseMs + entrySeq * 1000,
		},
	});
}

function writeMainSession() {
	resetSessionBuilder();
	const entries = [];
	const header = {
		type: "session",
		version: 3,
		id: "synthetic-main",
		timestamp: new Date(baseMs).toISOString(),
		cwd: PACKAGE_DIR,
	};
	userMessage(entries, "合成测试：多轮工具调用");
	assistantMessage(entries, {
		stopReason: "toolUse",
		content: [
			{ type: "thinking", thinking: "FIRST_THINKING_SECRET：先写文件再执行命令。" },
			{ type: "text", text: "PRE_TOOL_TEXT_SECRET" },
			{ type: "toolCall", id: "call_write", name: "write", arguments: { file_path: "/tmp/fake-a.txt", content: "hello" } },
			{ type: "toolCall", id: "call_bash_ok", name: "bash", arguments: { command: "echo hi" } },
		],
	});
	toolResult(entries, { toolCallId: "call_write", toolName: "write", text: "Successfully wrote /tmp/fake-a.txt" });
	toolResult(entries, { toolCallId: "call_bash_ok", toolName: "bash", text: "TOOL_OK_OUTPUT_SECRET" });
	assistantMessage(entries, {
		stopReason: "toolUse",
		content: [
			{ type: "thinking", thinking: "SECOND_THINKING_SECRET：再执行一个会失败的命令。" },
			{ type: "toolCall", id: "call_bash_fail", name: "bash", arguments: { command: "exit 1" } },
		],
	});
	toolResult(entries, {
		toolCallId: "call_bash_fail",
		toolName: "bash",
		text: "TOOL_ERROR_OUTPUT_SECRET",
		isError: true,
		durationMs: 21,
	});
	assistantMessage(entries, {
		stopReason: "stop",
		content: [
			{ type: "thinking", thinking: "THIRD_THINKING_SECRET：总结结果。" },
			{ type: "text", text: "FINAL_ANSWER_SECRET_ONE" },
		],
	});
	userMessage(entries, "合成测试：第二轮");
	assistantMessage(entries, {
		stopReason: "stop",
		content: [
			{ type: "thinking", thinking: "FOURTH_THINKING_SECRET：直接回答第二轮。" },
			{ type: "text", text: "FINAL_ANSWER_SECRET_TWO" },
		],
	});

	const file = join(WORK_DIR, "main-session.jsonl");
	writeFileSync(file, [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");
	return file;
}

function writeCompactionSession() {
	resetSessionBuilder();
	const entries = [];
	const header = {
		type: "session",
		version: 3,
		id: "synthetic-compaction",
		timestamp: new Date(baseMs).toISOString(),
		cwd: PACKAGE_DIR,
	};
	const compaction = addEntry(
		entries,
		{
			type: "compaction",
			summary: "COMPACTION_SUMMARY_SECRET",
			firstKeptEntryId: "compaction-entry",
			tokensBefore: 50000,
			details: { readFiles: [], modifiedFiles: [] },
			fromHook: false,
		},
		"compaction-entry",
	);
	compaction.message = undefined;
	userMessage(entries, "压缩测试：继续任务");
	assistantMessage(entries, {
		stopReason: "stop",
		content: [
			{ type: "thinking", thinking: "COMPACTED_THINKING_SECRET" },
			{ type: "text", text: "COMPACTED_FINAL_ANSWER" },
		],
	});
	const file = join(WORK_DIR, "compaction-session.jsonl");
	writeFileSync(file, [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");
	return file;
}

function writeBranchSession() {
	resetSessionBuilder();
	const entries = [];
	const header = {
		type: "session",
		version: 3,
		id: "synthetic-branch",
		timestamp: new Date(baseMs).toISOString(),
		cwd: PACKAGE_DIR,
	};
	const root = userMessage(entries, "分支测试");
	assistantMessage(entries, {
		stopReason: "stop",
		content: [
			{ type: "thinking", thinking: "BRANCH_A_THINKING_SECRET" },
			{ type: "text", text: "BRANCH_A_ANSWER" },
		],
	});
	// Second branch leaf from the same user message; file order makes it current.
	parentId = root.id;
	assistantMessage(entries, {
		stopReason: "stop",
		content: [
			{ type: "thinking", thinking: "BRANCH_B_THINKING_SECRET" },
			{ type: "text", text: "BRANCH_B_ANSWER" },
		],
	});
	const file = join(WORK_DIR, "branch-session.jsonl");
	writeFileSync(file, [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n");
	return file;
}

function writeConfig(overrides) {
	const path = join(WORK_DIR, "config.json");
	writeFileSync(path, JSON.stringify(overrides, null, 2));
	return path;
}

function assertNoSecrets(name, text, secrets) {
	for (const secret of secrets) {
		expect(`${name}: hidden ${secret}`, !text.includes(secret), `found ${secret} in transcript`);
	}
}

async function testRpcCommands(configPath) {
	log("RPC commands (/usage, /footer)");
	const result = spawnSync(
		"node",
		[
			"--input-type=module",
			"-e",
			`
import { spawn } from "node:child_process";
const p = spawn("pi", ["--mode","rpc","--no-session","-ne","-e",${JSON.stringify(PACKAGE_DIR)}], { env: { ...process.env, PI_USAGE_FOOTER_CONFIG: ${JSON.stringify(configPath)} }, stdio: ["pipe","pipe","pipe"] });
let buf = ""; const out = [];
p.stdout.on("data", d => { buf += d; const lines = buf.split("\\n"); buf = lines.pop() ?? ""; for (const l of lines) if (l.trim()) out.push(JSON.parse(l)); });
p.stderr.on("data", () => {});
const send = o => p.stdin.write(JSON.stringify(o) + "\\n");
setTimeout(() => send({ id: "c1", type: "get_commands" }), 800);
setTimeout(() => send({ id: "p1", type: "prompt", message: "/usage" }), 1400);
setTimeout(() => send({ id: "p2", type: "prompt", message: "/footer off" }), 2000);
setTimeout(() => { p.kill(); console.log(JSON.stringify(out)); process.exit(0); }, 3200);
`,
		],
		{ encoding: "utf8", timeout: 15000 },
	);
	expect("RPC child exits 0", result.status === 0, result.stderr);
	let records = [];
	try {
		records = JSON.parse(result.stdout.trim().split("\n").pop() ?? "[]");
	} catch (error) {
		fail("RPC output parses", String(error));
		return;
	}
	const commands = records.find((r) => r.id === "c1")?.data?.commands ?? [];
	expect("registers /usage", commands.some((c) => c.name === "usage"));
	expect("registers /footer", commands.some((c) => c.name === "footer"));
	const usageNotify = records.find((r) => r.type === "extension_ui_request" && r.method === "notify" && String(r.message).includes("用量统计"));
	expect("/usage shows stats", Boolean(usageNotify), JSON.stringify(records.find((r) => r.id === "p1")));
	expect("/usage includes cache hit", usageNotify ? usageNotify.message.includes("缓存命中") : false);
	expect("/usage includes output speed", usageNotify ? usageNotify.message.includes("输出速度") : false);
}

async function testInteractiveSession({ name, sessionFile, tuiMode, env, clickTests = false }) {
	const t = `pf-${name}`;
	log(`Interactive session: ${name} (${tuiMode})`);
	launch(t, ["--session", sessionFile, "-ne", "-e", PACKAGE_DIR, "--tui-mode", tuiMode], env);
	let text = await waitFor(t, (s) => s.includes("FINAL_ANSWER_SECRET") && s.includes("▸"), 12000);
	expect("turn collapsed to ▸ 思考", text.includes("▸ 思考"), text.slice(-600));
	expect("final answers visible", text.includes("FINAL_ANSWER_SECRET_ONE") && text.includes("FINAL_ANSWER_SECRET_TWO"));
	assertNoSecrets(name, text, ["FIRST_THINKING_SECRET", "SECOND_THINKING_SECRET", "THIRD_THINKING_SECRET", "FOURTH_THINKING_SECRET", "PRE_TOOL_TEXT_SECRET", "TOOL_OK_OUTPUT_SECRET", "TOOL_ERROR_OUTPUT_SECRET"]);
	expect(
		"two turns produce two collapsed groups",
		(text.match(/▸ 思考/g) ?? []).length === 2,
		`found ${(text.match(/▸ 思考/g) ?? []).length}`,
	);

	if (clickTests) {
		// First click: reveals folded steps, not full contents.
		await click(t, "▸ 思考");
		text = await waitFor(t, (s) => s.includes("▾ 思考") && s.includes("Thinking..."), 3000);
		expect("group expands to ▾ 思考", text.includes("▾ 思考"));
		expect("expanded group shows Thinking... labels", text.includes("Thinking..."));
		expect("parallel tools show as compact summaries", text.includes("write /tmp/fake-a.txt") && text.includes("$ echo hi"));
		expect("error tool summary is present", text.includes("$ exit 1") && text.includes("✗"));
		assertNoSecrets(name, text, ["FIRST_THINKING_SECRET", "SECOND_THINKING_SECRET", "TOOL_OK_OUTPUT_SECRET", "TOOL_ERROR_OUTPUT_SECRET"]);

		// Click one Thinking... item: expands that thinking only.
		await click(t, "Thinking...");
		text = await waitFor(t, (s) => s.includes("FIRST_THINKING_SECRET"), 2500);
		expect("clicking Thinking... expands thinking", text.includes("FIRST_THINKING_SECRET"), text.slice(-800));
		expect("other thinking still folded", text.includes("Thinking..."));

		// Click a tool summary: expands full tool output.
		await click(t, "$ echo hi");
		text = await waitFor(t, (s) => s.includes("TOOL_OK_OUTPUT_SECRET"), 2500);
		expect("clicking tool summary expands its output", text.includes("TOOL_OK_OUTPUT_SECRET"), text.slice(-800));

		// Collapse group, reopen: per-item thinking/tool expansion state is reset.
		await click(t, "▾ 思考");
		text = await waitFor(t, (s) => s.includes("▸ 思考") && !s.includes("TOOL_OK_OUTPUT_SECRET"), 3000);
		expect("group collapses", text.includes("▸ 思考"));
		expect("collapsed group hides all secrets", !text.includes("FIRST_THINKING_SECRET") && !text.includes("TOOL_OK_OUTPUT_SECRET"));
		await click(t, "▸ 思考");
		text = await waitFor(t, (s) => s.includes("Thinking...") && s.includes("$ echo hi"), 3000);
		expect("reopened group has Thinking... again", text.includes("Thinking..."));
		assertNoSecrets(name, text, ["FIRST_THINKING_SECRET", "SECOND_THINKING_SECRET", "THIRD_THINKING_SECRET", "FOURTH_THINKING_SECRET", "TOOL_OK_OUTPUT_SECRET"]);
	}
	killSession(t);
}

async function testCompactionSession(configPath) {
	log("Compaction summary + post-compaction turn");
	const sessionFile = writeCompactionSession();
	const t = "pf-compaction";
	launch(t, ["--session", sessionFile, "-ne", "-e", PACKAGE_DIR, "--tui-mode", "fullscreen"], { PI_USAGE_FOOTER_CONFIG: configPath });
	let text = await waitFor(t, (s) => s.includes("COMPACTED_FINAL_ANSWER"), 12000);
	expect("compaction entry is rendered", text.includes("[compaction]") && text.includes("Compacted from 50,000 tokens"), text.slice(-800));
	expect("post-compaction turn grouped", text.includes("▸ 思考"));
	assertNoSecrets("compaction", text, ["COMPACTED_THINKING_SECRET"]);
	// Ctrl+O expands the compaction summary component.
	tmux("send-keys", "-t", t, "C-o");
	text = await waitFor(t, (s) => s.includes("COMPACTION_SUMMARY_SECRET"), 3000);
	expect("compaction summary expands with Ctrl+O", text.includes("COMPACTION_SUMMARY_SECRET"), text.slice(-800));
	killSession(t);
}

async function testConfigAndFooter(configPath) {
	log("Config overrides + /footer toggle");
	const sessionFile = writeMainSession();
	const customConfig = writeConfig({
		footer: { showContext: false, showSpeed: true, hideUnknownSpeed: true, showContextWindow: true },
		processFold: { label: "过程", style: "none", showCounts: true, twoLevel: false },
	});
	const t = "pf-config";
	launch(t, ["--session", sessionFile, "-ne", "-e", PACKAGE_DIR, "--tui-mode", "fullscreen"], { PI_USAGE_FOOTER_CONFIG: customConfig });
	let text = await waitFor(t, (s) => s.includes("FINAL_ANSWER_SECRET"), 12000);
	expect("custom label with counts", text.includes("▸ 过程 · 3 思考 / 3 调用") && text.includes("▸ 过程 · 1 思考 / 0 调用"), text.slice(-600));
	// Footer should hide 0.0% context when showContext=false.
	const footerMatches = text.split("\n").filter((line) => line.includes(PACKAGE_DIR) && line.includes("deepseek"));
	expect("custom footer still shows model", footerMatches.length > 0);
	expect("context percentage hidden by config", !text.includes("0.0%"), footerMatches.join(" | "));

	// twoLevel=false: first click fully expands thinking.
	await click(t, "▸ 过程");
	text = await waitFor(t, (s) => s.includes("FIRST_THINKING_SECRET"), 3000);
	expect("twoLevel=false expands thinking directly", text.includes("FIRST_THINKING_SECRET"), text.slice(-700));

	// /footer off restores built-in footer (cwd line without model on same row).
	killSession(t);
	launch(t, ["--session", sessionFile, "-ne", "-e", PACKAGE_DIR, "--tui-mode", "fullscreen"], { PI_USAGE_FOOTER_CONFIG: configPath });
	text = await waitFor(t, (s) => s.includes("FINAL_ANSWER_SECRET"), 12000);
	const customFooterLine = text.split("\n").find((line) => line.includes(PACKAGE_DIR) && line.includes("deepseek"));
	expect("custom footer active before toggle", Boolean(customFooterLine), text.slice(-400));
	tmux("send-keys", "-t", "pf-config", "/footer off");
	await sleep(100);
	tmux("send-keys", "-t", "pf-config", "Enter");
	text = await waitFor(t, (s) => !s.split("\n").some((line) => line.includes(PACKAGE_DIR) && line.includes("deepseek")), 3000);
	const afterOff = text.split("\n").find((line) => line.includes(PACKAGE_DIR) && line.includes("deepseek"));
	expect("/footer off switches to built-in footer", !afterOff, afterOff);
	tmux("send-keys", "-t", "pf-config", "/footer on");
	await sleep(100);
	tmux("send-keys", "-t", "pf-config", "Enter");
	text = await waitFor(t, (s) => {
		const line = s.split("\n").find((l) => l.includes(PACKAGE_DIR) && l.includes("deepseek"));
		return Boolean(line);
	}, 3000);
	expect("/footer on restores custom footer", Boolean(text.split("\n").find((l) => l.includes(PACKAGE_DIR) && l.includes("deepseek"))));
	killSession(t);
}

async function testTreeNavigation(configPath) {
	log("/tree navigation regrouping");
	const sessionFile = writeBranchSession();
	const t = "pf-tree";
	launch(t, ["--session", sessionFile, "-ne", "-e", PACKAGE_DIR, "--tui-mode", "fullscreen"], { PI_USAGE_FOOTER_CONFIG: configPath });
	let text = await waitFor(t, (s) => s.includes("BRANCH_B_ANSWER"), 12000);
	expect("initial branch rendered", text.includes("BRANCH_B_ANSWER") && !text.includes("BRANCH_A_ANSWER"), text.slice(-600));
	expect("initial branch grouped", text.includes("▸ 思考"));
	assertNoSecrets("tree initial", text, ["BRANCH_A_THINKING_SECRET", "BRANCH_B_THINKING_SECRET"]);

	tmux("send-keys", "-t", t, "/tree");
	await sleep(100);
	tmux("send-keys", "-t", t, "Enter");
	await sleep(500);
	// Move to sibling branch entry and select it.
	tmux("send-keys", "-t", t, "Up");
	await sleep(150);
	tmux("send-keys", "-t", t, "Enter");
	text = await waitFor(t, (s) => s.includes("BRANCH_A_ANSWER"), 5000);
	if (!text.includes("BRANCH_A_ANSWER")) {
		log("  tree selector screen:");
		log(capture(t).split("\n").slice(-25).join("\n"));
	}
	expect("/tree switches to other branch", text.includes("BRANCH_A_ANSWER"), text.slice(-800));
	expect("tree branch turn regrouped", text.includes("▸ 思考"));
	assertNoSecrets("tree after switch", text, ["BRANCH_A_THINKING_SECRET", "BRANCH_B_THINKING_SECRET"]);
	killSession(t);
}

async function main() {
	const configPath = writeDefaultConfig();
	const defaults = { PI_USAGE_FOOTER_CONFIG: configPath };

	await testRpcCommands(configPath);

	const mainSession = writeMainSession();
	await testInteractiveSession({ name: "regular", sessionFile: mainSession, tuiMode: "regular", env: defaults, clickTests: false });
	await testInteractiveSession({ name: "fullscreen", sessionFile: mainSession, tuiMode: "fullscreen", env: defaults, clickTests: true });

	await testCompactionSession(configPath);
	await testTreeNavigation(configPath);
	await testConfigAndFooter(configPath);
}

try {
	await main();
} catch (error) {
	fail("test runner", error?.stack || String(error));
} finally {
	for (const name of [...sessionsToCleanup]) killSession(name);
	try {
		rmSync(WORK_DIR, { recursive: true, force: true });
	} catch {}
	const lines = ["", failures === 0 ? "All checks passed." : `${failures} check(s) failed.`];
	log(lines.join("\n"));
	process.exit(failures === 0 ? 0 : 1);
}
