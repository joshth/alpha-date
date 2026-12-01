import "./setup"
import { test } from "node:test"
import assert from "node:assert/strict"

// tsx exposes read-only CJS export getters. Give the actions a mutable copy of the auth
// module so node:test can mock it; restore the module cache straight away.
const authPath = require.resolve("@/lib/_stubs/auth")
const originalAuth = require(authPath) as typeof import("@/lib/_stubs/auth")
const auth = { ...originalAuth }
const authModule = require.cache[authPath]!
let actions: typeof import("@/app/lab/actions")
let evalActions: typeof import("@/app/lab/eval/actions")
try {
  authModule.exports = auth
  actions = require("@/app/lab/actions")
  evalActions = require("@/app/lab/eval/actions")
} finally {
  authModule.exports = originalAuth
}

const denials: Record<string, (t: import("node:test").TestContext) => void> = {
  "signed-out callers": (t) => { t.mock.method(auth, "getSessionUser", async () => null) },
  "signed-in non-reviewers": (t) => { t.mock.method(auth, "isReviewer", () => false) },
}

for (const [who, deny] of Object.entries(denials)) {
  test(`reviewer-only lab actions refuse ${who}`, async (t) => {
    deny(t)
    for (const call of [
      () => actions.getAuraDashboardRows(),
      () => actions.getDedupSavings(),
      () => actions.getSemanticEdges(),
      () => actions.getDedupGraph(),
      () => actions.getSafetyActivity("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z"),
      () => evalActions.runEval(),
    ]) await assert.rejects(call, /Reviewer access required/)
    assert.deepEqual(await actions.fitAuraTerm("bussin"), { kind: "blocked", message: "Reviewer access required." })
    assert.deepEqual(await actions.reviewTerm("any", "published"), { success: false, message: "Reviewer access required." })
  })
}

test("reviewers can still use the lab actions", async () => {
  assert.equal(typeof (await actions.getDedupSavings()).estimate.assumption, "string")
  assert.ok(Array.isArray((await actions.getDedupGraph()).rows))
  assert.ok((await evalActions.runEval()).total > 0)
})
