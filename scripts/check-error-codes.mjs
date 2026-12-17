#!/usr/bin/env node
// 静态近似检查：插件的错误出口是否都带 status + code，且 code 在 ERROR-CODES.md §3 词表里。
//
//   node scripts/check-error-codes.mjs [插件目录] [--json]
//
// 2026-12-17 第二轮打磨重写：旧版在「0 个 errorResponse」时 R1 恒过、把 loader 里的
// 裸 throw 记成 ok:true，是假绿灯。现在：
//   R1  每个 errorResponse 必须显式带 code 参数；全仓 0 个 errorResponse 直接失败；
//       任何 new Response 带 status 404/401 却不含 code 也失败；
//   R2  code 字面量必须在词表内；
//   R3  loader / loader.fetch 可达路径里的裸 throw new Error 判失败；
//   R4  404 不许用在「不支持的端点」；
//   R5  401 必须带 X-Magpie-Sign-In（expired / kept）或 signIn 标记；
//   R6  流式错误帧必须带 status；
//   R7  message 不许是空泛措辞；
//   R8  超时类不许落 502；
//   R9  词表里每个 code 至少有一条测试提到。
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// §3 词表（加码要改 ERROR-CODES.md 并升版本，这里同步）
const CODES = new Set([
  "sign_in_required",
  "session_expired",
  "audit_blocked",
  "invalid_request",
  "model_not_found",
  "concurrency_conflict",
  "rate_limited",
  "upstream_unavailable",
  "upstream_timeout",
  "upstream_error",
  "internal_error",
  "not_implemented",
]);

const MODELISH = /模型|model|ModelNotFound|reasoning|embedding/i;
const ENDPOINTISH = /端点|endpoint|不支持|unsupported|not_found|Not Found/i;
const VAGUE_MESSAGE = /(?:message|error)\s*:\s*["'`](?:服务异常|AI服务异常|未知错误|出错了)["'`]/;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function targets(dir) {
  const out = [];
  const push = (p) => { if (fs.existsSync(p) && fs.statSync(p).isFile()) out.push(p); };
  push(path.join(dir, "index.mjs"));
  const src = path.join(dir, "src");
  if (fs.existsSync(src)) {
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith(".mjs")) out.push(p);
      }
    };
    walk(src);
  }
  return out;
}

