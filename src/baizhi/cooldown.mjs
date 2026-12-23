// 百智云账号级冷却：429 按 Retry-After 冷却，403 风控指数退避（30s 起翻倍，封顶 10 分钟），
// 成功请求清零。冷却期内 loader 本地直接回 429，不打上游 —— 避免风控期越刷越深。
//
// 按凭据身份（API Key 的 SHA-256 前 16 位）隔离，不落盘、不跨账号共享；Map 有上限。

import { createHash } from "node:crypto"

const RISK_BASE_MS = 30_000
const RISK_MAX_MS = 10 * 60_000
const DEFAULT_429_MS = 60_000
const MAX_ENTRIES = 256

/** 凭据 → 冷却 key（不把 Key 明文留在内存 Map 里）。 */
export function cooldownKeyOf(apiKey) {
  const text = typeof apiKey === "string" ? apiKey.trim() : ""
  if (text.length === 0) return ""
  return createHash("sha256").update(text).digest("hex").slice(0, 16)
}

/**
 * @param {{ now?: () => number, maxEntries?: number }} [options]
 */
export function createCooldown({ now = Date.now, maxEntries = MAX_ENTRIES } = {}) {
  /** @type {Map<string, { until: number, reason: string }>} */
  const blocked = new Map()
  /** @type {Map<string, number>} 连续 403 风控次数 */
  const strikes = new Map()

  function sweep() {
    const at = now()
    for (const [key, entry] of blocked) {
      if (entry.until <= at) blocked.delete(key)
    }
    if (blocked.size > maxEntries) {
      const oldest = blocked.keys().next().value
      if (oldest !== undefined) blocked.delete(oldest)
    }
  }

  return {
    /** 剩余冷却毫秒；没有冷却返回 0。 */
    remaining(key) {
      if (!key) return 0
      const entry = blocked.get(key)
      if (entry === undefined) return 0
      const left = entry.until - now()
      if (left <= 0) {
        blocked.delete(key)
        return 0
      }
      return left
    },

    /** 当前冷却原因（调试/测试用）。 */
    reasonOf(key) {
      return blocked.get(key)?.reason ?? ""
    },

    /** 直接冷却 ms 毫秒（429：Retry-After 给了用它，没给用默认 60 秒）。 */
    block(key, ms, reason = "rate_limited") {
      if (!key) return 0
      const wait = Number.isFinite(ms) && ms > 0 ? Math.min(ms, RISK_MAX_MS) : DEFAULT_429_MS
      const until = now() + wait
      const prev = blocked.get(key)
      if (prev === undefined || prev.until < until) blocked.set(key, { until, reason })
      sweep()
      return wait
    },

    /** 403 风控：第 n 次 30s×2^(n-1)，封顶 10 分钟。返回本次冷却毫秒。 */
    noteRisk(key) {
      if (!key) return 0
      const n = Math.min((strikes.get(key) ?? 0) + 1, 8)
      strikes.set(key, n)
      const wait = Math.min(RISK_BASE_MS * 2 ** (n - 1), RISK_MAX_MS)
      const until = now() + wait
      blocked.set(key, { until, reason: "risk" })
      sweep()
      return wait
    },

    /** 请求成功/拿到非风控响应：清掉风控连击（不主动解除已设的冷却）。 */
    clear(key) {
      if (!key) return
      strikes.delete(key)
    },

    /** 测试用：清空全部状态。 */
    reset() {
      blocked.clear()
      strikes.clear()
    },

    get size() {
      return blocked.size
    },
  }
}
