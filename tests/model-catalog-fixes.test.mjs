// tests/model-catalog-fixes.test.mjs —— 2026-12-18 修复的语义锁：
//   · 满 1M 统一 1,000,000 / <1M 写 K tag / 旧缓存输出层归一 / 未知不写 limit
//   · 档位未知保守过滤 + 非空回退 + accessLevel 参与判断
//   · 登录写目录的账号键与 provider.models 读取一致
//   · 刷新保留上一轮探测 verdict
//   · 百智云远端目录缓存过滤 + 不合并宿主旧表 + 出站/回显映射
process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = "1"
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

async function withCacheDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "magpie-fixes-"))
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

const site = {
  id: "monkeycodeintl",
  platformBaseUrl: "https://platform.example",
  gatewayBaseUrl: "https://gw.example/v1",
}

test("MonkeyCode configModels：<1M 写 K tag、已有 tag 合并、旧缓存 1048576 归一到 1,000,000、未知不写 limit.output", async () => {
  const entry = await import("../index.mjs")
  await withCacheDir(async (dir) => {
    writeFileSync(join(dir, "monkeycode-models-monkeycodeintl.json"), JSON.stringify({
      fetchedAt: Date.now(),
      tier: "basic",
      models: [
        { id: "glm-5-3-flash", apiId: "monkeycode-basic/glm-5.3-flash", name: "monkeycode-basic/glm-5.3-flash", protocol: "anthropic", context: 259000, output: 0, image: false, free: false, hidden: false },
        { id: "tagged", apiId: "monkeycode-basic/tagged", name: "monkeycode-basic/tagged", protocol: "anthropic", context: 200000, output: 32000, image: false, free: false, hidden: false, tag: "原tag" },
        { id: "deepseek-v4.1-flash-1214", apiId: "monkeycode-basic/deepseek-flash", name: "monkeycode-basic/deepseek-flash", protocol: "anthropic", context: 1048576, output: 32000, image: false, free: false, hidden: false },
        { id: "huge", apiId: "monkeycode-basic/huge", name: "monkeycode-basic/huge", protocol: "anthropic", context: 2000000, output: 32000, image: false, free: false, hidden: false },
        { id: "unknown-ctx", apiId: "monkeycode-basic/unknown-ctx", name: "monkeycode-basic/unknown-ctx", protocol: "anthropic", context: 0, output: 0, image: false, free: false, hidden: false },
      ],
    }))
    const plugin = await entry.MonkeyCodeIntlAuthPlugin({ client: {} })
    const config = { provider: {} }
    await plugin.config(config)
    const models = config.provider.monkeycodeintl.models

    assert.equal(models["glm-5-3-flash"].limit.context, 259000, "<1M 保留真实值")
    assert.equal(models["glm-5-3-flash"].tag, "259K", "<1M 写 K tag")
    assert.equal(models["glm-5-3-flash"].limit.output, undefined, "output 未知不写默认 64,000")

    assert.equal(models["tagged"].tag, "200K · 原tag", "已有 tag 合并保留")
    assert.ok([...models["tagged"].tag].length <= 16)

    assert.equal(models["deepseek-v4.1-flash-1214"].limit.context, 1_000_000, "旧缓存 1048576 在输出层归一")
    assert.equal(models["deepseek-v4.1-flash-1214"].tag, undefined, ">=1M 不写上下文 tag")
    assert.equal(models["huge"].limit.context, 1_000_000, ">=1M 统一钳到 1,000,000")

    assert.equal(models["unknown-ctx"].limit, undefined, "未知窗口不写 limit")
    assert.equal(models["unknown-ctx"].tag, undefined)
  })
})

test("MonkeyCode 档位未知时保守过滤（config 钩子不拿共享 tier）；只留 basic/无前缀，过滤空才回退", async () => {
  const entry = await import("../index.mjs")
  await withCacheDir(async (dir) => {
    const base = { protocol: "anthropic", context: 200000, output: 32000, image: false, free: false, hidden: false }
    writeFileSync(join(dir, "monkeycode-models-monkeycodeintl.json"), JSON.stringify({
      fetchedAt: Date.now(),
      tier: "ultra", // 共享文件写着别的账号的 ultra 档，config 钩子不能拿它当自己的
      models: [
        { ...base, id: "b", apiId: "monkeycode-basic/glm-5.3-flash", name: "monkeycode-basic/glm-5.3-flash" },
        { ...base, id: "p", apiId: "monkeycode-pro/hy3", name: "monkeycode-pro/hy3" },
        { ...base, id: "u", apiId: "monkeycode-ultra/qwen3.7-max", name: "monkeycode-ultra/qwen3.7-max" },
        { ...base, id: "c", apiId: "kimi-k2.6", name: "kimi-k2.6" },
        { ...base, id: "al-pro", apiId: "glm-5.2", name: "glm-5.2", accessLevel: "pro" },
      ],
    }))
    const plugin = await entry.MonkeyCodeIntlAuthPlugin({ client: {} })
    const config = { provider: {} }
    await plugin.config(config)
    const keys = Object.keys(config.provider.monkeycodeintl.models)
    assert.deepEqual(keys, ["b", "c"], "档位未知只留 basic/无前缀；pro/ultra 与 accessLevel=pro 都拦掉")

    // 过滤结果为空时必须回退原目录（不能交空列表）。
    writeFileSync(join(dir, "monkeycode-models-monkeycodeintl.json"), JSON.stringify({
      fetchedAt: Date.now(),
      tier: "basic",
      models: [{ ...base, id: "only-pro", apiId: "monkeycode-pro/x", name: "monkeycode-pro/x" }],
    }))
    const config2 = { provider: {} }
    await plugin.config(config2)
    assert.deepEqual(Object.keys(config2.provider.monkeycodeintl.models), ["only-pro"], "过滤为空回退原目录")
  })
})

