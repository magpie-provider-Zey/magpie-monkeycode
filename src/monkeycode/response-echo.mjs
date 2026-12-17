// 响应修正：JSON / SSE 里的已知上游回声改回请求的 magpie 模型 id，
// 逐行 SSE（保留 LF/CRLF/空行/[DONE]），缺 [DONE] 按协议补，reasoning 字段双写。
//
// 边界（对标 marvis pipeline/echo-model + sse）：
//   · 只改**已知回声值**（本次请求发出去的 apiId / 目录条目的 apiId / 平台原值 /
//     旧公开 id 别名 / 已知假标签）→ 请求进来的 magpie model id；其它值一律透传，真实换模型必须可见；
//   · 只在 2xx 且 content-type 是 json / event-stream 时启用，错误路径由 error-map 负责；
//   · Anthropic `/messages` 以 message_stop 结束，不补 [DONE]；OpenAI 两通道缺则补；
//   · SSE 逐行跨 chunk，不 await text()；abort 时取消上游 reader；空闲超时发错误帧。

import { legacyIdsOf } from "./catalog.mjs"

const FAKE_SERVED_LABELS = Object.freeze({
  "deepseek-flash": ["deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash"],
  "deepseek-v4-flash": ["deepseek-v4-flash-0731"],
})

function baseOf(apiId) {
  return String(apiId ?? "").replace(/^monkeycode-(?:basic|pro|ultra)\//, "")
}

/**
 * 为本次请求构造「已知回声 → 请求 id」映射。
 * requestedModel 为空时不改写任何 model 值。
 */
export function buildEchoMap({
  requestedModel,
  sentModel,
  catalogModels = [],
  extraEchoValues = [],
  legacyIdsFn = legacyIdsOf,
  fakeServedLabels = FAKE_SERVED_LABELS,
} = {}) {
  const requested = typeof requestedModel === "string" ? requestedModel.trim() : ""
  const map = new Map()
  if (requested.length === 0) return map
  const add = (value) => {
    if (typeof value !== "string") return
    const text = value.trim()
    if (text.length > 0 && text !== requested) map.set(text, requested)
  }
  add(sentModel)
  for (const value of extraEchoValues) add(value)

  for (const model of Array.isArray(catalogModels) ? catalogModels : []) {
    if (model === null || typeof model !== "object") continue
    const ids = [model.id, model.apiId, model.name, model.uuid, ...legacyIdsFn(model.id)]
      .filter((value) => typeof value === "string" && value.trim().length > 0)
    const exact = ids.includes(requested)
      || (sentModel !== undefined && ids.includes(sentModel))
    const base = baseOf(model.apiId)
    const baseMatch = sentModel !== undefined && baseOf(sentModel) === base && base.length > 0
    // 只有精确命中（id 或 apiId）才把该条目的其它别名都当回声；
    // 仅 base 相同（同模型的其它档位条目）只补 base 与假标签，不把别的档位 id 改掉。
    if (exact) {
      for (const value of ids) add(value)
      add(base)
    } else if (baseMatch) {
      add(base)
    } else {
      continue
    }
    for (const fake of fakeServedLabels[base] ?? []) add(fake)
  }
  const legacyRequested = legacyIdsFn(requested)
  for (const [base, fakes] of Object.entries(fakeServedLabels)) {
    const matchesBase = requested === base
      || baseOf(requested) === base
      || (sentModel !== undefined && baseOf(sentModel) === base)
      || requested.includes(base)
      || legacyRequested.some((id) => id === base || baseOf(id) === base || id.startsWith(`${base}-`))
    if (matchesBase) {
      // 新公开 id 请求（如 deepseek-v4.1-flash-1214）也要把旧 id / 平台原值回声映回来。
      add(base)
      for (const fake of fakes) add(fake)
    }
  }
  return map
}

function rewriteModelValue(value, echoMap) {
  if (typeof value !== "string" || echoMap.size === 0) return value
  const trimmed = value.trim()
  if (echoMap.has(trimmed)) return echoMap.get(trimmed)
  // 上游偶尔带回空白 / 大小写差异（map 的 key 是 trim 后的原始写法）。
  const lower = trimmed.toLowerCase()
  for (const [key, target] of echoMap) {
    if (key.toLowerCase() === lower) return target
  }
  return value
}

/**
 * 递归改写对象里的 model 回声 + reasoning_content ↔ reasoning 双写。
 * 返回是否发生了变化。
 */
export function rewriteJsonObject(root, echoMap) {
  let changed = false
  const seen = new WeakSet()
  const walk = (node, depth) => {
    if (depth > 12 || node === null || typeof node !== "object") return
    if (seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (Object.prototype.hasOwnProperty.call(node, "model") && typeof node.model === "string") {
      const next = rewriteModelValue(node.model, echoMap)
      if (next !== node.model) {
        node.model = next
        changed = true
      }
    }
    if (typeof node.reasoning_content === "string" && typeof node.reasoning !== "string") {
      node.reasoning = node.reasoning_content
      changed = true
    } else if (typeof node.reasoning === "string" && typeof node.reasoning_content !== "string") {
      node.reasoning_content = node.reasoning
      changed = true
    }
    for (const value of Object.values(node)) {
      if (value !== null && typeof value === "object") walk(value, depth + 1)
    }
  }
  walk(root, 0)
  return changed
}

/** 改写一条 SSE data 行（保留 `data:` 前缀与原有空白）。 */
export function rewriteSseDataLine(line, echoMap) {
  if (typeof line !== "string" || !line.startsWith("data:")) return line
  const match = /^(data:[ \t]?)(.*)$/.exec(line)
  if (!match) return line
  const prefix = match[1]
  const payload = match[2]
  if (!payload || payload.trim() === "[DONE]") return line
  let parsed
  try {
    parsed = JSON.parse(payload)
  } catch {
    return line
  }
  if (parsed === null || typeof parsed !== "object") return line
  if (!rewriteJsonObject(parsed, echoMap)) return line
  return prefix + JSON.stringify(parsed)
}

/** 改写完整 JSON 响应文本。 */
export function rewriteJsonText(text, echoMap) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return text
  }
  if (parsed === null || typeof parsed !== "object") return text
  if (!rewriteJsonObject(parsed, echoMap)) return text
  return JSON.stringify(parsed)
}

