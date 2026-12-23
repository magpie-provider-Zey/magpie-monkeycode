// tests/loader-model-map.test.mjs —— 发出去的 `model` 必须是上游认得的那串
//
// 2026-11-04 真机：国际站两条模型全部 `403 Forbidden`。直连上游用同一份凭据试：
//
//   monkeycode-basic/deepseek-flash                  → 200
//   monkeycode-basic-deepseek-flash（slug）          → 403 Forbidden
//   <uuid>                                           → 403 Forbidden
//   deepseek-flash（裸名）                            → 403 Forbidden
//
// 根因在 magpie 侧：它构造上游请求时用的是 `api: { id: m.id ?? … }` —— **我们返回的
// `id`**（斜杠被压成连字符），config 里给的 `api.id` 被无视。而 magpie 的模型 id 又
// 不能带斜杠（会被当成 provider 边界，长出 `monkeycode-basic` / `monkeycode-pro` /
// `monkeycode-ultra` 三个不存在的供应商）。
//
// 所以只能在 loader.fetch 里换回来。这个测试锁的就是这一步。

import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "magpie-modelmap-"))
process.env.MAGPIE_MONKEYCODE_CACHE_DIR = dir
process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = "1"

writeFileSync(join(dir, "monkeycode-models-monkeycodeintl.json"), JSON.stringify({
  fetchedAt: Date.now(),
  models: [{
    id: "deepseek-v4.1-flash-1214",
    apiId: "monkeycode-basic/deepseek-flash",
    name: "monkeycode-basic/deepseek-flash",
    displayName: "DeepSeek V4.1 Flash 1214",
    protocol: "anthropic",
    context: 1048576,
    output: 32000,
    image: true,
    free: false,
    hidden: false,
  }],
}), "utf8")

const { MonkeyCodeIntlAuthPlugin } = await import("../index.mjs")

const AUTH = {
  type: "api",
  key: JSON.stringify({ access_token: "oma_testtesttesttest", signing_secret: "secret-secret-secret" }),
}

