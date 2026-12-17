// tests/model-limits.test.mjs —— 上下文归一（满 1M 写 1,000,000）与模型 tag（<1M 写 K 值、合并已有 tag、≤16 字）。
import test from "node:test"
import assert from "node:assert/strict"

import {
  ONE_MILLION,
  TAG_MAX_LENGTH,
  contextTagOf,
  mergeModelTag,
  modelTagFor,
  normalizeContext,
} from "../src/model-limits.mjs"

test("normalizeContext：>=1,000,000 统一为 1,000,000；<1M 保留原值；未知为 0", () => {
  assert.equal(ONE_MILLION, 1_000_000)
  assert.equal(normalizeContext(1_000_000), 1_000_000)
  assert.equal(normalizeContext(1_048_576), 1_000_000, "1,048,576 会让前端显示 1.0M，必须收成 1M")
  assert.equal(normalizeContext(2_000_000), 1_000_000)
  assert.equal(normalizeContext(259_000), 259_000)
  assert.equal(normalizeContext(200_000), 200_000)
  assert.equal(normalizeContext(0), 0)
  assert.equal(normalizeContext(undefined), 0)
  assert.equal(normalizeContext(-5), 0)
  assert.equal(normalizeContext("abc"), 0)
})

test("contextTagOf：只给 0 < context < 1M 生成 K 值；>=1M 与未知不写", () => {
  assert.equal(contextTagOf(259_000), "259K")
  assert.equal(contextTagOf(400_000), "400K")
  assert.equal(contextTagOf(116_000), "116K")
  assert.equal(contextTagOf(40_000), "40K")
  assert.equal(contextTagOf(200_000), "200K")
  assert.equal(contextTagOf(1_048_576), "", ">=1M 由前端画 1M 徽章，不写 K tag")
  assert.equal(contextTagOf(1_000_000), "")
  assert.equal(contextTagOf(0), "")
  assert.equal(contextTagOf(undefined), "")
})

test("mergeModelTag / modelTagFor：无原 tag 只写 K；有原 tag 合并成 `K值 · 原tag` 且不超过 16 字", () => {
  assert.equal(modelTagFor(200_000, undefined), "200K")
  assert.equal(modelTagFor(200_000, ""), "200K")
  assert.equal(modelTagFor(200_000, "原tag"), "200K · 原tag")
  assert.equal(modelTagFor(1_000_000, "原tag"), "原tag", ">=1M 不写上下文 tag，但保留原 tag")
  assert.equal(modelTagFor(1_048_576, undefined), "", ">=1M 不写上下文 tag")
  assert.equal(modelTagFor(0, "原tag"), "原tag", "未知窗口不写上下文 tag")
  assert.equal(modelTagFor(0, undefined), "")

  // 合并结果永远不超过 16 字；上下文值优先保留。
  const long = "一个很长很长很长的原标签文字"
  const merged = mergeModelTag(long, "259K")
  assert.ok([...merged].length <= TAG_MAX_LENGTH, `合并后 ${[...merged].length} 字，超过 16`)
  assert.ok(merged.startsWith("259K"), "上下文 K 值优先保住")
  assert.ok(merged.includes(" · "), "合并形式保留分隔")
  // 恰好 16 字不截断（"200K" 4 + " · " 3 + 9 = 16）。
  assert.equal(mergeModelTag("ABCDEFGHI", "200K"), "200K · ABCDEFGHI")
  assert.equal([..."200K · ABCDEFGHI"].length, TAG_MAX_LENGTH)
  assert.equal(mergeModelTag("ABCDEFGHIJ", "200K"), "200K · ABCDEFGHI", "17 字时截断原 tag")
})