// 从开括号找到配对的闭括号（跳过字符串与注释）
function matchBalanced(src, openIdx) {
  const open = src[openIdx];
  const close = open === "(" ? ")" : open === "{" ? "}" : "]";
  let depth = 0;
  let quote = "";
  for (let i = openIdx; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      if (nl < 0) return -1;
      i = nl;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitArgs(src, openIdx, closeIdx) {
  const args = [];
  let depth = 0;
  let quote = "";
  let start = openIdx + 1;
  for (let i = openIdx + 1; i < closeIdx; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "(" || c === "{" || c === "[") depth += 1;
    else if (c === ")" || c === "}" || c === "]") depth -= 1;
    else if (c === "," && depth === 0) {
      args.push(src.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = src.slice(start, closeIdx).trim();
  if (tail) args.push(tail);
  return args;
}

function lineOf(src, idx) {
  return src.slice(0, idx).split("\n").length;
}

function isCommentLine(src, idx) {
  const start = src.lastIndexOf("\n", idx) + 1;
  const line = src.slice(start, src.indexOf("\n", idx) === -1 ? src.length : src.indexOf("\n", idx)).trim();
  return line.startsWith("//") || line.startsWith("*") || line.startsWith("/*");
}

function isDefinition(src, idx) {
  return /function\s+$/.test(src.slice(Math.max(0, idx - 40), idx));
}

/** loader / loader.fetch 可达的代码块范围（大括号配对）。 */
function loaderRanges(src) {
  const ranges = [];
  for (const m of src.matchAll(/\b(?:async\s+)?loader\s*\([^)]*\)\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchBalanced(src, open);
    if (close > open) ranges.push([open, close]);
  }
  return ranges;
}

function checkFile(file, src) {
  const results = [];
  const rel = path.basename(file);

  // ── R1 / R2 / R4 / R5：errorResponse 调用 ───────────────────────────
  let callCount = 0;
  let r1Bad = 0;
  for (const m of src.matchAll(/\berrorResponse\s*\(/g)) {
    if (isCommentLine(src, m.index) || isDefinition(src, m.index)) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBalanced(src, open);
    if (close < 0) continue;
    callCount += 1;
    const args = splitArgs(src, open, close);
    const ln = lineOf(src, m.index);
    const whole = src.slice(m.index, close + 1);
    if (args.length < 3) {
      r1Bad += 1;
      results.push({
        rule: "R1", ok: false, file: rel, line: ln,
        message: "errorResponse 没有显式 code 参数（签名应为 status, code, message[, headers]）",
      });
    } else {
      const codeArg = args[1].trim();
      const lit = codeArg.match(/^["'`]([a-z0-9_]+)["'`]$/);
      if (lit && !CODES.has(lit[1])) {
        results.push({
          rule: "R2", ok: false, file: rel, line: ln,
          message: `code "${lit[1]}" 不在词表里`,
        });
      }
      if (args[0].trim() === "401") {
        if (!/X-Magpie-Sign-In/.test(whole) || !/(expired|kept)/.test(whole)) {
          results.push({
            rule: "R5", ok: false, file: rel, line: ln,
            message: "401 errorResponse 缺 X-Magpie-Sign-In（expired 或 kept）",
          });
        }
      }
      const ctx = src.split("\n").slice(ln - 2, ln + 2).join(" ");
      if (/\b404\b/.test(whole) && ENDPOINTISH.test(ctx) && !MODELISH.test(ctx)) {
        results.push({
          rule: "R4", ok: false, file: rel, line: ln,
          message: "404 用在「不支持的端点」上 —— 会被宿主当成模型不存在，应改为 501 + not_implemented",
        });
      }
    }
  }
  if (callCount > 0 && r1Bad === 0) {
    results.push({ rule: "R1", ok: true, file: rel, line: 0, message: `errorResponse 调用 ${callCount} 处，均带显式 code 参数` });
  }

  // ── R1b：new Response 带 404 / 401 却没有任何 code ──────────────────
  for (const m of src.matchAll(/\bnew\s+Response\s*\(/g)) {
    if (isCommentLine(src, m.index)) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBalanced(src, open);
    if (close < 0) continue;
    const whole = src.slice(m.index, close + 1);
    if (!/\bstatus\s*:\s*(?:404|401)\b/.test(whole)) continue;
    if (/["']code["']\s*:|\bmodel_not_found\b|\bsession_expired\b|\bsign_in_required\b/.test(whole)) continue;
    results.push({
      rule: "R1", ok: false, file: rel, line: lineOf(src, m.index),
      message: "new Response 返回 404/401 却缺 code —— 宿主拿不到稳定错误码",
    });
  }

  // ── R2：其它形态的 code 字面量（跳过注释）───────────────────────────
  for (const m of src.matchAll(/\bcode\s*:\s*["'`]([a-z0-9_]+)["'`]/g)) {
    if (isCommentLine(src, m.index)) continue;
    if (!CODES.has(m[1])) {
      results.push({
        rule: "R2", ok: false, file: rel, line: lineOf(src, m.index),
        message: `错误帧里的 code "${m[1]}" 不在词表里`,
      });
    }
  }

  // ── R3：loader / loader.fetch 可达路径禁止裸 throw new Error ─────────
  const ranges = loaderRanges(src);
  if (ranges.length > 0) {
    let naked = 0;
    for (const [start, end] of ranges) {
      const body = src.slice(start, end + 1);
      for (const m of body.matchAll(/throw\s+new\s+Error\s*\(/g)) {
        naked += 1;
        results.push({
          rule: "R3", ok: false, file: rel, line: lineOf(src, start + m.index),
          message: "loader / loader.fetch 路径出现裸 throw new Error —— 改用 upstreamError(message, { status, code }) 或返回 errorResponse",
        });
      }
    }
    if (naked === 0) {
      results.push({ rule: "R3", ok: true, file: rel, line: 0, message: `loader 路径 ${ranges.length} 处，0 处裸 throw` });
    }
  }

  // ── R5b：status: 401 的上下文要有 signIn 标记 ───────────────────────
  for (const m of src.matchAll(/\bstatus\s*:\s*401\b/g)) {
    if (isCommentLine(src, m.index)) continue;
    const window = src.slice(Math.max(0, m.index - 120), m.index + 320);
    if (!/\bcode\b/.test(window)) continue;
    if (/X-Magpie-Sign-In|signIn\s*:\s*["'](?:expired|kept)["']/.test(window)) continue;
    results.push({
      rule: "R5", ok: false, file: rel, line: lineOf(src, m.index),
      message: "status 401 缺 X-Magpie-Sign-In 或 signIn 标记",
    });
  }

  // ── R6：SSE 错误帧必须带 status ────────────────────────────────────
  for (const m of src.matchAll(/type\s*:\s*["'`]upstream_error["'`]/g)) {
    const window = src.slice(m.index, m.index + 260);
    if (!/\bstatus\b/.test(window)) {
      results.push({
        rule: "R6", ok: false, file: rel, line: lineOf(src, m.index),
        message: "流式错误帧缺 status 字段（宿主拿不到判据）",
      });
    }
  }

  // ── R7：空泛 message ────────────────────────────────────────────────
  for (const m of src.matchAll(new RegExp(VAGUE_MESSAGE.source, "g"))) {
    if (isCommentLine(src, m.index)) continue;
    results.push({
      rule: "R7", ok: false, file: rel, line: lineOf(src, m.index),
      message: "message 是空泛措辞（必须保留上游原文 + 中文说明）",
    });
  }

  // ── R8：超时类不许落 502 ───────────────────────────────────────────
  for (const m of src.matchAll(/\b(?:timeout|idle|deadline|wallclock)\b/gi)) {
    const ln = lineOf(src, m.index);
    const ctx = src.split("\n").slice(ln - 1, ln + 2).join(" ");
    if (/\b502\b/.test(ctx)) {
      results.push({
        rule: "R8", ok: false, file: rel, line: ln,
        message: "超时类错误落到 502 —— 应落 503/504（可重试）",
      });
    }
  }

  return results;
}

// 供 scripts/check.mjs 集成调用（同一个扫描，不重复实现）
export function scanErrorCodes(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = targets(dir);
  if (!files.length) return [];
  const all = [];
  let totalCalls = 0;
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/\berrorResponse\s*\(/g)) {
      if (isCommentLine(src, m.index) || isDefinition(src, m.index)) continue;
      totalCalls += 1;
    }
    all.push(...checkFile(file, src));
  }
  if (totalCalls === 0) {
    all.push({
      rule: "R1", ok: false, file: "(all)", line: 0,
      message: "扫描不到任何 errorResponse 调用 —— R1 不能恒过（错误出口必须统一走 errorResponse）",
    });
  }
  // ── R9：词表里每个 code 至少有一条测试提到 ──────────────────────────
  const testsDir = path.join(dir, "tests");
  if (fs.existsSync(testsDir)) {
    let testText = "";
    const walkTests = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, entry.name);
        if (entry.isDirectory()) walkTests(p);
        else if (/\.(mjs|js)$/.test(entry.name)) testText += `\n${fs.readFileSync(p, "utf8")}`;
      }
    };
    walkTests(testsDir);
    const missing = [...CODES].filter((code) => !testText.includes(code));
    if (missing.length > 0) {
      all.push({
        rule: "R9", ok: false, file: "tests", line: 0,
        message: `词表里这些 code 没有任何测试提到：${missing.join(", ")}`,
      });
    } else {
      all.push({ rule: "R9", ok: true, file: "tests", line: 0, message: `词表 ${CODES.size} 个 code 都有测试提到` });
    }
  } else {
    all.push({ rule: "R9", ok: false, file: "tests", line: 0, message: "没有 tests 目录，无法确认每个 code 有测试" });
  }
  return all;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const dir = args.find((a) => !a.startsWith("--")) || ".";
  if (!fs.existsSync(dir)) fail(`目录不存在：${dir}`);

  const files = targets(dir);
  if (!files.length) fail(`在 ${dir} 里没找到 index.mjs 或 src/**/*.mjs`);

  const all = scanErrorCodes(dir);

  if (asJson) {
    console.log(JSON.stringify(all, null, 2));
  } else {
    const bad = all.filter((r) => !r.ok);
    for (const r of all.filter((x) => x.ok)) console.log(`  ✓ ${r.rule} ${r.message}`);
    for (const r of bad) console.log(`  ✗ ${r.rule} ${r.file}:${r.line} ${r.message}`);
    const rules = new Set(all.map((r) => r.rule));
    console.log(`\n  扫描 ${files.length} 个文件 · 规则 ${[...rules].sort().join("/")} · 失败 ${bad.length}`);
    if (!bad.length) console.log("  通过：错误出口都带 status + code，且 code 在词表内。");
  }

  process.exit(all.some((r) => !r.ok) ? 1 : 0);
}