/** 跑一次 loader.fetch，返回真正发出去的东西。body 可以是对象、字符串或 bytes。 */
async function send(body, initExtra = {}) {
  const plugin = await MonkeyCodeIntlAuthPlugin({}, {})
  const loader = await plugin.auth.loader(async () => AUTH)
  const raw = typeof body === "string" || body instanceof ArrayBuffer || ArrayBuffer.isView(body)
    ? body
    : JSON.stringify(body)
  let captured
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    captured = { url, headers: init?.headers, body: init?.body }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }
  try {
    await loader.fetch(`${loader.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: raw,
      ...initExtra,
    })
  } finally {
    globalThis.fetch = realFetch
  }
  return captured
}

test("新公开 id 被换回平台原值（带档位前缀），不是 slug", async () => {
  const captured = await send({
    model: "deepseek-v4.1-flash-1214",
    max_tokens: 8,
    messages: [{ role: "user", content: "hi" }],
  })
  const sent = JSON.parse(captured.body)
  assert.equal(sent.model, "monkeycode-basic/deepseek-flash")
})

test("旧公开 id deepseek-flash 仍作请求别名，路由到同一个平台原值", async () => {
  const captured = await send({
    model: "deepseek-flash",
    max_tokens: 8,
    messages: [{ role: "user", content: "hi" }],
  })
  const sent = JSON.parse(captured.body)
  assert.equal(sent.model, "monkeycode-basic/deepseek-flash")
})

test("已经是上游原值时不动它（幂等）", async () => {
  const captured = await send({
    model: "monkeycode-basic/deepseek-flash",
    max_tokens: 8,
    messages: [{ role: "user", content: "hi" }],
  })
  assert.equal(JSON.parse(captured.body).model, "monkeycode-basic/deepseek-flash")
})

test("目录里没有的 model 原样放行（不猜、不改）", async () => {
  const captured = await send({
    model: "some-unknown-model",
    max_tokens: 8,
    messages: [{ role: "user", content: "hi" }],
  })
  assert.equal(JSON.parse(captured.body).model, "some-unknown-model")
})

test("改完 model 之后补 system、并按最终 body 签名", async () => {
  const captured = await send({
    model: "deepseek-v4.1-flash-1214",
    max_tokens: 8,
    messages: [{ role: "user", content: "hi" }],
  })
  const sent = JSON.parse(captured.body)
  assert.equal(typeof sent.system, "string")
  assert.ok(sent.system.length > 0, "没 system 的请求上游一律 403 invalid ohmyagent request")
  const headers = captured.headers instanceof Headers ? Object.fromEntries(captured.headers) : captured.headers
  const signature = headers["x-ohmyagent-signature"] ?? headers["X-OhmyAgent-Signature"]
  assert.ok(String(signature).startsWith("v1="), "签名头必须存在")
})

test("bytes body（Uint8Array / Buffer / ArrayBuffer）先按 UTF-8 解码再映射 model、补 system、算签名", async () => {
  const payload = JSON.stringify({
    model: "deepseek-v4.1-flash-1214",
    max_tokens: 8,
    messages: [{ role: "user", content: "hi" }],
  })
  const encoder = new TextEncoder()
  const variants = [
    ["Uint8Array", () => encoder.encode(payload)],
    ["Buffer", () => Buffer.from(payload, "utf8")],
    ["ArrayBuffer", () => encoder.encode(payload).slice().buffer],
  ]
  for (const [label, make] of variants) {
    const captured = await send(make())
    assert.equal(typeof captured.body, "string", `${label}: 改写后 body 是重新序列化的文本`)
    const sent = JSON.parse(captured.body)
    assert.equal(sent.model, "monkeycode-basic/deepseek-flash", `${label}: bytes body 里的 model 也要换回平台原值`)
    assert.equal(typeof sent.system, "string", `${label}: bytes body 也要补 system`)
    assert.ok(sent.system.length > 0)
    const headers = captured.headers instanceof Headers ? Object.fromEntries(captured.headers) : captured.headers
    const signature = headers["x-ohmyagent-signature"] ?? headers["X-OhmyAgent-Signature"]
    assert.ok(String(signature).startsWith("v1="), `${label}: 签名头必须存在`)
    // 签名必须覆盖解码后的最终 body（补上的 system），不是空 prompt。
    const { createHmac } = await import("node:crypto")
    const expected = "v1=" + createHmac("sha256", "secret-secret-secret").update(sent.system, "utf8").digest("hex")
    assert.equal(signature, expected, `${label}: 签名按解码后的 prompt 计算`)
  }
})

test("请求体带 output_config（ZCode / Claude 系客户端）：发出去之前剥掉，其余字段原样保留", async () => {
  const captured = await send({
    model: "deepseek-v4.1-flash-1214",
    max_tokens: 32,
    temperature: 0.2,
    top_p: 0.9,
    stream: true,
    thinking: { type: "enabled", budget_tokens: 4096 },
    output_config: { effort: "high" },
    metadata: { user_id: "u-1" },
    stop_sequences: ["END"],
    messages: [{ role: "user", content: "hi" }],
  })
  const sent = JSON.parse(captured.body)
  assert.equal("output_config" in sent, false, "网关不认的 output_config 必须剥掉")
  assert.equal(sent.model, "monkeycode-basic/deepseek-flash")
  assert.equal(sent.max_tokens, 32)
  assert.equal(sent.temperature, 0.2)
  assert.equal(sent.top_p, 0.9)
  assert.equal(sent.stream, true)
  assert.deepEqual(sent.thinking, { type: "enabled", budget_tokens: 4096 })
  assert.deepEqual(sent.metadata, { user_id: "u-1" })
  assert.deepEqual(sent.stop_sequences, ["END"])
  assert.deepEqual(sent.messages, [{ role: "user", content: "hi" }])
  // 剥字段后 body 变了，签名必须按最终 body 重算。
  const headers = captured.headers instanceof Headers ? Object.fromEntries(captured.headers) : captured.headers
  const signature = headers["x-ohmyagent-signature"] ?? headers["X-OhmyAgent-Signature"]
  const { createHmac } = await import("node:crypto")
  const expected = "v1=" + createHmac("sha256", "secret-secret-secret").update(sent.system, "utf8").digest("hex")
  assert.equal(signature, expected)
})

test("只有 output_config、model 本来就是上行原值：仍剥掉并重新序列化，不依赖 model 改写", async () => {
  const captured = await send({
    model: "monkeycode-basic/deepseek-flash",
    system: "提示",
    max_tokens: 8,
    output_config: { effort: "medium" },
    messages: [{ role: "user", content: "hi" }],
  })
  const sent = JSON.parse(captured.body)
  assert.equal("output_config" in sent, false)
  assert.equal(sent.model, "monkeycode-basic/deepseek-flash")
  assert.equal(sent.system, "提示")
})

test("没有 output_config 的请求：body 不被无谓重写", async () => {
  const raw = JSON.stringify({
    model: "monkeycode-basic/deepseek-flash",
    system: "提示",
    max_tokens: 8,
    messages: [{ role: "user", content: "hi" }],
  })
  const captured = await send(raw)
  assert.equal(captured.body, raw, "没有命中要改的字段时保持原字符串引用")
})
