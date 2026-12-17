// tests/response-echo.test.mjs —— 响应 model 回声改写、逐行 SSE、reasoning 双写、超时/取消。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  buildEchoMap,
  createSseStream,
  rewriteJsonText,
  rewriteResponseBody,
  rewriteSseDataLine,
} from "../src/monkeycode/response-echo.mjs"

const CATALOG = [
  { id: "deepseek-flash", apiId: "monkeycode-basic/deepseek-flash", name: "monkeycode-basic/deepseek-flash" },
  { id: "deepseek-flash-pro", apiId: "monkeycode-pro/deepseek-flash", name: "monkeycode-pro/deepseek-flash" },
]

test("buildEchoMap：已知回声（apiId / 平台原值 / base / 假标签）映射回请求 id，不误伤别的档位 id", () => {
  const map = buildEchoMap({
    requestedModel: "deepseek-flash",
    sentModel: "monkeycode-basic/deepseek-flash",
    catalogModels: CATALOG,
  })
  assert.equal(map.get("monkeycode-basic/deepseek-flash"), "deepseek-flash")
  assert.equal(map.get("deepseek-flash"), undefined, "请求 id 自己不需要映射")
  assert.equal(map.get("deepseek-v4.1-flash-1017"), "deepseek-flash")
  assert.equal(map.get("deepseek-v4.1-flash-1214"), "deepseek-flash")
  assert.equal(map.get("deepseek-flash-pro"), undefined, "别的档位条目不是本次请求的回声")
  assert.equal(map.get("some-real-other-model"), undefined)
  assert.equal(buildEchoMap({ requestedModel: "", sentModel: "x" }).size, 0, "没有请求 id 时不改写任何值")
})

test("rewriteSseDataLine：改写已知回声 + reasoning_content ↔ reasoning 双写；未知模型透传", () => {
  const map = buildEchoMap({
    requestedModel: "deepseek-flash",
    sentModel: "monkeycode-basic/deepseek-flash",
    catalogModels: CATALOG,
  })
  const line = 'data: {"model":"monkeycode-basic/deepseek-flash","choices":[{"delta":{"reasoning_content":"think"}}]}'
  const out = rewriteSseDataLine(line, map)
  const parsed = JSON.parse(out.slice(6))
  assert.equal(parsed.model, "deepseek-flash")
  assert.equal(parsed.choices[0].delta.reasoning, "think")
  assert.equal(parsed.choices[0].delta.reasoning_content, "think")

  const reverse = rewriteSseDataLine('data: {"choices":[{"delta":{"reasoning":"r2"}}]}', map)
  assert.equal(JSON.parse(reverse.slice(6)).choices[0].delta.reasoning_content, "r2")

  const unknown = 'data: {"model":"real-other-model"}'
  assert.equal(rewriteSseDataLine(unknown, map), unknown, "未知值必须透传，真实换模型要可见")
  assert.equal(rewriteSseDataLine("data: [DONE]", map), "data: [DONE]", "[DONE] 原样保留")
  assert.equal(rewriteSseDataLine("event: message_start", map), "event: message_start")
})

test("rewriteJsonText：JSON 响应里已知回声改回请求 id，reasoning 双写，未知透传", () => {
  const map = buildEchoMap({
    requestedModel: "deepseek-flash",
    sentModel: "monkeycode-basic/deepseek-flash",
    catalogModels: CATALOG,
  })
  const text = JSON.stringify({
    model: "monkeycode-basic/deepseek-flash",
    choices: [{ message: { content: "ok", reasoning_content: "why" } }],
  })
  const parsed = JSON.parse(rewriteJsonText(text, map))
  assert.equal(parsed.model, "deepseek-flash")
  assert.equal(parsed.choices[0].message.reasoning, "why")
  const other = JSON.stringify({ model: "real-other-model" })
  assert.equal(rewriteJsonText(other, map), other)
})

function streamOf(chunks) {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk))
      controller.close()
    },
  })
}

async function readAll(stream) {
  const reader = stream.getReader()
  const dec = new TextDecoder()
  let out = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    out += typeof value === "string" ? value : dec.decode(value, { stream: true })
  }
  return out
}

test("createSseStream：跨 chunk 半行、CRLF/LF、空行、[DONE] 全部保留", async () => {
  const map = buildEchoMap({
    requestedModel: "deepseek-flash",
    sentModel: "monkeycode-basic/deepseek-flash",
    catalogModels: CATALOG,
  })
  const full = 'data: {"model":"monkeycode-basic/deepseek-flash"}\r\n\r\ndata: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
  const chunks = [full.slice(0, 12), full.slice(12, 37), full.slice(37)]
  const out = await readAll(createSseStream(streamOf(chunks), { echoMap: map, needsDone: true }))
  assert.equal(out, 'data: {"model":"deepseek-flash"}\r\n\r\ndata: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n')
})

test("createSseStream：OpenAI 通道缺 [DONE] 补；Anthropic 通道不误补", async () => {
  const map = new Map()
  const openai = await readAll(createSseStream(streamOf(['data: {"a":1}\n\n']), { echoMap: map, needsDone: true }))
  assert.match(openai, /data: \[DONE\]\n\n$/)
  const anthropic = await readAll(createSseStream(streamOf(['data: {"a":1}\n\n']), { echoMap: map, needsDone: false }))
  assert.equal(anthropic.includes("[DONE]"), false, "Anthropic 以 message_stop 结束，不能补 [DONE]")
})

