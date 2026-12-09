import assert from "node:assert/strict"
import test from "node:test"
import { cloudAvailability, cloudMenuItems, deleteEnvironment, environmentState, workspaceDeviceList } from "../src/lib/workspace-cloud.ts"

const grant = { token: "test-grant", expiresAt: Number.MAX_SAFE_INTEGER, canManageEnvironments: true }
const env = {
  id: "b4eb664c-a12e-4007-805a-f1d56cc15160", name: "验收云电脑", machine_id: null,
  desired: "running", phase: "running", generation: 3, observed_generation: 3, connectable: false,
}
function receipt(before) {
  const generation = before.generation + 1
  return { environment: { ...before, desired: "deleted", generation },
    operation: { id: "delete-op", environment_id: before.id, kind: "lifecycle", desired: "deleted", generation, status: "pending" } }
}

test("删除只修改当前账号确认的实例；受理回执显示删除中，不提前移除或允许连接", async t => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init]); return Response.json(receipt(env), { status: 202 })
  })
  const updated = await deleteEnvironment(grant, env, { ...env })
  assert.equal(calls.length, 1)
  const [[url, init]] = calls
  assert.equal(url, "/api/v1/environments/" + env.id)
  assert.equal(init.method, "DELETE"); assert.equal(init.credentials, "omit"); assert.equal(init.redirect, "error")
  assert.equal(init.headers.Authorization, "Bearer test-grant"); assert.equal(init.headers["Content-Type"], "application/json")
  const { generation, request_key } = JSON.parse(init.body)
  assert.equal(generation, env.generation); assert.ok(request_key)
  assert.equal(environmentState(updated), "deleting")
  assert.equal(cloudAvailability(updated).canConnect, false)
  assert.deepEqual(workspaceDeviceList([], [updated]).rows.map(x => x.status), ["deleting"])
  assert.deepEqual(workspaceDeviceList([], [{ ...updated, observed_generation: updated.generation, phase: "deleted" }]).rows, [])
})

test("权限缺失、确认目标变化、已在删除或已删除时不会发送请求", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("不应发送请求") })
  for (const current of [null, { ...grant, canManageEnvironments: false }, { ...grant, canManageEnvironments: undefined }, { ...grant, expiresAt: 1 }]) {
    await assert.rejects(deleteEnvironment(current, env, env), /授权/)
  }
  assert.equal(cloudMenuItems(env, true, false).find(item => item.action === "delete").disabled, true)
  for (const latest of [undefined, { ...env, id: "other" }, { ...env, name: "另一名称" }, { ...env, generation: 4 }, { ...env, desired: "stopped" }]) {
    await assert.rejects(deleteEnvironment(grant, env, latest), /状态/)
  }
  for (const fields of [{ desired: "deleted" }, { desired: "deleted", phase: "deleted" },
    { desired: "deleted", phase: "failed", observed_generation: 2 }, { generation: 0 }, { id: ".." }]) {
    const target = { ...env, ...fields }
    await assert.rejects(deleteEnvironment(grant, target, target), /状态/)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test("回执丢失不自动重发，主动重试复用原键；已确认清理失败后的新操作才用新代次和键", async t => {
  const failed = { ...env, desired: "deleted", phase: "failed", generation: 4, observed_generation: 4 }
  const bodies = []
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body); bodies.push(body)
    if (bodies.length === 1) throw new TypeError("offline")
    if (bodies.length === 2) return Response.json({ error: { code: "generation_conflict" } }, { status: 409 })
    return Response.json(receipt(failed), { status: 202 })
  })
  await assert.rejects(deleteEnvironment(grant, env, env), TypeError); assert.equal(bodies.length, 1)
  await assert.rejects(deleteEnvironment(grant, env, env), { code: "generation_conflict" }); assert.deepEqual(bodies[1], bodies[0])
  assert.equal(environmentState(await deleteEnvironment(grant, failed, failed)), "deleting")
  assert.equal(bodies[2].generation, 4); assert.notEqual(bodies[2].request_key, bodies[0].request_key)
})

test("错实例、错动作、错代次或缺少操作记录的成功响应都不算删除回执", async t => {
  let change
  t.mock.method(globalThis, "fetch", () => { const r = receipt(env); change(r); return Response.json(r, { status: 202 }) })
  for (change of [r => { r.environment.id = "other" }, r => { r.environment.desired = "stopped" },
    r => { r.environment.generation-- }, r => { r.environment.observed_generation = 8 }, r => { r.operation = null },
    r => { r.operation.environment_id = "other" }, r => { r.operation.desired = "running" },
    r => { r.operation.kind = "runtime_upgrade" }, r => { r.operation.generation++ }]) {
    await assert.rejects(deleteEnvironment(grant, env, env), /回执/)
  }
})