test("MonkeyCode 账号键一致：带 user_id 的凭据 warmCatalog 后 provider.models / loader 能读到同一份目录", async () => {
  const { warmCatalog, readCatalog } = await import("../src/monkeycode/catalog.mjs")
  const entry = await import("../index.mjs")
  await withCacheDir(async () => {
    const credential = { access_token: "oma_test", signing_secret: "s".repeat(48), user_id: "42" }
    const fetchImpl = async (url) => {
      const href = String(url)
      if (href.endsWith("/api/v1/users/models")) {
        return Response.json({ data: [{ id: "u1", model: "monkeycode-basic/glm-5.3-flash", interface_type: "anthropic", context_limit: 200000, output_limit: 32000 }] })
      }
      if (href.endsWith("/api/v1/users/models/available")) return Response.json({ data: [{ name: "monkeycode-basic/glm-5.3-flash", input_price: 200 }] })
      return new Response("{}", { status: 200 })
    }
    const result = await warmCatalog("cookie-1", site, { fetchImpl, tier: "basic", credential, probe: false })
    assert.equal(result.ok, true)
    assert.ok(readCatalog(site.id, { account: "uid:42" }), "目录落到 uid:42 隔离文件")
    assert.equal(readCatalog(site.id, { account: "key:" + "x" }), undefined)

    const plugin = await entry.MonkeyCodeIntlAuthPlugin({ client: {} })
    const auth = { type: "api", key: JSON.stringify(credential) }
    const models = await plugin.provider.models({ models: {} }, { auth })
    assert.equal(models["glm-5-3-flash"]?.apiId, "monkeycode-basic/glm-5.3-flash", "provider.models 用带 user_id 凭据读到同一份目录")
    assert.equal(models["glm-5-3-flash"].rate, 1, "倍率 200/200 = 1.0×")
    assert.equal(models["glm-5-3-flash"].tag, "200K")
  })
})

test("MonkeyCode refreshCatalog 保留上一轮 verdict（探测关闭 / 探测完成前 absent 不复活）", async () => {
  const { readCatalog, refreshCatalog, writeCatalog } = await import("../src/monkeycode/catalog.mjs")
  await withCacheDir(async () => {
    const base = { name: "monkeycode-basic/glm-5.3-flash", protocol: "anthropic", context: 200000, output: 32000, image: false, free: false, hidden: false }
    writeCatalog(site.id, [{ ...base, id: "glm-5-3-flash", apiId: "monkeycode-basic/glm-5.3-flash", verdict: "absent" }], { tier: "basic" })
    const prevProbe = process.env.MAGPIE_MONKEYCODE_PROBE
    process.env.MAGPIE_MONKEYCODE_PROBE = "0"
    try {
      const fetchImpl = async (url) => {
        const href = String(url)
        if (href.endsWith("/api/v1/users/models")) {
          return Response.json({ data: [{ id: "u1", model: "monkeycode-basic/glm-5.3-flash", interface_type: "anthropic", context_limit: 200000, output_limit: 32000 }] })
        }
        if (href.endsWith("/api/v1/users/models/available")) return Response.json({ data: [] })
        return new Response("{}", { status: 200 })
      }
      const ok = await refreshCatalog("cookie-1", site, { fetchImpl, tier: "basic" })
      assert.equal(ok, true)
      const after = readCatalog(site.id, { account: undefined })
      assert.equal(after.models[0].verdict, "absent", "刷新后旧 absent 结论必须保留")
    } finally {
      if (prevProbe === undefined) delete process.env.MAGPIE_MONKEYCODE_PROBE
      else process.env.MAGPIE_MONKEYCODE_PROBE = prevProbe
    }
  })
})

const BZ_KEY = "sk-" + "d".repeat(64)
const bzAuth = { type: "api", key: BZ_KEY }