/**
 * 逐行 SSE 流变换：跨 chunk 缓冲、保留 LF/CRLF 与空行、[DONE] 原样，
 * OpenAI 通道缺 [DONE] 时在正常结束时补；空闲超时发错误帧；abort 取消上游 reader。
 */
export function createSseStream(body, {
  echoMap = new Map(),
  needsDone = false,
  idleTimeoutMs = 0,
  signal,
} = {}) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ""
  let sawData = false
  let sawDone = false
  let lastEnding = "\n"
  let closed = false
  let timer = null
  let controllerRef = null

  const cleanup = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    signal?.removeEventListener?.("abort", onAbort)
  }
  const fail = (error) => {
    if (closed) return
    closed = true
    cleanup()
    try {
      controllerRef?.error(error)
    } catch {}
    reader.cancel(error).catch(() => {})
  }
  const onAbort = () => {
    const reason = signal?.reason instanceof Error
      ? signal.reason
      : Object.assign(new Error("请求已取消"), { name: "AbortError" })
    fail(reason)
  }
  const resetIdle = () => {
    if (!(idleTimeoutMs > 0)) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      if (closed) return
      const payload = {
        error: {
          message: `上游流式响应空闲超过 ${Math.max(1, Math.round(idleTimeoutMs / 1000))} 秒，已中断（upstream_timeout）`,
          type: "upstream_error",
          code: "upstream_timeout",
          status: 504,
        },
      }
      try {
        controllerRef?.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
      } catch {}
      closed = true
      cleanup()
      try {
        controllerRef?.close()
      } catch {}
      reader.cancel(new Error("idle timeout")).catch(() => {})
    }, idleTimeoutMs)
    timer.unref?.()
  }
  const emitLine = (controller, line, ending) => {
    const transformed = rewriteSseDataLine(line, echoMap)
    if (transformed.startsWith("data:")) {
      sawData = true
      if (transformed.slice(5).trim() === "[DONE]") sawDone = true
    }
    // 无换行的最后一行（ending === ""）也要记下来：否则补 [DONE] 时会直接粘在
    // 上一行 JSON 后面（`...data: [DONE]`），消费方解析不到这条 [DONE]。
    lastEnding = ending
    controller.enqueue(encoder.encode(transformed + ending))
  }

  return new ReadableStream({
    start(controller) {
      controllerRef = controller
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener?.("abort", onAbort, { once: true })
      resetIdle()
      const pump = async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (closed) return
            if (done) break
            resetIdle()
            buffer += typeof value === "string" ? value : decoder.decode(value, { stream: true })
            let cut = buffer.indexOf("\n")
            while (cut >= 0) {
              const raw = buffer.slice(0, cut)
              buffer = buffer.slice(cut + 1)
              if (raw.endsWith("\r")) emitLine(controller, raw.slice(0, -1), "\r\n")
              else emitLine(controller, raw, "\n")
              cut = buffer.indexOf("\n")
            }
          }
          buffer += decoder.decode()
          if (buffer.length > 0) {
            emitLine(controller, buffer, "")
            buffer = ""
          }
          if (needsDone && sawData && !sawDone) {
            if (lastEnding !== "\n" && lastEnding !== "\r\n") controller.enqueue(encoder.encode("\n"))
            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          }
          if (!closed) {
            closed = true
            cleanup()
            controller.close()
          }
        } catch (error) {
          if (!closed) {
            closed = true
            cleanup()
            try {
              controller.error(error)
            } catch {}
          }
        }
      }
      pump()
    },
    cancel(reason) {
      closed = true
      cleanup()
      reader.cancel(reason).catch(() => {})
    },
  })
}

