// 请求韧性：响应头超时、输出前一次重试、Retry-After 解析与上限。
//
// 取代旧的 `AbortSignal.timeout(300_000)` 整条流硬墙钟：
//   · 响应头超时（默认 60s）：只等响应头，拿到响应头就清掉；
//   · SSE 空闲超时（默认 300s）由 response-echo 的流变换负责，有新字节就重置；
//   · 只在还没有任何输出前重试一次：网络错 / 429 / 5xx；
//   · Retry-After 超过上限（默认 10s）时不等待，直接交还宿主，避免 UI 空等。

import { upstreamError } from "./error-map.mjs"
import { redactText } from "../redact.mjs"

export function envNumber(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

export const DEFAULT_HEADER_TIMEOUT_MS = 60_000
export const DEFAULT_IDLE_TIMEOUT_MS = 300_000
export const DEFAULT_RETRY_AFTER_CAP_MS = 10_000

export function limitsFromEnv() {
  return {
    headerTimeoutMs: envNumber("MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS", DEFAULT_HEADER_TIMEOUT_MS),
    idleTimeoutMs: envNumber("MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS", DEFAULT_IDLE_TIMEOUT_MS),
    retryAfterCapMs: envNumber("MAGPIE_MONKEYCODE_RETRY_AFTER_CAP_MS", DEFAULT_RETRY_AFTER_CAP_MS),
  }
}

/** 解析 Retry-After / Retry-After-Ms 为毫秒；认不出返回 undefined。 */
export function parseRetryAfterMs(headers, now = Date.now()) {
  if (!headers || typeof headers.get !== "function") return undefined
  const msRaw = headers.get("retry-after-ms") ?? headers.get("Retry-After-Ms")
  if (msRaw !== null && msRaw !== undefined && String(msRaw).trim() !== "") {
    const ms = Number(msRaw)
    if (Number.isFinite(ms) && ms >= 0) return Math.ceil(ms)
  }
  const raw = headers.get("retry-after") ?? headers.get("Retry-After")
  if (raw === null || raw === undefined || String(raw).trim() === "") return undefined
  const text = String(raw).trim()
  const seconds = Number(text)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000)
  const at = Date.parse(text)
  if (Number.isFinite(at)) return Math.max(0, at - now)
  return undefined
}

function abortErrorOf(signal) {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error("请求已取消")
  error.name = "AbortError"
  return error
}

/** 可被 signal 打断的等待。 */
export function waitFor(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortErrorOf(signal))
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
  })
}

/**
 * 带响应头超时的 fetch。
 * 超时映射为 504 upstream_timeout；宿主 signal 取消原样抛出 AbortError。
 */
export async function fetchWithHeaderTimeout(fetchImpl, url, init, { headerTimeoutMs = DEFAULT_HEADER_TIMEOUT_MS, signal } = {}) {
  if (signal?.aborted) throw abortErrorOf(signal)
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort(abortErrorOf(signal))
  signal?.addEventListener?.("abort", onAbort, { once: true })
  const timer = headerTimeoutMs > 0
    ? setTimeout(() => {
      timedOut = true
      controller.abort(new Error("header timeout"))
    }, headerTimeoutMs)
    : null
  timer?.unref?.()
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } catch (error) {
    if (timedOut) {
      throw upstreamError(
        `上游 ${Math.max(1, Math.round(headerTimeoutMs / 1000))} 秒内没有返回响应头，已取消（upstream_timeout）`,
        { status: 504, code: "upstream_timeout", retryable: false },
      )
    }
    if (signal?.aborted) throw abortErrorOf(signal)
    throw error
  } finally {
    if (timer) clearTimeout(timer)
    signal?.removeEventListener?.("abort", onAbort)
  }
}

const MODEL_LEVEL = /模型不存在|无权访问|forbidden|no access|model not found|not found/i

function isModelLevel502(response) {
  // 只有能 clone 读正文的 502 才判；读不到就当普通 5xx。
  return response.status === 502
}

/**
 * 输出前重试：只在拿到任何响应体之前重试一次。
 *   · 网络错 → 等 250ms 重试一次；
 *   · 429 → 只有带 Retry-After 且 ≤ 上限才等并重试一次；无头或超上限直接返回；
 *   · 5xx → Retry-After 超上限直接返回，否则等 min(Retry-After, 250ms 默认) 重试一次；
 *   · 502 且正文是模型级（模型不存在 / 无权访问）不重试，直接交给 error-map 翻 404。
 *
 * @returns {Promise<Response>}
 */
export async function fetchWithRetry(doFetch, {
  signal,
  retryAfterCapMs = DEFAULT_RETRY_AFTER_CAP_MS,
  maxRetries = 1,
  sleep = waitFor,
  now = Date.now,
} = {}) {
  let attempt = 0
  for (;;) {
    let response
    try {
      response = await doFetch()
    } catch (error) {
      if (signal?.aborted) throw error
      if (error?.code === "upstream_timeout" || error?.status === 504) throw error
      if (attempt >= maxRetries) {
        const message = redactText(error?.message ?? error)
        throw upstreamError(
          `上游网络请求失败${attempt > 0 ? `（已重试 ${attempt} 次）` : ""}：${message}`,
          { status: 502, code: "upstream_error", retryable: false },
        )
      }
      attempt += 1
      await sleep(250, signal)
      continue
    }

    if (response.status !== 429 && response.status < 500) return response

    if (isModelLevel502(response)) {
      let text = ""
      try {
        text = await response.clone().text()
      } catch {}
      if (MODEL_LEVEL.test(text)) return response
    }

    const retryAfter = parseRetryAfterMs(response.headers, now())
    if (response.status === 429) {
      if (retryAfter === undefined) return response
      if (retryAfter > retryAfterCapMs) return response
    } else if (retryAfter !== undefined && retryAfter > retryAfterCapMs) {
      return response
    }
    if (attempt >= maxRetries) return response

    attempt += 1
    const waitMs = retryAfter !== undefined ? retryAfter : (response.status === 429 ? 0 : 250)
    try {
      await response.body?.cancel?.()
    } catch {}
    if (waitMs > 0) await sleep(waitMs, signal)
  }
}
