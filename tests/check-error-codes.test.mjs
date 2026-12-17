// tests/check-error-codes.test.mjs —— 门禁必须真红真绿：0 个 errorResponse / loader 裸 throw / 404 缺 code 都判失败。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { scanErrorCodes } from "../scripts/check-error-codes.mjs"

const ALL_CODES = [
  "sign_in_required", "session_expired", "audit_blocked", "invalid_request",
  "model_not_found", "concurrency_conflict", "rate_limited", "upstream_unavailable",
  "upstream_timeout", "upstream_error", "internal_error", "not_implemented",
]

async function withFixture(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), "magpie-ec-"))
  try {
    for (const [rel, text] of Object.entries(files)) {
      const file = join(dir, rel)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, text, "utf8")
    }
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const goodTests = `// mentions: ${ALL_CODES.join(" ")}\n`

test("R1：0 个 errorResponse 不再恒过", async () => {
  await withFixture({
    "index.mjs": "export const x = 1\n",
    "src/a.mjs": "export function f() { return 1 }\n",
    "tests/a.test.mjs": goodTests,
  }, (dir) => {
    const rows = scanErrorCodes(dir)
    assert.equal(rows.some((row) => row.rule === "R1" && !row.ok), true, "没有 errorResponse 必须报 R1 失败")
  })
})

test("R3：loader 路径裸 throw new Error 判失败；用 upstreamError 就通过", async () => {
  await withFixture({
    "src/runtime.mjs": `
      export async function loader() {
        return {
          async fetch() {
            throw new Error("裸 throw")
          },
        }
      }
    `,
    "tests/a.test.mjs": goodTests,
  }, (dir) => {
    const rows = scanErrorCodes(dir)
    assert.equal(rows.some((row) => row.rule === "R3" && !row.ok), true)
  })

  await withFixture({
    "src/runtime.mjs": `
      export function errorResponse(status, code, message) { return new Response("{}", { status }) }
      export async function loader() {
        return {
          async fetch() {
            return errorResponse(502, "upstream_error", "上游失败")
          },
        }
      }
    `,
    "tests/a.test.mjs": goodTests,
  }, (dir) => {
    const rows = scanErrorCodes(dir)
    assert.equal(rows.some((row) => !row.ok), false, JSON.stringify(rows.filter((row) => !row.ok)))
  })
})

test("R1：new Response 返回 404 / 401 却缺 code 判失败", async () => {
  await withFixture({
    "src/a.mjs": "export const f = () => new Response('gone', { status: 404, headers: { 'content-type': 'application/json' } })\n",
    "tests/a.test.mjs": goodTests,
  }, (dir) => {
    const rows = scanErrorCodes(dir)
    assert.equal(rows.some((row) => row.rule === "R1" && !row.ok && /404/.test(row.message)), true)
  })
  await withFixture({
    "src/a.mjs": "export const f = () => new Response('no', { status: 401 })\n",
    "tests/a.test.mjs": goodTests,
  }, (dir) => {
    const rows = scanErrorCodes(dir)
    assert.equal(rows.some((row) => row.rule === "R1" && !row.ok && /401/.test(row.message)), true)
  })
})

test("R9：词表里的 code 没有任何测试提到判失败", async () => {
  await withFixture({
    "src/a.mjs": "export function errorResponse(status, code, message) { return new Response('{}', { status }) }\nexport const f = () => errorResponse(502, 'upstream_error', 'x')\n",
    "tests/a.test.mjs": "// only upstream_error\n",
  }, (dir) => {
    const rows = scanErrorCodes(dir)
    assert.equal(rows.some((row) => row.rule === "R9" && !row.ok), true)
  })
})

test("当前插件源码通过全部错误码规则", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..")
  const rows = scanErrorCodes(root)
  const bad = rows.filter((row) => !row.ok)
  assert.deepEqual(bad, [], JSON.stringify(bad, null, 2))
})
