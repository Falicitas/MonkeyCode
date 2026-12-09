import assert from "node:assert/strict"
import test from "node:test"
import { changeSkillShare, readSkillShares } from "../src/lib/workspace-skill-sharing.ts"

test("仅提交确认的技能及接收对象，未确定的回执不算分享成功", async t => {
  const id = "12345678-abcd-4321-9876-123456789abc", target = { id: "22345678-abcd-4321-9876-123456789abc", name: "项目组", type: "group" }
  let state = "pending", method = "POST"
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/v1/resources/shares"); assert.equal(init.method, method)
    assert.deepEqual(JSON.parse(init.body), { resources: [{ type: "skill", id }], group_ids: [target.id] })
    if (method === "DELETE") return new Response(null, { status: 204 })
    return Response.json({ results: [{ resource_type: "skill", resource_id: id, subject_type: "group", subject_id: target.id, status: state }] }, { status: state === "pending" ? 202 : 200 })
  })
  assert.match(await changeSkillShare("unit", id, target, false), /尚未生效/)
  state = "effective"; assert.match(await changeSkillShare("unit", id, target, false), /已生效/)
  state = "denied"; assert.match(await changeSkillShare("unit", id, target, false), /不允许/)
  state = "other"; await assert.rejects(changeSkillShare("unit", id, target, false), /未确认/)
  method = "DELETE"; assert.match(await changeSkillShare("unit", id, target, true), /已撤销/)
})

test("不把历史申请记录当成当前有效授权", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ grants: [], pending_shares: [], requests: [{ status: "approved" }] }))
  assert.deepEqual((await readSkillShares("unit", "12345678-abcd-4321-9876-123456789abc", new AbortController().signal)).shares, [])
})
test("混合批次按对象匹配回执，不用顶层审核单代替缺失结果", async t => {
  const id = "12345678-abcd-4321-9876-123456789abc"
  const ids = ["22345678-abcd-4321-9876-123456789abc", "32345678-abcd-4321-9876-123456789abc", "42345678-abcd-4321-9876-123456789abc"]
  const targets = ids.map((key,i) => ({ id:key, type:i ? "user" : "group", name:["项目组","成员甲","成员乙"][i] }))
  let calls = 0
  t.mock.method(globalThis,"fetch",async (_, init) => {
    calls++; assert.deepEqual(JSON.parse(init.body), { resources:[{ type:"skill", id }], user_ids:ids.slice(1), group_ids:[ids[0]] })
    return Response.json({ approval_id:"receipt", results:[1,0].map(i => ({ resource_type:"skill",resource_id:id,subject_type:targets[i].type,subject_id:ids[i],status:i ? "pending" : "effective" })) },{ status:202 })
  })
  assert.match(await changeSkillShare("unit",id,targets,false), /项目组：分享已生效。\s+成员甲：分享已提交审核，尚未生效。\s+成员乙：结果未确认/)
  await assert.rejects(changeSkillShare("unit",id,[targets[0],targets[0]],false));assert.equal(calls,1)
})
test("已拒绝和已撤回的目标只进入审核历史，批量记录不展示其他技能的目标", async t => {
  const id = "12345678-abcd-4321-9876-123456789abc", subject = "22345678-abcd-4321-9876-123456789abc"
  const target = { type: "skill", id, subject_type: "user", subject_id: subject, withdrawn: true }
  t.mock.method(globalThis,"fetch",async () => Response.json({ grants:[],pending_shares:[],requests:[{
    id:subject,action:"share",resource_type:"skill",resource_id:subject,status:"rejected",reason:"请核对范围",
    summary:{items:[target,{...target,id:subject}]}
  }] }))
  const result = await readSkillShares("unit",id,new AbortController().signal)
  assert.deepEqual(result.shares,[])
  assert.deepEqual(result.history,[{id:subject,status:"rejected",reason:"请核对范围",targets:[{id:subject,type:"user",withdrawn:true}]}])
})
