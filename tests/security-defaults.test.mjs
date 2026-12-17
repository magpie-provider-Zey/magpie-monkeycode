// tests/security-defaults.test.mjs —— 自动签到 / 浏览器领取 / 验证码代解默认关闭，MonkeyCode 签到单飞。
process.env.MAGPIE_MONKEYCODE_CACHE_DIR = "C:\\__magpie_test_cache__"
import test from "node:test"
import assert from "node:assert/strict"

import { flagEnabled } from "../src/options.mjs"

const ENV_KEYS = [
  "MAGPIE_MONKEYCODE_AUTO_CHECKIN",
  "MAGPIE_BAIZHI_AUTO_CHECKIN",
  "MAGPIE_BAIZHI_BROWSER_CLAIM",
  "MAGPIE_BAIZHI_CAPTCHA_SOLVE",
]

function withoutEnv(fn) {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
  for (const key of ENV_KEYS) delete process.env[key]
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    })
}

test("flagEnabled：默认 false；env 1/0 优先；选项严格 true 才算开", () => {
  return withoutEnv(() => {
    assert.equal(flagEnabled({}, "monkeycode", "auto_checkin", "MAGPIE_MONKEYCODE_AUTO_CHECKIN"), false)
    assert.equal(flagEnabled({ magpie: { option: () => "true" } }, "monkeycode", "auto_checkin"), false, "非布尔 true 不算")
    assert.equal(flagEnabled({ magpie: { option: (_p, key) => key === "auto_checkin" } }, "monkeycode", "auto_checkin"), true)
    process.env.MAGPIE_MONKEYCODE_AUTO_CHECKIN = "1"
    assert.equal(flagEnabled({}, "monkeycode", "auto_checkin", "MAGPIE_MONKEYCODE_AUTO_CHECKIN"), true)
    process.env.MAGPIE_MONKEYCODE_AUTO_CHECKIN = "0"
    assert.equal(flagEnabled({ magpie: { option: () => true } }, "monkeycode", "auto_checkin", "MAGPIE_MONKEYCODE_AUTO_CHECKIN"), false, "显式 0 压过选项")
  })
})

test("三站 checkin 默认关闭：返回 inactive，零请求、不读登录态", async () => {
  return withoutEnv(async () => {
    const entry = await import("../index.mjs")
    for (const factory of [entry.MonkeyCodeAuthPlugin, entry.MonkeyCodeIntlAuthPlugin, entry.BaizhiAuthPlugin]) {
      const plugin = await factory({ client: {} })
      let authReads = 0
      const original = globalThis.fetch
      let fetches = 0
      globalThis.fetch = async () => { fetches += 1; throw new Error("默认关闭时不许发请求") }
      try {
        const outcome = await plugin.auth.checkin(async () => {
          authReads += 1
          return null
        })
        assert.equal(outcome.outcome, "inactive")
        assert.match(outcome.message, /默认关闭/)
        assert.equal(fetches, 0)
        assert.equal(authReads, 0, "关闭时连 getAuth 都不调用")
      } finally {
        globalThis.fetch = original
      }
    }
  })
})

test("MonkeyCode 签到：选项开启后执行；同账号并发只跑一条链", async () => {
  return withoutEnv(async () => {
    const entry = await import("../index.mjs")
    const ctx = { client: {}, magpie: { option: (_provider, key) => key === "auto_checkin" } }
    const plugin = await entry.MonkeyCodeAuthPlugin(ctx)
    const auth = {
      type: "api",
      key: JSON.stringify({ access_token: "oma_test", signing_secret: "s".repeat(48), session_cookie: "monkeycode_ai_session=abc", user_id: "u1" }),
    }
    let statusCalls = 0
    let transactionCalls = 0
    const original = globalThis.fetch
    globalThis.fetch = async (url) => {
      const href = String(url)
      if (href.includes("/wallet/checkin") && !href.includes("/transaction")) {
        statusCalls += 1
        await new Promise((resolve) => setTimeout(resolve, 25))
        return Response.json({ code: 0, data: { checked_in: true } })
      }
      if (href.includes("/wallet/transaction")) {
        transactionCalls += 1
        return Response.json({ code: 0, data: { transactions: [], page: { has_next_page: false } } })
      }
      throw new Error(`unexpected ${href}`)
    }
    try {
      const getAuth = async () => auth
      const outcomes = await Promise.all([plugin.auth.checkin(getAuth), plugin.auth.checkin(getAuth)])
      assert.equal(outcomes[0].outcome, "done")
      assert.equal(outcomes[1].outcome, "done")
      assert.equal(statusCalls, 1, "同账号并发签到只读一次状态")
      assert.equal(transactionCalls, 1, "同账号并发签到只查一次流水")
    } finally {
      globalThis.fetch = original
    }
  })
})

test("百智云签到：auto_checkin 开启但 auto_browser_claim 未开时只走 HTTP，不碰浏览器", async () => {
  return withoutEnv(async () => {
    const entry = await import("../index.mjs")
    const ctx = { client: {}, magpie: { option: (_provider, key) => key === "auto_checkin" } }
    const plugin = await entry.BaizhiAuthPlugin(ctx)
    const auth = { type: "api", key: JSON.stringify({ access_token: `sk-${"d".repeat(32)}`, session_cookie: "baizhi_session=abc; sl-session=def", user_id: "u1" }) }
    const urls = []
    const original = globalThis.fetch
    const prevDisable = process.env.MAGPIE_PLUGIN_DISABLE_BROWSER
    process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = "1"
    globalThis.fetch = async (url) => {
      const href = String(url)
      urls.push(href)
      if (href.includes("/api/v1/user/wallet/balance")) {
        return Response.json({
          code: 0,
          data: {
            available_credit_cents: 10000,
            temporary_credit_cents: 10000,
            permanent_credit_cents: 0,
            frozen_credit_cents: 0,
            daily_temporary_credit_claimed: true,
          },
        })
      }
      throw new Error(`unexpected ${href}`)
    }
    try {
      const outcome = await plugin.auth.checkin(async () => auth)
      assert.deepEqual(outcome, { outcome: "claimed", message: "今日已领取" })
      assert.equal(urls.some((url) => url.includes("/api/v1/user/wallet/balance")), true)
    } finally {
      globalThis.fetch = original
      if (prevDisable === undefined) delete process.env.MAGPIE_PLUGIN_DISABLE_BROWSER
      else process.env.MAGPIE_PLUGIN_DISABLE_BROWSER = prevDisable
    }
  })
})
