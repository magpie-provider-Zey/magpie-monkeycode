// tests/baizhi-redo.test.mjs —— 2026-12-24 百智云按重做标准改动的语义锁。
//
// 覆盖：22 条精选表与 30 条 legacy 的结构、远端目录默认过滤与 show-all 逃生口、
// 账号卡片五个窗口（档位 / 每日积分三态 / 可用 / 充值 / 今日消耗进度条与透支回退）、
// 账号级冷却（429 Retry-After、403 风控退避、本地拦截不打上游）、目录 last-good 兜底。
process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = "1"

import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { BAIZHI, BAIZHI_KEEP_MODELS, BAIZHI_LEGACY_MODELS } from "../src/baizhi/site.mjs"
import { makeBaizhiPlugin, _internal } from "../src/baizhi/runtime.mjs"
import { cooldownKeyOf, createCooldown } from "../src/baizhi/cooldown.mjs"
import { baizhiCatalogPath, readRemoteCatalog, writeRemoteCatalog } from "../src/baizhi/catalog.mjs"

const KEY = "sk-" + "a".repeat(64)
const NOW = Date.parse("2026-12-24T04:00:00Z")

async function withCacheDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "magpie-baizhi-redo-"))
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

async function withEnv(name, value, fn) {
  const prev = process.env[name]
  process.env[name] = value
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env[name]
    else process.env[name] = prev
  }
}

const alnum = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")

test("百智云精选表：22 条对外 + 30 条 legacy；命名含公开 id 字母数字、上下文与 K 徽章按规则", () => {
  assert.equal(BAIZHI_KEEP_MODELS.length, 22)
  assert.equal(BAIZHI_LEGACY_MODELS.length, 30)
  const ids = new Set()
  for (const model of [...BAIZHI_KEEP_MODELS, ...BAIZHI_LEGACY_MODELS]) {
    assert.equal(ids.has(model.id), false, `公开 id 重复：${model.id}`)
    ids.add(model.id)
    assert.equal(model.id.includes("/"), false, `${model.id} 不得带斜杠`)
  }

  const models = _internal.staticModels(BAIZHI)
  assert.equal(Object.keys(models).length, 22, "静态表只列精选模型")
  for (const [id, entry] of Object.entries(models)) {
    assert.equal(entry.id, id)
    assert.ok(alnum(entry.name).includes(alnum(id)), `${id} 显示名 ${entry.name} 必须含公开 id 字母数字`)
    assert.equal(/[/\\]/.test(entry.name), false, `${id} 显示名不得含斜杠`)
    assert.equal(entry.name.includes(id), false, `${id} 显示名不得原样露出公开 id`)
    const context = entry.limit?.context
    assert.ok(context > 0, `${id} 精选表必须带上下文`)
    if (context >= 1_000_000) {
      assert.equal(context, 1_000_000, `${id} 满 1M 统一 1,000,000`)
      assert.equal(entry.tag, undefined, `${id} 满 1M 不写 K tag`)
    } else {
      assert.equal(entry.tag, `${Math.round(context / 1000)}K`, `${id} 不满 1M 写明确 K tag`)
    }
  }
  for (const legacy of BAIZHI_LEGACY_MODELS) {
    assert.equal(models[legacy.id], undefined, `${legacy.id} 属 legacy，不进列表`)
  }

  // 图片能力只给有实测的：vision-exp（精选）与 1017（legacy）。
  const imageKeep = BAIZHI_KEEP_MODELS.filter((model) => model.image === true).map((model) => model.id)
  assert.deepEqual(imageKeep, ["deepseek-v4-flash-vision-exp"])
  assert.deepEqual(models["deepseek-v4-flash-vision-exp"].modalities.input, ["text", "image"])
  assert.equal(models["deepseek-v4.1-flash-1214"].capabilities.input.image, false, "1214 没有视觉直证，不标")
  assert.equal(BAIZHI_LEGACY_MODELS.find((model) => model.id === "deepseek-v4.1-flash-1017").image, true)
})