test("createSseStream：空闲超时发 upstream_timeout 错误帧（status 504）并取消上游 reader", async () => {
  let cancelled = false
  const enc = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode('data: {"model":"x"}\n\n'))
    },
    cancel() {
      cancelled = true
    },
  })
  const out = await readAll(createSseStream(body, { echoMap: new Map(), needsDone: false, idleTimeoutMs: 30 }))
  assert.match(out, /upstream_timeout/)
  const frameLine = out.trim().split("\n").find((line) => line.startsWith("data:") && line.includes("upstream_timeout"))
  const frame = JSON.parse(frameLine.slice(5))
  assert.equal(frame.error.status, 504)
  assert.equal(frame.error.code, "upstream_timeout")
  assert.equal(cancelled, true, "超时后必须取消上游 reader")
})

test("createSseStream：宿主 abort 时取消上游 reader 并让流以 AbortError 失败", async () => {
  let cancelled = false
  const body = new ReadableStream({
    start() {},
    cancel() {
      cancelled = true
    },
  })
  const controller = new AbortController()
  const stream = createSseStream(body, { echoMap: new Map(), signal: controller.signal })
  const reader = stream.getReader()
  const pending = reader.read()
  controller.abort()
  await assert.rejects(pending, (error) => error?.name === "AbortError")
  assert.equal(cancelled, true)
})

test("rewriteResponseBody：JSON 已知回声改写并清 content-length/content-encoding；未知与非 2xx 不动", async () => {
  const headers = new Headers({ "content-type": "application/json", "content-length": "999", "content-encoding": "gzip" })
  const response = new Response(JSON.stringify({
    model: "monkeycode-basic/deepseek-flash",
    choices: [{ message: { reasoning_content: "why", content: "ok" } }],
  }), { status: 200, headers })
  const rewritten = await rewriteResponseBody(response, {
    requestedModel: "deepseek-flash",
    sentModel: "monkeycode-basic/deepseek-flash",
    catalogModels: CATALOG,
  })
  assert.equal(rewritten.status, 200)
  assert.equal(rewritten.headers.get("content-length"), null)
  assert.equal(rewritten.headers.get("content-encoding"), null)
  const body = await rewritten.json()
  assert.equal(body.model, "deepseek-flash")
  assert.equal(body.choices[0].message.reasoning, "why")

  const unknown = new Response(JSON.stringify({ model: "other-model" }), { status: 200, headers: { "content-type": "application/json" } })
  const kept = await rewriteResponseBody(unknown, { requestedModel: "deepseek-flash", sentModel: "monkeycode-basic/deepseek-flash", catalogModels: CATALOG })
  assert.equal((await kept.json()).model, "other-model")

  const error = new Response("{}", { status: 404, headers: { "content-type": "application/json" } })
  assert.equal(await rewriteResponseBody(error, { requestedModel: "deepseek-flash" }), error)
})

test("loader 2xx：JSON 与 SSE 响应里的平台原值回声改回请求的 magpie id", async () => {
  const dir = mkdtempSync(join(tmpdir(), "magpie-echo-loader-"))
  const prev = process.env.MAGPIE_MONKEYCODE_CACHE_DIR
  process.env.MAGPIE_MONKEYCODE_CACHE_DIR = dir
  writeFileSync(join(dir, "monkeycode-models-monkeycodeintl.json"), JSON.stringify({
    fetchedAt: Date.now(),
    tier: "basic",
    models: [{
      id: "deepseek-flash",
      apiId: "monkeycode-basic/deepseek-flash",
      name: "monkeycode-basic/deepseek-flash",
      protocol: "anthropic",
      context: 1048576,
      output: 32000,
      image: false,
      free: false,
      hidden: false,
    }],
  }))
  const { MonkeyCodeIntlAuthPlugin } = await import("../index.mjs")
  const plugin = await MonkeyCodeIntlAuthPlugin({ client: {} })
  const loader = await plugin.auth.loader(async () => ({
    type: "api",
    key: JSON.stringify({ access_token: "oma_test", signing_secret: "s".repeat(48) }),
  }))
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      model: "monkeycode-basic/deepseek-flash",
      choices: [{ message: { content: "ok", reasoning_content: "why" } }],
    }), { status: 200, headers: { "content-type": "application/json" } })
    const json = await loader.fetch(`${loader.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", system: "x", messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: false }),
    })
    const payload = await json.json()
    assert.equal(payload.model, "deepseek-flash")
    assert.equal(payload.choices[0].message.reasoning, "why")

    const enc = new TextEncoder()
    globalThis.fetch = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode('event: message_start\ndata: {"type":"message_start","message":{"model":"monkeycode-basic/deepseek-flash"}}\n\n'))
        controller.enqueue(enc.encode('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"t","reasoning_content":"t"}}\n\n'))
        controller.enqueue(enc.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
        controller.close()
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } })
    const sse = await loader.fetch(`${loader.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", system: "x", messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: true }),
    })
    const text = await sse.text()
    assert.match(text, /"model":"deepseek-flash"/)
    assert.equal(text.includes("monkeycode-basic/deepseek-flash"), false)
    assert.equal(text.includes("[DONE]"), false, "Anthropic 通道不补 [DONE]")
    assert.match(text, /"reasoning":"t"/)
    assert.match(text, /message_stop/)
  } finally {
    globalThis.fetch = original
    if (prev === undefined) delete process.env.MAGPIE_MONKEYCODE_CACHE_DIR
    else process.env.MAGPIE_MONKEYCODE_CACHE_DIR = prev
    rmSync(dir, { recursive: true, force: true })
  }
})