test("百智云远端目录缓存：provider.models 按 Key 过滤、config 不合并宿主旧表、无缓存回退静态表", async () => {
  const { makeBaizhiPlugin } = await import("../src/baizhi/runtime.mjs")
  const { writeRemoteCatalog } = await import("../src/baizhi/catalog.mjs")
  const { BAIZHI, BAIZHI_KNOWN_MODELS } = await import("../src/baizhi/site.mjs")
  await withCacheDir(async () => {
    writeRemoteCatalog(BZ_KEY, [
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
      { id: "glm-5", name: "GLM-5" },
      { id: "doubao-seed-2.0-pro", name: "Doubao Seed 2.0 Pro" },
    ])
    const plugin = await makeBaizhiPlugin(BAIZHI)({ client: {} })
    const models = await plugin.provider.models({ models: { stale: { id: "stale" } } }, { auth: bzAuth })
    assert.deepEqual(
      Object.keys(models).sort(),
      ["deepseek-v4-pro", "doubao-seed-2.0-pro"],
      "按远端缓存过滤精选表；legacy（glm-5）与静态表里其它条目不列",
    )
    assert.equal(models["deepseek-v4-pro"].limit.context, 1_000_000, "满 1M 统一 1,000,000")
    assert.equal(models["deepseek-v4-pro"].tag, undefined)
    assert.equal(models["doubao-seed-2.0-pro"].limit.context, 229_376, "不满 1M 的窗口保留真实值")
    assert.equal(models["doubao-seed-2.0-pro"].tag, "229K", "不满 1M 写明确 K tag")
    assert.equal(models["glm-5"], undefined, "legacy 不进列表")
    assert.equal(models.stale, undefined, "宿主旧表不得复活")

    // config 钩子没有凭据 ⇒ 静态表，且不合并宿主旧 provider.models。
    const config = { provider: { baizhi: { models: { stale: { id: "stale", name: "Stale" } } } } }
    await plugin.config(config)
    assert.equal(Object.keys(config.provider.baizhi.models).length, BAIZHI_KNOWN_MODELS.length)
    assert.equal(config.provider.baizhi.models.stale, undefined)
  })
})