/**
 * 2xx 响应修正入口：SSE 用流变换；JSON 克隆后改写（不改动原响应则原样返回）。
 * 清掉 content-length / content-encoding，避免改写后长度/压缩头过期。
 */
export async function rewriteResponseBody(response, {
  requestedModel,
  sentModel,
  catalogModels = [],
  extraEchoValues = [],
  legacyIdsFn = legacyIdsOf,
  fakeServedLabels = FAKE_SERVED_LABELS,
  needsDone = false,
  wantsStream = false,
  idleTimeoutMs = 0,
  signal,
} = {}) {
  if (!response || !response.ok || !response.body) return response
  const requested = typeof requestedModel === "string" ? requestedModel.trim() : ""
  const echoMap = buildEchoMap({
    requestedModel: requested,
    sentModel,
    catalogModels,
    extraEchoValues,
    legacyIdsFn,
    fakeServedLabels,
  })
  if (requested.length === 0 && echoMap.size === 0) return response

  const contentType = response.headers.get("content-type") ?? ""
  const looksSse = /event-stream/i.test(contentType)
    || (wantsStream && !/json/i.test(contentType) && (!contentType || /text\/plain/i.test(contentType)))
  const looksJson = !looksSse && /json/i.test(contentType)
  if (!looksSse && !looksJson) return response

  if (looksSse) {
    const headers = new Headers(response.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    return new Response(createSseStream(response.body, {
      echoMap,
      needsDone,
      idleTimeoutMs,
      signal,
    }), { status: response.status, statusText: response.statusText, headers })
  }

  let text
  try {
    text = await response.clone().text()
  } catch {
    return response
  }
  const rewritten = rewriteJsonText(text, echoMap)
  if (rewritten === text) return response
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(rewritten, { status: response.status, statusText: response.statusText, headers })
}
