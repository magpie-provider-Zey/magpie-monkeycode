// tests/catalog-cache.test.mjs —— 能力字段（thinking_enabled）、原子写/last-good、账号隔离、single-flight。
process.env.MAGPIE_MONKEYCODE_CACHE_DIR = "C:\\__magpie_test_cache__"
process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = "1"
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  entryOf,
  readCatalog,
  refreshCatalog,
  writeCatalog,
} from "../src/monkeycode/catalog.mjs"

async function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "magpie-catalog-cache-"))
  const prev = process.env.MAGPIE_MONKEYCODE_CACHE_DIR
  process.env.MAGPIE_MONKEYCODE_CACHE_DIR = dir
  try {
    await fn(dir)
  } finally {
    if (prev === undefined) delete process.env.MAGPIE_MONKEYCODE_CACHE_DIR
    else process.env.MAGPIE_MONKEYCODE_CACHE_DIR = prev
    rmSync(dir, { recursive: true, force: true })
  }
}

test("sites 兜底快照：只留实测可用条目、带 apiId、上下文统一 1M、无旧计费后缀", async () => {
  const { SITES } = await import("../src/sites.mjs")
  const models = SITES.monkeycode.models
  assert.deepEqual(models.map(([id]) => id), ["deepseek-v4.1-flash-1214", "deepseek-v4-flash"], "只列新公开 id；absent 的 glm-5 / deepseek-v4-pro 已移出")
  assert.equal(models[0][1], "DeepSeek V4.1 Flash 1214")
  assert.equal(models[0][3], "monkeycode-basic/deepseek-flash", "旧 id 对应的上游 apiId 保持平台原值")
  for (const [id, name, context, apiId] of models) {
    assert.ok(typeof apiId === "string" && apiId.startsWith("monkeycode-basic/"), `${id} 必须带平台原值 apiId`)
    assert.equal(context, 1_000_000)
    assert.equal(/每日额度|积分/.test(name), false)
    const alnum = (text) => text.replace(/[^A-Za-z0-9]/g, "").toLowerCase()
    assert.ok(alnum(name).includes(alnum(id)), `${id} 的显示名 ${name} 必须包含 id 字母数字串`)
  }
  assert.equal(SITES.monkeycode.models.some(([id]) => id === "deepseek-flash"), false, "旧公开 id 不再列进兜底快照")
  assert.equal(SITES.monkeycodeintl.models[0][0], "deepseek-v4.1-flash-1214", "国际站同样用新公开 id")
})

test("entryOf 读平台 thinking_enabled / toolcall，未知能力不编", () => {
  const thinking = entryOf({
    id: "u1",
    model: "monkeycode-basic/deepseek-flash",
    interface_type: "anthropic",
    thinking_enabled: true,
    reasoning_efforts: ["low", "high"],
  })
  assert.equal(thinking.thinking, true)
  assert.equal(thinking.toolcall, true)
  assert.deepEqual(thinking.thinkingLevels, ["low", "high"])

  const plain = entryOf({ id: "u2", model: "monkeycode-basic/glm-5.3-flash", interface_type: "anthropic", thinking_enabled: false })
  assert.equal(plain.thinking, false)
  assert.equal(plain.toolcall, true, "2026-12-09 实测全部可调模型支持 tools")
  assert.equal(plain.thinkingLevels, undefined)
})

