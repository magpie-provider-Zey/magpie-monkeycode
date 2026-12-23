// 百智云远端模型目录的本地缓存。
//
// 为什么需要它：百智云有远端目录 `GET /api/anthropic/v1/models`，它才是**这个 Key
// 真实可用**的模型集合（按账号 / 套餐 / 权限下发）。但 magpie 在登录刚完成时就会调
// `provider.models`，那里绝不能发网络请求（否则会变成「已登录但列不出模型」）。
//
// 所以：远端目录在后台拉取并落到本地缓存（按 API Key 哈希隔离），provider.models /
// config 钩子只读缓存；缓存缺失 / 失败 / 空 ⇒ 调用方回退静态表。

import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { fetchRemoteModels } from "./credits.mjs"
import { baizhiDisplayName, knownBaizhiModel } from "./site.mjs"

/** 远端目录缓存多久算过期（毫秒）。 */
export const BAIZHI_CATALOG_TTL_MS = 6 * 60 * 60 * 1000

function cacheDir() {
  return process.env.MAGPIE_MONKEYCODE_CACHE_DIR ?? join(homedir(), ".cache", "magpie")
}

function keyTag(apiKey) {
  return createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 12)
}

/** 某个 API Key 的目录缓存文件路径（只存哈希，不把 Key 写进文件名）。 */
export function baizhiCatalogPath(apiKey) {
  return join(cacheDir(), `baizhi-models-__${keyTag(apiKey)}.json`)
}

/** last-good 副本：主文件坏掉 / 半截时仍能读出上一份好目录。 */
export function baizhiLastGoodPath(apiKey) {
  return `${baizhiCatalogPath(apiKey)}.last-good.json`
}

function parseCatalogFile(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (!Array.isArray(parsed?.models) || parsed.models.length === 0) return undefined
    const models = parsed.models
      .filter((model) => model !== null && typeof model === "object" && typeof model.id === "string" && model.id.trim().length > 0)
      .map((model) => {
        const id = model.id.trim()
        const candidate = typeof model.name === "string" ? model.name.trim() : ""
        return { id, name: baizhiDisplayName(id, candidate, knownBaizhiModel(id)?.name) }
      })
    return models.length > 0 ? models : undefined
  } catch {
    return undefined
  }
}

/**
 * 读缓存（只读文件，不发网络）。没有 / 损坏 / 空返回 undefined。
 * 主文件读不出时退回 last-good 副本；过期时仍返回旧值（调用方会触发后台刷新，
 * 刷新失败也能继续用上一份）。
 */
export function readRemoteCatalog(apiKey) {
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) return undefined
  return parseCatalogFile(baizhiCatalogPath(apiKey)) ?? parseCatalogFile(baizhiLastGoodPath(apiKey))
}

/** 缓存是否过期 / 不存在（用于决定要不要后台刷新）。 */
export function isRemoteCatalogStale(apiKey, now = Date.now()) {
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) return false
  try {
    const parsed = JSON.parse(readFileSync(baizhiCatalogPath(apiKey), "utf8"))
    if (!Array.isArray(parsed?.models) || parsed.models.length === 0) return true
    return now - (Number(parsed.fetchedAt) || 0) > BAIZHI_CATALOG_TTL_MS
  } catch {
    return true
  }
}

/** 写缓存（原子写）。 */
export function writeRemoteCatalog(apiKey, models, fetchedAt = Date.now()) {
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) return false
  if (!Array.isArray(models) || models.length === 0) return false
  try {
    const file = baizhiCatalogPath(apiKey)
    mkdirSync(join(file, ".."), { recursive: true })
    const text = `${JSON.stringify({ fetchedAt, models }, null, 2)}\n`
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, text)
    renameSync(tmp, file)
    // last-good 是一份同样原子写的副本：主文件损坏 / 半截时仍能读出上一份好目录。
    const goodTmp = `${file}.good.${process.pid}.${Date.now()}.tmp`
    writeFileSync(goodTmp, text)
    renameSync(goodTmp, baizhiLastGoodPath(apiKey))
    return true
  } catch {
    return false
  }
}

const inflight = new Map()

/** 给异步调用加总时长上限：即使注入的 fetchImpl 忽略 AbortSignal 也能按时返回失败。 */
function withTimeout(promise, timeoutMs) {
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) return promise
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("百智云：模型目录刷新超时")), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer)
  })
}

/**
 * 后台拉一次远端目录并写缓存；永不抛错。同 Key 并发只跑一轮。
 *
 * @returns {Promise<boolean>}
 */
export function refreshRemoteCatalog(apiKey, site, { fetchImpl = fetch, timeoutMs = 10_000, now = Date.now } = {}) {
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) return Promise.resolve(false)
  const key = keyTag(apiKey)
  const existing = inflight.get(key)
  if (existing !== undefined) return existing
  let task = Promise.resolve().then(async () => {
    try {
      const models = await withTimeout(fetchRemoteModels(apiKey, site, { fetchImpl, timeoutMs }), timeoutMs)
      return writeRemoteCatalog(apiKey, models, now())
    } catch {
      return false
    }
  })
  task = task.finally(() => {
    if (inflight.get(key) === task) inflight.delete(key)
  })
  inflight.set(key, task)
  return task
}

/** 测试用：清掉 in-flight 表。 */
export function _resetInflight() {
  inflight.clear()
}
