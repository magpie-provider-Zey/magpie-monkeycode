#!/usr/bin/env node
// probe-live.mjs —— 经本机 3426 shim 发一次最小真实请求（默认 max_tokens=1 非流式）。
//
//   node scripts/probe-live.mjs [provider/model] [stream]
//   MAGPIE_PROBE_URL=http://127.0.0.1:3426/v1/chat/completions node scripts/probe-live.mjs
//
// 只打本机 3426 shim（禁止直连 3425）；可用 MAGPIE_PROBE_URL 覆盖。
// 不读凭据、不发外部请求。校验响应体 model 回声是否等于请求 id，以及 x-magpie-model 等头。
// 退出码 0 = HTTP 200 且回声检查通过；1 = 否则。

const url = process.env.MAGPIE_PROBE_URL || "http://127.0.0.1:3426/v1/chat/completions"
const model = process.argv[2] || "monkeycode/deepseek-v4.1-flash-1214"
const stream = process.argv[3] === "stream"
const out = {
  requested: model,
  stream,
  status: 0,
  bodyModel: null,
  echoOk: null,
  modelHeaders: {},
  finish: null,
  content: null,
  error: null,
}
try {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 1, stream, messages: [{ role: "user", content: "hi" }] }),
    signal: AbortSignal.timeout(90_000),
  })
  out.status = res.status
  for (const [key, value] of res.headers.entries()) {
    if (/model|fingerprint|served/i.test(key)) out.modelHeaders[key] = String(value).slice(0, 160)
  }
  const text = await res.text()
  if (stream) {
    const line = text.split(/\r?\n/).find((item) => item.startsWith("data:") && !item.includes("[DONE]"))
    try {
      const payload = JSON.parse(String(line ?? "").replace(/^data:\s*/, ""))
      out.bodyModel = payload.model ?? null
      out.finish = payload.choices?.[0]?.finish_reason ?? null
      out.content = String(payload.choices?.[0]?.delta?.content ?? "").slice(0, 120)
    } catch {
      out.content = text.slice(0, 120)
    }
  } else {
    try {
      const json = JSON.parse(text)
      out.bodyModel = json.model ?? null
      out.finish = json.choices?.[0]?.finish_reason ?? null
      out.content = String(json.choices?.[0]?.message?.content ?? json.error?.message ?? "").slice(0, 120)
    } catch {
      out.content = text.slice(0, 120)
    }
  }
  out.echoOk = out.bodyModel === null || out.bodyModel === model
} catch (error) {
  out.error = `${error?.name ?? ""} ${String(error?.message ?? error).slice(0, 160)}`.trim()
}
console.log(JSON.stringify(out))
process.exit(out.status === 200 && out.echoOk !== false ? 0 : 1)