test("百智云远端目录：默认只列精选；更老 / 未知 / 内部不列，show-all 才全量（仍排除嵌入类）", async () => {
  await withCacheDir(async () => {
    const key = "sk-" + "1".repeat(64)
    writeRemoteCatalog(key, [
      { id: "deepseek-v4-pro", name: "deepseek-v4-pro" },
      { id: "deepseek-v4-flash", name: "deepseek-v4-flash" },
      { id: "glm-5", name: "glm-5" },
      { id: "vendor/new-model", name: "vendor/new-model" },
      { id: "bzmxaa", name: "bzmxaa" },
      { id: "embed-3", name: "embed-3" },
    ])
    const plugin = await makeBaizhiPlugin(BAIZHI)({ client: {} })
    const auth = { type: "api", key }
    const normal = await plugin.provider.models({ models: {} }, { auth })
    assert.deepEqual(
      Object.keys(normal).sort(),
      ["deepseek-v4-pro", "deepseek-v4.1-flash-1214"],
      "默认只列远端仍下发且属于精选表的模型",
    )
    assert.equal(normal["deepseek-v4-pro"].name, "DeepSeek V4 Pro", "已知表显示名优先于等于 raw id 的远端名")
    assert.equal(normal["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4-flash")

    await withEnv("MAGPIE_BAIZHI_SHOW_ALL", "1", async () => {
      const all = await plugin.provider.models({ models: {} }, { auth })
      assert.deepEqual(Object.keys(all).sort(), [
        "bzmxaa",
        "deepseek-v4-pro",
        "deepseek-v4.1-flash-1214",
        "glm-5",
        "vendor-new-model",
      ])
      assert.equal(all["embed-3"], undefined, "嵌入类永远不列")
      for (const [id, entry] of Object.entries(all)) {
        assert.ok(alnum(entry.name).includes(alnum(id)), `${id} 显示名 ${entry.name} 要含公开 id`)
        assert.equal(/[/\\]/.test(entry.name), false, `${id} 显示名不得含斜杠`)
      }
    })
  })
})

function cardFetch({ wallet, items = [] }) {
  return async (url) => {
    const target = String(url)
    if (target.endsWith(BAIZHI.walletBalancePath)) return Response.json({ code: 0, data: wallet })
    if (target.includes(BAIZHI.walletUsagePath)) return Response.json({ code: 0, data: { items } })
    throw new Error(`unexpected ${target}`)
  }
}

const walletData = ({
  availableCents = 0,
  temporaryCents = 0,
  permanentCents = 0,
  dailyClaimed = false,
} = {}) => ({
  available_credit_cents: availableCents,
  temporary_credit_cents: temporaryCents,
  permanent_credit_cents: permanentCents,
  frozen_credit_cents: 0,
  daily_temporary_credit_claimed: dailyClaimed,
})

const cardCredential = (key = KEY) => ({ access_token: key, session_cookie: "sess" })

function localDateString(ms) {
  const date = new Date(ms)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

test("百智云卡片：每日积分未领取 / 已领用完 / 已领有余额 三态都在，档位行放最前", async () => {
  await withCacheDir(async () => {
    const unclaimed = await _internal.readUsage(BAIZHI, cardCredential(), cardFetch({
      wallet: walletData({ availableCents: 1000, dailyClaimed: false }),
    }), { now: NOW })
    assert.equal(unclaimed.error, undefined)
    assert.deepEqual(unclaimed.windows.map((w) => w.name), ["当前档位", "每日积分", "可用积分", "今日消耗"])
    assert.equal(unclaimed.windows[0].name, "当前档位")
    assert.equal(unclaimed.windows[0].textOnly, true)
    assert.equal(unclaimed.windows[0].display, "百智云（按量计费） · 22 条可用（内置表）")
    const unclaimedDaily = unclaimed.windows.find((w) => w.name === "每日积分")
    assert.equal(unclaimedDaily.textOnly, true)
    assert.equal(unclaimedDaily.balance, undefined, "未领取不编余额")
    assert.match(unclaimedDaily.display, /平台未发放/)

    const claimed = await _internal.readUsage(BAIZHI, cardCredential(), cardFetch({
      wallet: walletData({ availableCents: 250, temporaryCents: 250, dailyClaimed: true }),
    }), { now: NOW })
    const claimedDaily = claimed.windows.find((w) => w.name === "每日积分")
    assert.equal(claimedDaily.balance, 2.5)
    assert.equal(claimedDaily.runsOut, 2.5)
    assert.equal(claimedDaily.runsOutAt, "2026-12-24T16:00:00.000Z", "每日积分北京时间 0 点过期")
    assert.equal(claimed.windows.some((w) => w.name === "充值积分"), false, "充值积分为 0 时不占一行")

    const usedUp = await _internal.readUsage(BAIZHI, cardCredential(), cardFetch({
      wallet: walletData({ availableCents: 0, temporaryCents: 0, dailyClaimed: true }),
    }), { now: NOW })
    const usedUpDaily = usedUp.windows.find((w) => w.name === "每日积分")
    assert.equal(usedUpDaily.textOnly, true)
    assert.match(usedUpDaily.display, /已领取 · 今日余额已用完/)
  })
})

test("百智云卡片：今日消耗进度条（分母 = 可用 + 今日已扣），透支退回纯文字，流水失败不连累卡片", async () => {
  await withCacheDir(async () => {
    const today = localDateString(NOW)
    const progress = await _internal.readUsage(BAIZHI, cardCredential(), cardFetch({
      wallet: walletData({ availableCents: 9250, dailyClaimed: true }),
      items: [{ period: today, call_count: 3, credit: 7.5 }],
    }), { now: NOW })
    assert.equal(progress.error, undefined)
    const todayWindow = progress.windows.find((w) => w.name === "今日消耗")
    assert.ok(todayWindow)
    assert.equal(todayWindow.textOnly, undefined, "有占比的窗口不能带 textOnly")
    assert.equal(todayWindow.aside, true, "今日消耗只上卡片画进度条，路由不读")
    assert.equal(todayWindow.amount, 7.5, "已用 = 今日已扣积分")
    assert.equal(todayWindow.limit, 100, "分母 = 可用 92.5 + 今日已扣 7.5")
    assert.equal(todayWindow.unit, "积分")
    assert.equal(todayWindow.used, 7.5, "used 由 amount/limit 自动算")
    assert.equal(todayWindow.balance, undefined, "数量型不是钱包型")
    assert.equal(progress.windows.at(-1).name, "今日消耗")

    const overdrawn = await _internal.readUsage(BAIZHI, cardCredential(), cardFetch({
      wallet: walletData({ availableCents: 0, dailyClaimed: true }),
      items: [{ period: today, call_count: 2, credit: 3 }],
    }), { now: NOW })
    assert.equal(overdrawn.error, undefined, "透支不能让整张卡片报错")
    const fallback = overdrawn.windows.find((w) => w.name === "今日消耗")
    assert.equal(fallback.textOnly, true, "余额 ≤ 0 没有合法分母就退回纯文字")
    assert.equal(fallback.aside, undefined)
    assert.equal(fallback.display, "3 积分 / 2 次调用")

    const unused = await _internal.readUsage(BAIZHI, cardCredential(), cardFetch({
      wallet: walletData({ availableCents: 0, dailyClaimed: true }),
      items: [],
    }), { now: NOW })
    assert.equal(unused.windows.find((w) => w.name === "今日消耗").display, "今日未扣积分")

    const usageFailed = await _internal.readUsage(BAIZHI, cardCredential(), async (url) => {
      const target = String(url)
      if (target.includes(BAIZHI.walletUsagePath)) return new Response("boom", { status: 500 })
      if (target.endsWith(BAIZHI.walletBalancePath)) {
        return Response.json({ code: 0, data: walletData({ availableCents: 1000 }) })
      }
      throw new Error(`unexpected ${target}`)
    }, { now: NOW })
    assert.equal(usageFailed.error, undefined, "流水失败不能让卡片报错")
    assert.deepEqual(usageFailed.windows.map((w) => w.name), ["当前档位", "每日积分", "可用积分"])
  })
})

test("百智云卡片：档位行的可用条数按远端目录过滤后的精选条数算", async () => {
  await withCacheDir(async () => {
    const key = "sk-" + "f".repeat(64)
    writeRemoteCatalog(key, [
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
      { id: "glm-5", name: "GLM-5" },
      { id: "unknown-x", name: "Unknown X" },
      { id: "embed-1", name: "Embed 1" },
    ])
    const usage = await _internal.readUsage(BAIZHI, cardCredential(key), cardFetch({
      wallet: walletData({ availableCents: 1000, dailyClaimed: true }),
    }), { now: NOW })
    assert.equal(usage.windows[0].display, "百智云（按量计费） · 1 条可用（目录 4 条，其余为更老同系列 / 未精选）")
  })
})

test("百智云冷却：429 按给定时长、403 风控 30 秒翻倍封顶 10 分钟、成功清零连击、按 key 隔离", () => {
  let t = 1_000_000
  const cd = createCooldown({ now: () => t })
  const keyOf = cooldownKeyOf(KEY)
  assert.equal(keyOf.length, 16)
  assert.equal(keyOf.includes("sk-"), false, "冷却 key 不存明文 API Key")
  assert.equal(cooldownKeyOf(KEY), keyOf)
  assert.notEqual(cooldownKeyOf("sk-" + "b".repeat(64)), keyOf)

  assert.equal(cd.block("k1", 45_000, "rate_limited"), 45_000)
  assert.equal(cd.remaining("k1"), 45_000)
  assert.equal(cd.reasonOf("k1"), "rate_limited")
  assert.equal(cd.remaining("k2"), 0, "按 key 隔离")
  t += 45_001
  assert.equal(cd.remaining("k1"), 0, "到期自动解除")

  assert.equal(cd.noteRisk("k1"), 30_000)
  assert.equal(cd.noteRisk("k1"), 60_000)
  assert.equal(cd.noteRisk("k1"), 120_000)
  for (let i = 0; i < 10; i += 1) cd.noteRisk("k1")
  t += 10 * 60_000 + 1
  assert.equal(cd.remaining("k1"), 0)
  assert.equal(cd.noteRisk("k1"), 10 * 60_000, "封顶 10 分钟")
  cd.clear("k1")
  assert.equal(cd.noteRisk("k1"), 30_000, "clear 清连击，下次风控从 30 秒重新开始")
  assert.equal(cd.block("", 1000), 0, "空 key 不设冷却")
})

test("百智云 loader 冷却：429 后本地直接回 429 不打上游；403 风控退避且 kept", async () => {
  await withCacheDir(async () => {
    const original = globalThis.fetch
    try {
      // 429：Retry-After=30s 超过重试上限 ⇒ 一次上游调用，随后本地拦截。
      const key429 = "sk-" + "e".repeat(64)
      writeRemoteCatalog(key429, [{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" }])
      const plugin429 = await makeBaizhiPlugin(BAIZHI)({ client: {} })
      const loader429 = await plugin429.auth.loader(async () => ({ type: "api", key: key429 }))
      let calls429 = 0
      globalThis.fetch = async (url) => {
        const target = String(url)
        assert.ok(target.endsWith("/messages"), `unexpected ${target}`)
        calls429 += 1
        return new Response('{"error":"rate limited"}', {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "30" },
        })
      }
      const request = (loader) => loader.fetch(`${loader.baseURL}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4-pro", messages: [], max_tokens: 8 }),
      })
      const first = await request(loader429)
      assert.equal(first.status, 429)
      assert.equal((await first.json()).error.code, "rate_limited")
      assert.equal(calls429, 1)
      const second = await request(loader429)
      assert.equal(second.status, 429)
      const secondBody = await second.json()
      assert.equal(secondBody.error.code, "rate_limited")
      assert.match(secondBody.error.message, /冷却中/)
      assert.match(second.headers.get("retry-after") ?? "", /^\d+$/)
      assert.equal(calls429, 1, "冷却期内本地直接拒绝，不再打上游")

      // 403 + TM.* 网关繁忙：按风控 kept，不判登录失效；下一次本地 429 退避。
      const key403 = "sk-" + "7".repeat(64)
      writeRemoteCatalog(key403, [{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" }])
      const plugin403 = await makeBaizhiPlugin(BAIZHI)({ client: {} })
      const loader403 = await plugin403.auth.loader(async () => ({ type: "api", key: key403 }))
      let calls403 = 0
      globalThis.fetch = async (url) => {
        const target = String(url)
        assert.ok(target.endsWith("/messages"), `unexpected ${target}`)
        calls403 += 1
        return new Response('{"error_code":"TM.00000001","error_msg":"网络繁忙，请稍后重试"}', {
          status: 403,
          headers: { "content-type": "application/json" },
        })
      }
      const forbidden = await request(loader403)
      assert.equal(forbidden.status, 403)
      assert.equal(forbidden.headers.get("X-Magpie-Sign-In"), "kept", "网关繁忙不是登录失效")
      const forbiddenBody = await forbidden.json()
      assert.equal(forbiddenBody.error.code, "upstream_error")
      assert.match(forbiddenBody.error.message, /网关繁忙或风控拦截/)
      assert.equal(calls403, 1)
      const cooled = await request(loader403)
      assert.equal(cooled.status, 429)
      assert.match((await cooled.json()).error.message, /刚被风控拦截/)
      assert.equal(calls403, 1, "风控退避期内本地直接拒绝，不再打上游")
    } finally {
      globalThis.fetch = original
    }
  })
})

test("百智云目录缓存：主文件损坏时从 last-good 副本读出上一份好目录", async () => {
  await withCacheDir(async () => {
    const key = "sk-" + "2".repeat(64)
    writeRemoteCatalog(key, [{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" }])
    assert.deepEqual(readRemoteCatalog(key).map((model) => model.id), ["deepseek-v4-pro"])
    writeFileSync(baizhiCatalogPath(key), "{ corrupt half-written", "utf8")
    assert.deepEqual(
      readRemoteCatalog(key).map((model) => model.id),
      ["deepseek-v4-pro"],
      "主文件坏掉仍能读 last-good 副本",
    )
  })
})
