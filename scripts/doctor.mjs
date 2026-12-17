#!/usr/bin/env node
// doctor.mjs —— 只读自检：入口能否加载、目录缓存是否新鲜/唯一、凭据形状（不打印值）、3426 可达。
//
//   node scripts/doctor.mjs [插件目录]
//
// 退出码 0 = 硬检查全过（网关不可达只是警告）；1 = 有硬失败。
// 不发任何写请求、不打印 token/cookie 值、不改配置。

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const ROOT = resolve(process.argv[2] ?? ".")
const GATEWAY = (process.env.MAGPIE_GATEWAY ?? "http://127.0.0.1:3426").replace(/\/+$/, "")
const rows = []
const ok = (name, detail = "") => rows.push({ level: "ok", name, detail })
const warn = (name, detail = "") => rows.push({ level: "warn", name, detail })
const bad = (name, detail = "") => rows.push({ level: "fail", name, detail })

function safeReadJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return undefined
  }
}

// ── ① 入口加载 ────────────────────────────────────────────────────────
let entry
try {
  entry = await import(pathToFileURL(join(ROOT, "index.mjs")).href)
  const fns = Object.entries(entry).filter(([, value]) => typeof value === "function").map(([key]) => key).sort()
  if (fns.length === 3) ok("入口导出三个插件函数", fns.join(", "))
  else bad("入口导出函数数量异常", `期望 3 个，实际 ${fns.length} 个：${fns.join(", ")}`)
} catch (error) {
  bad("入口无法 import", String(error?.message ?? error).slice(0, 200))
}

// ── ② 目录缓存 ────────────────────────────────────────────────────────
try {
  const catalog = await import(pathToFileURL(join(ROOT, "src/monkeycode/catalog.mjs")).href)
  for (const provider of ["monkeycode", "monkeycodeintl"]) {
    const cached = catalog.readCatalog(provider)
    if (cached === undefined) {
      warn(`${provider} 无目录缓存`, "config.models 会退回内置快照（2 条）")
      continue
    }
    const ids = cached.models.map((model) => model?.id).filter((id) => typeof id === "string")
    const unique = new Set(ids)
    const ageHours = Math.max(0, (Date.now() - Number(cached.fetchedAt || 0)) / 3_600_000)
    const fresh = !catalog.isStale(cached)
    const detail = `${cached.models.length} 条 · ${ageHours.toFixed(1)} 小时前 · ${fresh ? "新鲜" : "过期"} · tier=${cached.tier ?? "未知"}`
    if (ids.length !== unique.size) bad(`${provider} 目录存在重复模型 id`, detail)
    else if (!fresh) warn(`${provider} 目录已过期`, detail)
    else ok(`${provider} 目录缓存`, detail)
    if (cached.models.some((model) => typeof model?.apiId !== "string" || model.apiId.length === 0)) {
      warn(`${provider} 目录有条目缺 apiId`, "老缓存可能没写 apiId，刷新一次即可")
    }
  }
} catch (error) {
  bad("目录缓存检查失败", String(error?.message ?? error).slice(0, 200))
}

// ── ③ 凭据形状（只看字段在不在，不打印值）────────────────────────────
try {
  const auth = safeReadJson(join(homedir(), ".config", "magpie", "plugin-auth.json"))
  if (auth === undefined || auth === null) {
    warn("账号库不可读", "还没有登录过，或 plugin-auth.json 不存在")
  } else {
    for (const provider of ["monkeycode", "monkeycodeintl", "baizhi"]) {
      const keys = Object.keys(auth).filter((key) => key === provider || key.startsWith(`${provider}#`))
      if (keys.length === 0) {
        warn(`${provider} 无账号`, "尚未登录")
        continue
      }
      for (const [index, key] of keys.entries()) {
        const record = auth[key] ?? {}
        const raw = record.type === "api" ? record.key : record.access
        let parsed = {}
        try {
          parsed = typeof raw === "string" && raw.trim().startsWith("{") ? JSON.parse(raw) : {}
        } catch {}
        const shape = [
          typeof parsed.access_token === "string" && parsed.access_token.length > 0 ? "access_token" : null,
          typeof parsed.signing_secret === "string" && parsed.signing_secret.length > 0 ? "signing_secret" : null,
          typeof parsed.session_cookie === "string" && parsed.session_cookie.length > 0 ? "session_cookie" : null,
        ].filter(Boolean)
        const uid = typeof record.uid === "string" && record.uid.length > 0 ? "有 uid" : "无 uid"
        const detail = `type=${record.type ?? "?"} · ${uid} · 字段：${shape.join(", ") || "(空)"}`
        if (provider === "baizhi" && !shape.includes("access_token")) bad(`${provider} 账号 #${index + 1} 缺 access_token`, detail)
        else if (provider !== "baizhi" && (!shape.includes("access_token") || !shape.includes("signing_secret"))) {
          bad(`${provider} 账号 #${index + 1} 凭据不完整`, detail)
        } else ok(`${provider} 账号 #${index + 1} 凭据形状`, detail)
      }
    }
  }
} catch (error) {
  warn("凭据形状检查失败", String(error?.message ?? error).slice(0, 200))
}

// ── ④ 错误码门禁 ──────────────────────────────────────────────────────
try {
  const { scanErrorCodes } = await import(pathToFileURL(join(ROOT, "scripts", "check-error-codes.mjs")).href)
  const scan = scanErrorCodes(ROOT)
  const failures = scan.filter((row) => !row.ok)
  if (failures.length === 0) ok("错误码门禁", `扫描 ${scan.length} 条规则记录，0 失败`)
  else bad("错误码门禁有失败", failures.slice(0, 5).map((row) => `${row.rule}:${row.file}:${row.line} ${row.message}`).join("；"))
} catch (error) {
  warn("错误码门禁未跑", String(error?.message ?? error).slice(0, 200))
}

// ── ⑤ 本机 3426 shim 可达（只读 /v1/models）──────────────────────────
try {
  const response = await fetch(`${GATEWAY}/v1/models`, { signal: AbortSignal.timeout(2_000) })
  if (response.ok) ok("网关可达", `${GATEWAY}/v1/models HTTP ${response.status}`)
  else warn("网关返回非 200", `${GATEWAY}/v1/models HTTP ${response.status}`)
} catch (error) {
  warn("网关不可达（只读提示）", `${GATEWAY}：${String(error?.message ?? error).slice(0, 120)}`)
}

// ── 输出 ──────────────────────────────────────────────────────────────
const mark = { ok: "OK  ", warn: "WARN", fail: "FAIL" }
console.log(`\nmagpie-monkeycode doctor · ${ROOT}\n`)
for (const row of rows) {
  console.log(`  [${mark[row.level]}] ${row.name}${row.detail ? ` — ${row.detail}` : ""}`)
}
const failed = rows.filter((row) => row.level === "fail").length
const warned = rows.filter((row) => row.level === "warn").length
console.log(`\n  ok ${rows.length - failed - warned} · warn ${warned} · fail ${failed}\n`)
process.exit(failed > 0 ? 1 : 0)
