// tests/request-gate.test.mjs —— 响应头超时、输出前重试、Retry-After 上限、SSE 空闲超时。
process.env.MAGPIE_MONKEYCODE_CACHE_DIR = "C:\\__magpie_test_cache__"
process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = "1"
import test from "node:test"
import assert from "node:assert/strict"

import {
  fetchWithHeaderTimeout,
  fetchWithRetry,
  parseRetryAfterMs,
} from "../src/monkeycode/request-gate.mjs"

test("parseRetryAfterMs：秒 / 毫秒 / HTTP 日期 / 非法值", () => {
  assert.equal(parseRetryAfterMs(new Headers({ "retry-after": "2" })), 2000)
  assert.equal(parseRetryAfterMs(new Headers({ "retry-after-ms": "1500" })), 1500)
  const now = Date.parse("2026-12-17T00:00:00Z")
  const at = new Date(now + 5000).toUTCString()
  assert.equal(parseRetryAfterMs(new Headers({ "retry-after": at }), now), 5000)
  assert.equal(parseRetryAfterMs(new Headers({ "retry-after": "nonsense" })), undefined)
  assert.equal(parseRetryAfterMs(new Headers()), undefined)
})

test("fetchWithRetry：429 带 Retry-After ≤ 上限时等待并重试一次", async () => {
  const sleeps = []
  let calls = 0
  const response = await fetchWithRetry(async () => {
    calls += 1
    if (calls === 1) return new Response("limited", { status: 429, headers: { "retry-after": "1" } })
    return new Response("ok", { status: 200 })
  }, {
    retryAfterCapMs: 10_000,
    sleep: async (ms) => { sleeps.push(ms) },
  })
  assert.equal(response.status, 200)
  assert.equal(calls, 2)
  assert.deepEqual(sleeps, [1000])
})

test("fetchWithRetry：Retry-After 超过上限不等待、直接返回；无头 429 不重试", async () => {
  let calls = 0
  const sleeps = []
  const long = await fetchWithRetry(async () => {
    calls += 1
    return new Response("limited", { status: 429, headers: { "retry-after": "60" } })
  }, { retryAfterCapMs: 10_000, sleep: async (ms) => { sleeps.push(ms) } })
  assert.equal(long.status, 429)
  assert.equal(calls, 1, "Retry-After 60s > 10s 上限：不空等，交还宿主")
  assert.deepEqual(sleeps, [])

  let noHeaderCalls = 0
  const noHeader = await fetchWithRetry(async () => {
    noHeaderCalls += 1
    return new Response("limited", { status: 429 })
  }, { retryAfterCapMs: 10_000, sleep: async () => {} })
  assert.equal(noHeader.status, 429)
  assert.equal(noHeaderCalls, 1, "没有 Retry-After 的 429 直接交给宿主换号")
})

test("fetchWithRetry：5xx 重试一次；502 模型级不重试；网络错重试一次后 502 upstream_error", async () => {
  let fiveCalls = 0
  const five = await fetchWithRetry(async () => {
    fiveCalls += 1
    return new Response("boom", { status: 503 })
  }, { sleep: async () => {} })
  assert.equal(five.status, 503)
  assert.equal(fiveCalls, 2)

  let modelCalls = 0
  const model502 = await fetchWithRetry(async () => {
    modelCalls += 1
    return new Response('{"message":"模型不存在或无权访问"}', { status: 502 })
  }, { sleep: async () => {} })
  assert.equal(model502.status, 502)
  assert.equal(modelCalls, 1, "模型级 502 交给 error-map 翻 404，不该重试")

  let netCalls = 0
  await assert.rejects(
    () => fetchWithRetry(async () => {
      netCalls += 1
      throw new Error("ECONNRESET")
    }, { sleep: async () => {} }),
    (error) => error.status === 502 && error.code === "upstream_error" && /已重试 1 次/.test(error.message),
  )
  assert.equal(netCalls, 2)
})