test("configModels：capabilities.reasoning 跟 thinking_enabled；thinkingLevels → variants", async () => {
  await withDir(async () => {
    writeCatalog("monkeycodeintl", [
      {
        id: "deepseek-flash",
        apiId: "monkeycode-basic/deepseek-flash",
        name: "monkeycode-basic/deepseek-flash",
        protocol: "anthropic",
        context: 1048576,
        output: 32000,
        image: false,
        free: false,
        hidden: false,
        thinking: true,
        toolcall: true,
        thinkingLevels: ["low", "high"],
      },
      {
        id: "glm-5-3-flash",
        apiId: "monkeycode-basic/glm-5.3-flash",
        name: "monkeycode-basic/glm-5.3-flash",
        protocol: "anthropic",
        context: 200000,
        output: 32000,
        image: false,
        free: false,
        hidden: false,
        thinking: false,
        toolcall: true,
      },
    ], { tier: "basic" })
    const { MonkeyCodeIntlAuthPlugin } = await import("../index.mjs")
    const plugin = await MonkeyCodeIntlAuthPlugin({ client: {} })
    const cfg = { provider: {} }
    await plugin.config(cfg)
    const models = cfg.provider.monkeycodeintl.models
    assert.equal(models["deepseek-flash"], undefined, "旧公开 id 不再出现在模型表里")
    assert.equal(models["deepseek-v4.1-flash-1214"].capabilities.reasoning, true)
    assert.equal(models["deepseek-v4.1-flash-1214"].capabilities.toolcall, true)
    assert.deepEqual(Object.keys(models["deepseek-v4.1-flash-1214"].variants), ["low", "high"])
    assert.equal(models["deepseek-v4.1-flash-1214"].apiId, "monkeycode-basic/deepseek-flash", "apiId 保持平台原值")
    assert.equal(models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
    assert.equal(models["glm-5-3-flash"].capabilities.reasoning, false)
    assert.deepEqual(models["glm-5-3-flash"].variants, {})
  })
})

test("writeCatalog 原子写 + last-good：主文件损坏仍能读出上一份好目录，不留 .tmp", async () => {
  await withDir(async (dir) => {
    const models = [{ id: "deepseek-flash", apiId: "monkeycode-basic/deepseek-flash", name: "monkeycode-basic/deepseek-flash", protocol: "anthropic", context: 1048576, output: 32000, image: false, free: false, hidden: false }]
    assert.equal(writeCatalog("monkeycode", models, { tier: "basic" }), true)
    assert.equal(readCatalog("monkeycode").models.length, 1)
    const file = join(dir, "monkeycode-models-monkeycode.json")
    assert.equal(readFileSync(file, "utf8").includes("deepseek-flash"), true)
    // 模拟半截 JSON（掉电 / 旧版非原子写）
    writeFileSync(file, '{"fetchedAt":1,"models":[{"id":"deep', "utf8")
    const recovered = readCatalog("monkeycode")
    assert.ok(recovered, "主文件坏了要退回 last-good")
    assert.equal(recovered.models[0].id, "deepseek-v4.1-flash-1214", "读出的公开 id 已迁成新 slug")
    assert.equal(recovered.models[0].apiId, "monkeycode-basic/deepseek-flash", "apiId 原样保留")
    const leftovers = readFileSync(file, "utf8")
    assert.equal(leftovers.includes('"id":"deep'), true, "读不写回、不修主文件")
  })
})

test("按账号隔离：同 provider 两账号的 tier / verdict 不互相覆盖，第三账号不串读", async () => {
  await withDir(async () => {
    const base = { name: "monkeycode-basic/deepseek-flash", protocol: "anthropic", context: 1048576, output: 32000, image: false, free: false, hidden: false }
    writeCatalog("monkeycode", [{ ...base, id: "deepseek-flash", apiId: "monkeycode-basic/deepseek-flash", verdict: "ok" }], { tier: "basic", account: "uid:A" })
    writeCatalog("monkeycode", [{ ...base, id: "deepseek-flash", apiId: "monkeycode-basic/deepseek-flash", verdict: "absent" }], { tier: "pro", account: "uid:B" })
    assert.equal(readCatalog("monkeycode", { account: "uid:A" }).tier, "basic")
    assert.equal(readCatalog("monkeycode", { account: "uid:A" }).models[0].verdict, "ok")
    assert.equal(readCatalog("monkeycode", { account: "uid:B" }).tier, "pro")
    assert.equal(readCatalog("monkeycode", { account: "uid:B" }).models[0].verdict, "absent")
    assert.equal(readCatalog("monkeycode", { account: "uid:C" }), undefined, "共享文件标的是 B，不能串给 C")
  })
})

test("refreshCatalog single-flight：同账号并发只发一轮目录请求；不同账号各自一轮", async () => {
  await withDir(async () => {
    const prevProbe = process.env.MAGPIE_MONKEYCODE_PROBE
    process.env.MAGPIE_MONKEYCODE_PROBE = "0"
    try {
      const site = { id: "monkeycodeintl", platformBaseUrl: "https://platform.example", gatewayBaseUrl: "https://gw.example/v1" }
      const makeFetch = (counter) => async (url) => {
        const href = String(url)
        if (href.endsWith("/api/v1/users/models")) {
          counter.models += 1
          await new Promise((resolve) => setTimeout(resolve, 25))
          return Response.json({ data: [{ id: "u1", model: "monkeycode-basic/deepseek-flash", interface_type: "anthropic", context_limit: 200000 }] })
        }
        if (href.endsWith("/api/v1/users/models/available")) return Response.json({ data: [] })
        return new Response("{}", { status: 200 })
      }

      const counter = { models: 0 }
      const [a, b] = await Promise.all([
        refreshCatalog("cookie-same", site, { fetchImpl: makeFetch(counter) }),
        refreshCatalog("cookie-same", site, { fetchImpl: makeFetch(counter) }),
      ])
      assert.equal(a, true)
      assert.equal(b, true)
      assert.equal(counter.models, 1, "同账号同 cookie 并发只跑一轮")

      const counter2 = { models: 0 }
      const [c, d] = await Promise.all([
        refreshCatalog("cookie-A", site, { fetchImpl: makeFetch(counter2) }),
        refreshCatalog("cookie-B", site, { fetchImpl: makeFetch(counter2) }),
      ])
      assert.equal(c, true)
      assert.equal(d, true)
      assert.equal(counter2.models, 2, "不同账号不共享同一轮刷新")
    } finally {
      if (prevProbe === undefined) delete process.env.MAGPIE_MONKEYCODE_PROBE
      else process.env.MAGPIE_MONKEYCODE_PROBE = prevProbe
    }
  })
})

test("live 目录输出：两站旧缓存也只在 config / provider.models 里列出新公开 id", async () => {
  const entry = await import("../index.mjs")
  for (const [provider, factory] of [
    ["monkeycode", entry.MonkeyCodeAuthPlugin],
    ["monkeycodeintl", entry.MonkeyCodeIntlAuthPlugin],
  ]) {
    await withDir(async () => {
      writeCatalog(provider, [
        {
          id: "deepseek-flash",
          apiId: "monkeycode-basic/deepseek-flash",
          name: "monkeycode-basic/deepseek-flash",
          protocol: "anthropic",
          context: 1048576,
          output: 32000,
          image: false,
          free: false,
          hidden: false,
          verdict: "ok",
        },
      ], { tier: "basic" })
      const plugin = await factory({ client: {} })
      const config = { provider: {} }
      await plugin.config(config)
      for (const table of [
        config.provider[provider].models,
        await plugin.provider.models({ models: {} }),
      ]) {
        assert.deepEqual(Object.keys(table), ["deepseek-v4.1-flash-1214"])
        assert.equal(table["deepseek-v4.1-flash-1214"].apiId, "monkeycode-basic/deepseek-flash")
        assert.equal(table["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
        assert.equal(table["deepseek-flash"], undefined, "旧公开 id 不得出现在模型表里")
      }
    })
  }
})