test("百智云远端目录：原始 DeepSeek id 映射为版本对齐后的公开 id / 显示名 / apiId（legacy 1017 不列）", async () => {
  const { makeBaizhiPlugin } = await import("../src/baizhi/runtime.mjs")
  const { writeRemoteCatalog } = await import("../src/baizhi/catalog.mjs")
  const { BAIZHI, knownBaizhiModel } = await import("../src/baizhi/site.mjs")
  await withCacheDir(async () => {
    writeRemoteCatalog(BZ_KEY, [
      { id: "deepseek-v4-pro", name: "deepseek-v4-pro" },
      { id: "deepseek-v4-flash", name: "deepseek-v4-flash" },
      { id: "deepseek-v4-flash-vision-exp", name: "deepseek-v4-flash-vision-exp" },
      { id: "deepseek-flash", name: "deepseek-flash" },
    ])
    const plugin = await makeBaizhiPlugin(BAIZHI)({ client: {} })
    const models = await plugin.provider.models({ models: {} }, { auth: bzAuth })
    assert.deepEqual(Object.keys(models).sort(), [
      "deepseek-v4-flash-vision-exp",
      "deepseek-v4-pro",
      "deepseek-v4.1-flash-1214",
    ])
    assert.equal(models["deepseek-v4-pro"].api.id, "deepseek-v4-pro")
    assert.equal(models["deepseek-v4-pro"].name, "DeepSeek V4 Pro")

    assert.equal(models["deepseek-v4.1-flash-1214"].apiId, "deepseek-v4-flash")
    assert.equal(models["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4-flash")
    assert.equal(models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
    assert.equal(models["deepseek-v4.1-flash-1214"].limit.context, 1_000_000)

    assert.equal(models["deepseek-v4.1-flash-1017"], undefined, "1017 被 1214 取代，降为 legacy 不列")
    assert.equal(knownBaizhiModel("deepseek-flash").id, "deepseek-v4.1-flash-1017", "旧 id 仍能查能力")
    assert.equal(knownBaizhiModel("deepseek-flash").image, true, "issue #20 实测能看图")

    assert.equal(models["deepseek-v4-flash-vision-exp"].api.id, "deepseek-v4-flash-vision-exp")
    assert.equal(models["deepseek-v4-flash-vision-exp"].name, "DeepSeek V4 Flash Vision (exp)")
    assert.equal(models["deepseek-v4-flash-vision-exp"].capabilities.input.image, true)
  })
})

test("百智云 loader：出站公开 id→apiId、JSON/SSE 回显归一（含后端 raw id），真实换模型透传", async () => {
  const { makeBaizhiPlugin } = await import("../src/baizhi/runtime.mjs")
  const { writeRemoteCatalog } = await import("../src/baizhi/catalog.mjs")
  const { BAIZHI } = await import("../src/baizhi/site.mjs")
  await withCacheDir(async () => {
    // 带斜杠的未知远端条目只在 show-all 逃生口下才列出；这里锁的是压平 + 出站映射 + 回显归一。
    const prevShowAll = process.env.MAGPIE_BAIZHI_SHOW_ALL
    process.env.MAGPIE_BAIZHI_SHOW_ALL = "1"
    writeRemoteCatalog(BZ_KEY, [
      { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro" },
      { id: "deepseek-flash", name: "DeepSeek Flash" },
    ])
    const plugin = await makeBaizhiPlugin(BAIZHI)({ client: {} })
    const loader = await plugin.auth.loader(async () => bzAuth)
    const original = globalThis.fetch
    try {
      for (const stream of [false, true]) {
        let sent
        globalThis.fetch = async (_url, init) => {
          sent = JSON.parse(String(init?.body ?? "{}"))
          if (stream) {
            const enc = new TextEncoder()
            return new Response(new ReadableStream({
              start(controller) {
                controller.enqueue(enc.encode(`event: message_start\ndata: {"type":"message_start","message":{"model":${JSON.stringify(sent.model)}}}\n\n`))
                controller.enqueue(enc.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
                controller.close()
              },
            }), { status: 200, headers: { "content-type": "text/event-stream" } })
          }
          return new Response(JSON.stringify({ model: sent.model, choices: [{ message: { content: "ok" } }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        const response = await loader.fetch(`${loader.baseURL}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "deepseek-deepseek-v4-pro", messages: [], max_tokens: 8, stream }),
        })
        const text = await response.text()
        assert.equal(sent.model, "deepseek/deepseek-v4-pro", `${stream ? "sse" : "json"}: 出站换成上游 apiId`)
        const echo = stream
          ? JSON.parse(text.split("\n").find((line) => line.startsWith("data:") && line.includes("message_start")).slice(5)).message.model
          : JSON.parse(text).model
        assert.equal(echo, "deepseek-deepseek-v4-pro", `${stream ? "sse" : "json"}: 回显归一为公开 id`)
        assert.equal(text.includes("deepseek/deepseek-v4-pro"), false, "上游 apiId 不得泄漏")
      }

      // 旧公开 id deepseek-flash：出站仍发上游原始 id，回显归一到版本对齐后的公开 id。
      for (const stream of [false, true]) {
        for (const backend of ["deepseek-flash", "deepseek-v4.1-flash-1017"]) {
          globalThis.fetch = async (_url, init) => {
            const sent = JSON.parse(String(init?.body ?? "{}"))
            assert.equal(sent.model, "deepseek-flash", "旧公开 id 出站仍映射到上游 apiId")
            if (stream) {
              const enc = new TextEncoder()
              return new Response(new ReadableStream({
                start(controller) {
                  controller.enqueue(enc.encode(`event: message_start\ndata: {"type":"message_start","message":{"model":${JSON.stringify(backend)}}}\n\n`))
                  controller.enqueue(enc.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
                  controller.close()
                },
              }), { status: 200, headers: { "content-type": "text/event-stream" } })
            }
            return new Response(JSON.stringify({ model: backend }), {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          }
          const response = await loader.fetch(`${loader.baseURL}/messages`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: "deepseek-flash", messages: [], max_tokens: 8, stream }),
          })
          const text = await response.text()
          const echo = stream
            ? JSON.parse(text.split("\n").find((line) => line.startsWith("data:") && line.includes("message_start")).slice(5)).message.model
            : JSON.parse(text).model
          assert.equal(echo, "deepseek-v4.1-flash-1017", `${stream ? "sse" : "json"}: 回显归一到公开 id`)
          if (backend === "deepseek-flash") {
            assert.equal(text.includes('"model":"deepseek-flash"'), false, "上游原始 id 不得作为回显泄漏")
          }
        }
      }

      // 新公开 id：请求体也要映射回上游原始 id。
      globalThis.fetch = async (_url, init) => {
        const sent = JSON.parse(String(init?.body ?? "{}"))
        assert.equal(sent.model, "deepseek-flash", "新公开 id 出站映射到上游 apiId")
        return new Response(JSON.stringify({ model: "deepseek-flash" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      const byPublic = await loader.fetch(`${loader.baseURL}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", messages: [], max_tokens: 8, stream: false }),
      })
      assert.equal((await byPublic.json()).model, "deepseek-v4.1-flash-1017")

      // 真正换模型：未知返回值原样透传。
      globalThis.fetch = async () => new Response(JSON.stringify({ model: "real-other-model" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
      const other = await loader.fetch(`${loader.baseURL}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek-flash", messages: [], max_tokens: 8, stream: false }),
      })
      assert.equal((await other.json()).model, "real-other-model")
    } finally {
      globalThis.fetch = original
      if (prevShowAll === undefined) delete process.env.MAGPIE_BAIZHI_SHOW_ALL
      else process.env.MAGPIE_BAIZHI_SHOW_ALL = prevShowAll
    }
  })
})

test("百智云 loader：DeepSeek 版本对齐（1214 / 1017 / vision-exp / pro 回显别名，不串味）", async () => {
  const { makeBaizhiPlugin } = await import("../src/baizhi/runtime.mjs")
  const { BAIZHI } = await import("../src/baizhi/site.mjs")
  // 不写远端缓存 ⇒ 走静态已知表，14 条里含 4 条 DeepSeek。
  await withCacheDir(async () => {
    const plugin = await makeBaizhiPlugin(BAIZHI)({ client: {} })
    const loader = await plugin.auth.loader(async () => bzAuth)
    const original = globalThis.fetch
    try {
      const call = async (model, backend, stream = false) => {
        globalThis.fetch = async (_url, init) => {
          const sent = JSON.parse(String(init?.body ?? "{}"))
          assert.equal(sent.model, model.expectedSent, `${model.label}: 出站映射`)
          if (stream) {
            const enc = new TextEncoder()
            return new Response(new ReadableStream({
              start(controller) {
                controller.enqueue(enc.encode(`event: message_start\ndata: {"type":"message_start","message":{"model":${JSON.stringify(backend)}}}\n\n`))
                controller.enqueue(enc.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
                controller.close()
              },
            }), { status: 200, headers: { "content-type": "text/event-stream" } })
          }
          return new Response(JSON.stringify({ model: backend }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        const response = await loader.fetch(`${loader.baseURL}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: model.request, messages: [], max_tokens: 8, stream }),
        })
        const text = await response.text()
        return {
          text,
          echo: stream
            ? JSON.parse(text.split("\n").find((line) => line.startsWith("data:") && line.includes("message_start")).slice(5)).message.model
            : JSON.parse(text).model,
        }
      }

      // 1214：新公开 id 与旧公开 id 都出站到 raw deepseek-v4-flash，已知回声归一到 1214；
      // 其它未登记标签（含通用 v4.1-flash）原样透传。
      for (const stream of [false, true]) {
        for (const request of ["deepseek-v4.1-flash-1214", "deepseek-v4-flash"]) {
          for (const backend of ["deepseek-v4-flash", "deepseek-v4.1-flash-1214"]) {
            const { text, echo } = await call(
              { label: `${request}→${backend}`, request, expectedSent: "deepseek-v4-flash" },
              backend,
              stream,
            )
            assert.equal(echo, "deepseek-v4.1-flash-1214")
            if (backend === "deepseek-v4-flash") {
              assert.equal(text.includes(`"model":${JSON.stringify(backend)}`), false, "后端 raw id 不得作为回显泄漏")
            }
          }
        }
      }
      {
        const { echo } = await call(
          { label: "1214→generic", request: "deepseek-v4.1-flash-1214", expectedSent: "deepseek-v4-flash" },
          "deepseek-v4.1-flash",
        )
        assert.equal(echo, "deepseek-v4.1-flash", "未登记的通用标签原样透传，不猜日期版本")
      }

      // 1017：新公开 id 与旧公开 id 都出站到 raw deepseek-flash；若后端回 1214 标签则原样透传
      // （是否已切 1214 未验证，不能把真实换模型伪装成 1017）。
      for (const request of ["deepseek-v4.1-flash-1017", "deepseek-flash"]) {
        for (const backend of ["deepseek-flash", "deepseek-v4.1-flash-1017"]) {
          const { text, echo } = await call(
            { label: `${request}→${backend}`, request, expectedSent: "deepseek-flash" },
            backend,
          )
          assert.equal(echo, "deepseek-v4.1-flash-1017")
          if (backend === "deepseek-flash") {
            assert.equal(text.includes('"model":"deepseek-flash"'), false, "后端 raw id 不得作为回显泄漏")
          }
        }
      }
      for (const backend of ["deepseek-v4.1-flash-1214", "deepseek-v4.1-flash"]) {
        const { echo } = await call(
          { label: `1017→${backend}`, request: "deepseek-v4.1-flash-1017", expectedSent: "deepseek-flash" },
          backend,
        )
        assert.equal(echo, backend, "其它日期版本 / 未登记标签原样透传")
      }

      // vision-exp：不能被旧别名解析成 deepseek-v4-flash（1214），回显保持自己。
      {
        const { text, echo } = await call(
          { label: "vision-exp", request: "deepseek-v4-flash-vision-exp", expectedSent: "deepseek-v4-flash-vision-exp" },
          "deepseek-v4-flash-vision-exp",
        )
        assert.equal(echo, "deepseek-v4-flash-vision-exp")
        assert.equal(text.includes('"model":"deepseek-v4-flash"'), false)
      }

      // v4-pro：只有月粒度回声标签 deepseek-v4-pro-202606，归一后仍是公开 id。
      {
        const { text, echo } = await call(
          { label: "pro", request: "deepseek-v4-pro", expectedSent: "deepseek-v4-pro" },
          "deepseek-v4-pro-202606",
        )
        assert.equal(echo, "deepseek-v4-pro")
        assert.equal(text.includes("deepseek-v4-pro-202606"), false, "月粒度回声标签不得泄漏")
      }
    } finally {
      globalThis.fetch = original
    }
  })
})

// ── 第二轮复核修复的回归测试 ─────────────────────────────────────────

test("MonkeyCode accessLevel：档位标签用 requiredTierOf + TIER_LABELS（flagship→Ultra），tierCoverageText 与 configModels 过滤一致", async () => {
  const entry = await import("../index.mjs")
  const { writeCatalog } = await import("../src/monkeycode/catalog.mjs")
  const { _internal } = await import("../src/monkeycode/runtime.mjs")
  const { SITES } = await import("../src/sites.mjs")
  await withCacheDir(async () => {
    const site = SITES.monkeycodeintl
    const base = { protocol: "anthropic", context: 200000, output: 32000, image: false, free: false, hidden: false }
    const models = [
      { ...base, id: "b", apiId: "monkeycode-basic/glm-5.3-flash", name: "monkeycode-basic/glm-5.3-flash" },
      { ...base, id: "c", apiId: "kimi-k2.6", name: "kimi-k2.6" },
      { ...base, id: "al-basic", apiId: "glm-5.1", name: "glm-5.1", accessLevel: "BASIC" },
      { ...base, id: "p", apiId: "monkeycode-pro/hy3", name: "monkeycode-pro/hy3" },
      { ...base, id: "al-pro", apiId: "glm-5.2", name: "glm-5.2", accessLevel: "pro" },
      { ...base, id: "al-flagship", apiId: "qwen3.7-max", name: "qwen3.7-max", accessLevel: "flagship" },
    ]
    writeCatalog(site.id, models, { tier: "basic", account: "uid:42" })

    const post = { access_token: "oma_test", signing_secret: "s".repeat(48), user_id: "42" }
    const auth = { type: "api", key: JSON.stringify(post) }
    const plugin = await entry.MonkeyCodeIntlAuthPlugin({ client: {} })
    const shown = await plugin.provider.models({ models: {} }, { auth })
    assert.deepEqual(Object.keys(shown).sort(), ["al-basic", "b", "c"], "basic 账号只列 basic / 无前缀 / accessLevel=basic（大小写稳健）")
    assert.deepEqual(Object.keys(_internal.configModels(site, { account: "uid:42" })).sort(), ["al-basic", "b", "c"])

    const before = process.env.MAGPIE_MONKEYCODE_SHOW_ALL_TIERS
    process.env.MAGPIE_MONKEYCODE_SHOW_ALL_TIERS = "1"
    try {
      const all = await plugin.provider.models({ models: {} }, { auth })
      assert.equal(all.p.name, "HY3（需 Pro 档）")
      assert.equal(all["al-pro"].name, "GLM-5.2（需 Pro 档）")
      assert.equal(all["al-flagship"].name, "Qwen3.7-Max（需 Ultra 档）", "accessLevel=flagship 映射到 Ultra")
    } finally {
      if (before === undefined) delete process.env.MAGPIE_MONKEYCODE_SHOW_ALL_TIERS
      else process.env.MAGPIE_MONKEYCODE_SHOW_ALL_TIERS = before
    }

    // tierCoverageText 与 configModels 实际过滤一致：basic 档 3 条可用 · 另有 3 条需更高档位（已隐藏）。
    const credential = { ...post, session_cookie: "sess" }
    const fetchImpl = async (url) => {
      const href = String(url)
      if (href.endsWith("/api/v1/users/wallet")) {
        return Response.json({ code: 0, data: { balance: 100, daily_token_balance: 0, daily_token_limit: 10_000_000 } })
      }
      if (href.endsWith("/api/v1/users/subscription")) return Response.json({ code: 0, data: { plan: "basic" } })
      if (href.includes("/api/v1/users/wallet/transaction")) {
        return Response.json({ code: 0, data: { transactions: [], page: { has_next_page: false } } })
      }
      throw new Error(`unexpected ${href}`)
    }
    const usage = await _internal.readUsage(site, credential, fetchImpl, { account: "uid:42" })
    const tierWindow = usage.windows.find((w) => w.name === "当前档位")
    assert.equal(tierWindow.display, "MonkeyCode Basic · 3 条可用 · 另有 3 条需更高档位（已隐藏）")
  })
})

test("fetchPlan flagship→ultra；resolveTier daily_token_limit===0→basic", async () => {
  const { fetchPlan, resolveTier } = await import("../src/monkeycode/credits.mjs")
  const site = { id: "tier-test", platformBaseUrl: "https://platform.example", sessionCookie: "monkeycode_ai_session" }
  assert.equal(
    await fetchPlan("sess", site, {
      fetchImpl: async () => Response.json({ code: 0, data: { plan: "flagship" } }),
    }),
    "ultra",
    "flagship 是旗舰档别名，必须映射到 ultra",
  )
  const zeroLimitFetch = async (url) => {
    const href = String(url)
    if (href.endsWith("/api/v1/users/subscription")) return Response.json({ code: 0, data: {} })
    if (href.endsWith("/api/v1/users/wallet")) {
      return Response.json({ code: 0, data: { balance: 0, daily_token_balance: 0, daily_token_limit: 0 } })
    }
    throw new Error(`unexpected ${href}`)
  }
  assert.equal(await resolveTier("sess", site, { fetchImpl: zeroLimitFetch }), "basic", "日额度为 0 的账号保守按 basic")
})

test("百智云 loader 请求体 bytes/Blob/ReadableStream：bytes 出站映射+回显，Blob/ReadableStream 不抛 TypeError", async () => {
  const { makeBaizhiPlugin } = await import("../src/baizhi/runtime.mjs")
  const { writeRemoteCatalog } = await import("../src/baizhi/catalog.mjs")
  const { BAIZHI } = await import("../src/baizhi/site.mjs")
  await withCacheDir(async () => {
    const prevShowAll = process.env.MAGPIE_BAIZHI_SHOW_ALL
    process.env.MAGPIE_BAIZHI_SHOW_ALL = "1"
    writeRemoteCatalog(BZ_KEY, [{ id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro" }])
    const plugin = await makeBaizhiPlugin(BAIZHI)({ client: {} })
    const loader = await plugin.auth.loader(async () => bzAuth)
    const original = globalThis.fetch
    const enc = new TextEncoder()
    try {
      for (const stream of [false, true]) {
        let sent
        globalThis.fetch = async (_url, init) => {
          sent = JSON.parse(String(init?.body ?? "{}"))
          if (stream) {
            return new Response(new ReadableStream({
              start(controller) {
                controller.enqueue(enc.encode(`event: message_start\ndata: {"type":"message_start","message":{"model":${JSON.stringify(sent.model)}}}\n\n`))
                controller.enqueue(enc.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
                controller.close()
              },
            }), { status: 200, headers: { "content-type": "text/event-stream" } })
          }
          return new Response(JSON.stringify({ model: sent.model }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        const body = enc.encode(JSON.stringify({ model: "deepseek-deepseek-v4-pro", messages: [], max_tokens: 8, stream }))
        const response = await loader.fetch(`${loader.baseURL}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        })
        const out = await response.text()
        assert.equal(sent.model, "deepseek/deepseek-v4-pro", `${stream ? "sse" : "json"}: bytes 请求体也要把公开 id 换成 apiId`)
        assert.equal(out.includes("deepseek/deepseek-v4-pro"), false, "raw apiId 不得泄漏")
        if (stream) assert.match(out, /"model":"deepseek-deepseek-v4-pro"/)
        else assert.equal(JSON.parse(out).model, "deepseek-deepseek-v4-pro")
      }

      // Blob：text 为 undefined，sentModel 必须按空串处理，不许抛 TypeError；body 原样发送。
      let blobSent
      globalThis.fetch = async (_url, init) => {
        blobSent = init?.body
        return new Response(JSON.stringify({ model: "deepseek-v4.1-flash-1017" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      const blob = new Blob([JSON.stringify({ model: "deepseek-flash", messages: [], max_tokens: 8, stream: false })], { type: "application/json" })
      const blobResponse = await loader.fetch(`${loader.baseURL}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: blob,
      })
      assert.equal(blobResponse.status, 200)
      assert.equal(blobSent, blob, "Blob 原样发送")

      // ReadableStream：不能消费去读文本，同样不许抛 TypeError；流原样发送。
      let streamSent
      globalThis.fetch = async (_url, init) => {
        streamSent = init?.body
        return new Response(JSON.stringify({ model: "deepseek-v4.1-flash-1017" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      const requestStream = new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode(JSON.stringify({ model: "deepseek-flash", messages: [], max_tokens: 8, stream: false })))
          controller.close()
        },
      })
      const streamResponse = await loader.fetch(`${loader.baseURL}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: requestStream,
      })
      assert.equal(streamResponse.status, 200)
      assert.equal(streamSent, requestStream, "ReadableStream 原样发送")
    } finally {
      globalThis.fetch = original
      if (prevShowAll === undefined) delete process.env.MAGPIE_BAIZHI_SHOW_ALL
      else process.env.MAGPIE_BAIZHI_SHOW_ALL = prevShowAll
    }
  })
})

test("MonkeyCode loader：bytes 请求体的响应 model 回显也归一（JSON/SSE，不泄漏平台原值）", async () => {
  const entry = await import("../index.mjs")
  await withCacheDir(async (dir) => {
    writeFileSync(join(dir, "monkeycode-models-monkeycodeintl.json"), JSON.stringify({
      fetchedAt: Date.now(),
      tier: "basic",
      models: [{
        id: "deepseek-v4.1-flash-1214",
        apiId: "monkeycode-basic/deepseek-flash",
        name: "monkeycode-basic/deepseek-flash",
        protocol: "anthropic",
        context: 1_000_000,
        output: 32000,
        image: false,
        free: false,
        hidden: false,
      }],
    }))
    const plugin = await entry.MonkeyCodeIntlAuthPlugin({ client: {} })
    const loader = await plugin.auth.loader(async () => ({
      type: "api",
      key: JSON.stringify({ access_token: "oma_testbytes", signing_secret: "s".repeat(48) }),
    }))
    const original = globalThis.fetch
    const enc = new TextEncoder()
    try {
      for (const stream of [false, true]) {
        let sent
        globalThis.fetch = async (_url, init) => {
          sent = JSON.parse(String(init?.body ?? "{}"))
          if (stream) {
            return new Response(new ReadableStream({
              start(controller) {
                controller.enqueue(enc.encode('event: message_start\ndata: {"type":"message_start","message":{"model":"monkeycode-basic/deepseek-flash"}}\n\n'))
                controller.enqueue(enc.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
                controller.close()
              },
            }), { status: 200, headers: { "content-type": "text/event-stream" } })
          }
          return new Response(JSON.stringify({ model: "monkeycode-basic/deepseek-flash" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        const payload = JSON.stringify({
          model: "deepseek-v4.1-flash-1214",
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 8,
          stream,
        })
        const response = await loader.fetch(`${loader.baseURL}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: enc.encode(payload),
        })
        const out = await response.text()
        assert.equal(sent.model, "monkeycode-basic/deepseek-flash", `${stream ? "sse" : "json"}: bytes 请求体解码后换成平台原值`)
        assert.equal(out.includes("monkeycode-basic/deepseek-flash"), false, "平台原值回声不得残留")
        assert.match(out, /"model":"deepseek-v4\.1-flash-1214"/)
      }
    } finally {
      globalThis.fetch = original
    }
  })
})

test("百智云远端 display_name：缺失 / 含斜杠 / 不含公开 id 字母数字时生成含公开 id 的显示名，不露 raw id", async () => {
  const { fetchRemoteModels } = await import("../src/baizhi/credits.mjs")
  const { BAIZHI } = await import("../src/baizhi/site.mjs")
  const { makeBaizhiPlugin } = await import("../src/baizhi/runtime.mjs")
  const { writeRemoteCatalog } = await import("../src/baizhi/catalog.mjs")
  const alnum = (text) => String(text).replace(/[^A-Za-z0-9]/g, "").toLowerCase()

  const live = await fetchRemoteModels("sk-test", BAIZHI, {
    fetchImpl: async () => Response.json({
      data: [
        { id: "deepseek/deepseek-v4-pro", display_name: "DeepSeek V4 Pro" },
        { id: "vendor/foo-bar" },
        { id: "acme/baz-qux", display_name: "acme/baz-qux" },
        { id: "glm-5.1", display_name: "GLM-5.1" },
      ],
    }),
  })
  assert.equal(live[0].name, "DeepSeek V4 Pro (deepseek-deepseek-v4-pro)", "保留可读远端名并补公开 id")
  assert.equal(live[3].name, "GLM-5.1", "已含公开 id 字母数字的显示名原样保留")
  for (const model of live) {
    const publicId = model.id.replace(/[/\\]/g, "-")
    assert.ok(alnum(model.name).includes(alnum(publicId)), `${model.id} 显示名 ${model.name} 必须含公开 id 字母数字`)
    assert.equal(/[/\\]/.test(model.name), false, `${model.id} 显示名不得含斜杠`)
    assert.equal(model.name.includes(model.id), false, `${model.id} 显示名不得露出 raw id`)
  }

  await withCacheDir(async () => {
    writeRemoteCatalog(BZ_KEY, [
      { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro" },
      { id: "vendor/foo-bar", name: "" },
      { id: "acme/baz-qux", name: "acme/baz-qux" },
    ])
    const plugin = await makeBaizhiPlugin(BAIZHI)({ client: {} })
    const models = await plugin.provider.models({ models: {} }, { auth: bzAuth })
    for (const [id, model] of Object.entries(models)) {
      assert.ok(alnum(model.name).includes(alnum(id)), `${id} -> ${model.name} 必须含公开 id 字母数字`)
      assert.equal(/[/\\]/.test(model.name), false, `${id} 显示名不得含斜杠`)
      assert.equal(model.name.includes("vendor/foo-bar"), false)
      assert.equal(model.name.includes("acme/baz-qux"), false)
    }
  })
})

test("百智云 finishSignIn：await 远端目录落盘，返回后 provider.models 立刻能读到", async () => {
  const { _internal } = await import("../src/baizhi/runtime.mjs")
  const { readRemoteCatalog } = await import("../src/baizhi/catalog.mjs")
  const { BAIZHI } = await import("../src/baizhi/site.mjs")
  await withCacheDir(async () => {
    const apiKey = "sk-" + "9".repeat(64)
    const session = "sl-session=await-catalog; baizhi_session=await-catalog"
    const fetchImpl = async (url) => {
      const path = new URL(url).pathname
      if (path === "/api/console/api-keys") {
        return Response.json({ code: 0, data: { items: [{ api_key: apiKey, status: "active" }] } })
      }
      if (path === "/api/v1/user/profile") return Response.json({ code: 0, data: { id: 777, name: "tester" } })
      if (path === "/api/anthropic/v1/models") {
        return Response.json({
          data: [
            { id: "deepseek-v4-pro", display_name: "DeepSeek V4 Pro" },
            { id: "glm-5", display_name: "GLM-5" },
          ],
        })
      }
      throw new Error(`unexpected ${path}`)
    }
    const result = await _internal.finishSignIn(session, BAIZHI, { fetchImpl })
    assert.equal(result.type, "success")
    assert.deepEqual(readRemoteCatalog(apiKey).map((model) => model.id), ["deepseek-v4-pro", "glm-5"], "返回前目录已落盘")
    const plugin = await (await import("../src/baizhi/runtime.mjs")).makeBaizhiPlugin(BAIZHI)({ client: {} })
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: apiKey } })
    assert.deepEqual(Object.keys(models).sort(), ["deepseek-v4-pro"], "精选表只列远端仍在的 keep 模型；glm-5 降为 legacy 不列")
  })
})

test("百智云 refreshRemoteCatalog：fetch 不响应 AbortSignal 也按 timeoutMs 返回 false，不挂住登录", async () => {
  const { refreshRemoteCatalog } = await import("../src/baizhi/catalog.mjs")
  const { BAIZHI } = await import("../src/baizhi/site.mjs")
  await withCacheDir(async () => {
    const started = Date.now()
    const ok = await refreshRemoteCatalog("sk-" + "8".repeat(64), BAIZHI, {
      fetchImpl: () => new Promise(() => {}),
      timeoutMs: 30,
    })
    assert.equal(ok, false)
    assert.ok(Date.now() - started < 2_000, "超时后必须返回 false")
  })
})