test("fetchWithHeaderTimeout：响应头超时映射 504 upstream_timeout，并取消底层 fetch", async () => {
  let aborted = false
  await assert.rejects(
    () => fetchWithHeaderTimeout(async (_url, init) => {
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          aborted = true
          reject(new Error("aborted"))
        }, { once: true })
      })
    }, "https://example.invalid", {}, { headerTimeoutMs: 20 }),
    (error) => error.status === 504 && error.code === "upstream_timeout" && /没有返回响应头/.test(error.message),
  )
  assert.equal(aborted, true)
})

test("loader：输出前 429（Retry-After 0）重试一次；输出后流错误不重试", async () => {
  const { MonkeyCodeIntlAuthPlugin } = await import("../index.mjs")
  const plugin = await MonkeyCodeIntlAuthPlugin({ client: {} })
  const auth = { type: "api", key: JSON.stringify({ access_token: "oma_test", signing_secret: "s".repeat(48) }) }
  const loader = await plugin.auth.loader(async () => auth)
  const original = globalThis.fetch
  try {
    let calls = 0
    globalThis.fetch = async () => {
      calls += 1
      if (calls === 1) return new Response("limited", { status: 429, headers: { "retry-after": "0" } })
      return new Response(JSON.stringify({ model: "deepseek-flash" }), { status: 200, headers: { "content-type": "application/json" } })
    }
    const response = await loader.fetch(`${loader.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", system: "x", messages: [{ role: "user", content: "hi" }], max_tokens: 8 }),
    })
    assert.equal(response.status, 200)
    assert.equal(calls, 2, "未输出前允许重试一次")

    let streamCalls = 0
    const enc = new TextEncoder()
    globalThis.fetch = async () => {
      streamCalls += 1
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode('data: {"model":"deepseek-flash","choices":[{"delta":{"content":"a"}}]}\n\n'))
          controller.error(new Error("stream broke"))
        },
      }), { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    const streamResponse = await loader.fetch(`${loader.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", system: "x", messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: true }),
    })
    await assert.rejects(() => streamResponse.text())
    assert.equal(streamCalls, 1, "已经开始输出后不许重试")
  } finally {
    globalThis.fetch = original
  }
})

test("loader：SSE 空闲超时发 upstream_timeout 并取消上游；长流不被 300s 墙钟截断", async () => {
  const { MonkeyCodeIntlAuthPlugin } = await import("../index.mjs")
  const plugin = await MonkeyCodeIntlAuthPlugin({ client: {} })
  const auth = { type: "api", key: JSON.stringify({ access_token: "oma_test", signing_secret: "s".repeat(48) }) }
  const loader = await plugin.auth.loader(async () => auth)
  const original = globalThis.fetch
  const prevIdle = process.env.MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS
  const prevHeader = process.env.MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS
  try {
    process.env.MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS = "30"
    let cancelled = false
    const enc = new TextEncoder()
    globalThis.fetch = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode('data: {"model":"deepseek-flash"}\n\n'))
      },
      cancel() {
        cancelled = true
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } })
    const response = await loader.fetch(`${loader.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", system: "x", messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: true }),
    })
    const text = await response.text()
    assert.match(text, /upstream_timeout/)
    assert.equal(cancelled, true)

    // 响应头超时很短、空闲超时较长：响应头拿到后计时器已清，流可以持续超过响应头超时。
    process.env.MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS = "20"
    process.env.MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS = "500"
    globalThis.fetch = async () => new Response(new ReadableStream({
      async start(controller) {
        for (let i = 0; i < 3; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 30))
          controller.enqueue(enc.encode(`data: {"choices":[{"delta":{"content":"${i}"}}]}\n\n`))
        }
        controller.enqueue(enc.encode("data: [DONE]\n\n"))
        controller.close()
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } })
    const long = await loader.fetch(`${loader.baseURL}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", instructions: "x", input: [], max_tokens: 8, stream: true }),
    })
    const longText = await long.text()
    assert.match(longText, /"0"/)
    assert.match(longText, /"2"/, "长流必须完整交回，不被响应头超时砍断")
  } finally {
    globalThis.fetch = original
    if (prevIdle === undefined) delete process.env.MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS
    else process.env.MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS = prevIdle
    if (prevHeader === undefined) delete process.env.MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS
    else process.env.MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS = prevHeader
  }
})
