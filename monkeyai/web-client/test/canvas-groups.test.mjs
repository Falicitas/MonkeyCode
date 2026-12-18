import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { arrangeGroup, canGroup, createGroup, dissolveGroup, groupAt, groupDrop, membershipSelection, projectMembership, transferMembers } from "../src/lib/canvas-groups.ts"
import { canvasHistory } from "../src/lib/canvas-history.ts"

const node = (id, x = 0, extra = {}) => ({ id, type: "text", title: "分镜 " + id, textRole: "storyboard", content: "场景 " + id,
  x, y: 0, width: 500, height: 400, zIndex: 1, ...extra })
const group = (id, extra = {}) => ({ id, type: "group", title: "分镜组 1", x: 0, y: 0, width: 300, height: 220, zIndex: 2, ...extra })
const snapshot = (nodes, revision = 1) => canvasSnapshot({ document: { id: "board", nodes, revision } }, "board")
const positions = items => Object.fromEntries(items.map(n => [n.id, [n.groupId, n.x, n.y]]))

// 按设备顺序执行，任何直接移除有成员的组都视作意外级联删除。
function apply(before, edit, history = canvasHistory(), direction) {
  assert.ok(edit)
  const id = "op-" + before.revision
  history.prepare(before, edit.operation, direction)(id)
  const nodes = new Map(structuredClone(before.rawNodes))
  for (const op of edit.operation.operations) {
    if (op.type === "node.create") {
      assert.ok(!nodes.has(op.node.id))
      nodes.set(op.node.id, structuredClone(op.node))
    } else if (op.type === "node.delete") {
      assert.equal(nodes.get(op.nodeId).type, "group")
      assert.ok(![...nodes.values()].some(n => n.groupId === op.nodeId))
      nodes.delete(op.nodeId)
    } else if (op.type === "node.move") {
      Object.assign(nodes.get(op.nodeId), { x: op.x, y: op.y })
    } else {
      assert.equal(op.type, "node.update")
      if (op.patch.groupId) assert.equal(nodes.get(op.patch.groupId).type, "group")
      const n = Object.assign(nodes.get(op.nodeId), op.patch)
      if (n.groupId === null) delete n.groupId
    }
  }
  const result = snapshot([...nodes.values()], before.revision + 1)
  assert.deepEqual(positions(result.items), positions(edit.items))
  history.finish(id, result.revision)
  return result
}

test("创建分镜组按缩放决定卡片尺寸且不移动内容，撤销先释放成员，重做复用组编号", () => {
  const before = snapshot([node("a", -30), node("b", 490), group("old")]), history = canvasHistory()
  const edit = createGroup(before, ["a", "b"], 0.5, "new")
  const created = apply(before, edit, history)
  assert.deepEqual(created.rawNodes.get("new"), group("new", { title: "分镜组 2", x: -30, width: 600, height: 440, zIndex: 3 }))
  assert.deepEqual(created.rawNodes.get("a"), { ...before.rawNodes.get("a"), groupId: "new" })
  assert.deepEqual(membershipSelection(created, edit.operation, ["a", "b"]), [])
  const undo = history.peek(created, "undo")
  assert.equal(undo.operation.operations.at(-1).type, "node.delete")
  const restored = apply(created, undo, history, "undo")
  assert.deepEqual(restored.rawNodes, before.rawNodes)
  assert.deepEqual(apply(restored, history.peek(restored, "redo"), history, "redo").rawNodes, created.rawNodes)
})

test("解散分组只删除组卡，保留正文、坐标和媒体路径，一步撤销先重建分组", () => {
  const before = snapshot([group("g"), node("a", 20, { groupId: "g" }),
    node("b", 540, { type: "image", source: "assets/images/b.png", groupId: "g" })]), history = canvasHistory()
  const edit = dissolveGroup(before, "g")
  const dissolved = apply(before, edit, history)
  assert.equal(dissolved.rawNodes.size, 2)
  assert.equal(dissolved.rawNodes.get("b").source, "assets/images/b.png")
  assert.deepEqual(membershipSelection(dissolved, edit.operation, []), ["a", "b"])
  const undo = history.peek(dissolved, "undo")
  assert.deepEqual(undo.operation.operations[0], { type: "node.create", node: group("g") })
  const restored = apply(dissolved, undo, history, "undo")
  assert.deepEqual(restored.rawNodes, before.rawNodes)
  assert.deepEqual(apply(restored, history.peek(restored, "redo"), history, "redo").rawNodes, dissolved.rawNodes)
})

test("成员追加到目标组右侧，跨组转移保留相对布局与空组，撤销恢复原组和位置", () => {
  const before = snapshot([group("g"), group("other", { x: -100, y: -200 }), node("a", 0, { groupId: "g" }),
    node("b", 520, { groupId: "g" }), node("c", 1100), node("d", 1620)])
  const joined = apply(before, transferMembers(before, ["c", "d"], undefined, "g"))
  assert.equal(joined.rawNodes.get("c").x, 1060)
  assert.equal(joined.rawNodes.get("d").x, 1580)
  const history = canvasHistory(), ids = ["a", "b", "c", "d"]
  const edit = transferMembers(joined, ids, "g", "other")
  const moved = apply(joined, edit, history)
  assert.deepEqual(positions(moved.items).b, ["other", 420, -200])
  assert.equal(moved.rawNodes.get("g").type, "group")
  assert.deepEqual(membershipSelection(moved, edit.operation, ids, "g"), [])
  assert.equal(membershipSelection(joined, edit.operation, ids, "g"), undefined)
  const restored = apply(moved, history.peek(moved, "undo"), history, "undo")
  assert.deepEqual(restored.rawNodes, joined.rawNodes)
  assert.deepEqual(apply(restored, history.peek(restored, "redo"), history, "redo").rawNodes, moved.rawNodes)
})

test("移出组避开主画布已有作品，连续移出不覆盖，不能错误移动其他层级", () => {
  const before = snapshot([group("g"), node("a", 0, { groupId: "g" }), node("b", 520, { groupId: "g" }), node("main", 340)])
  assert.equal(transferMembers(before, ["main"], "g"), undefined)
  assert.equal(transferMembers(before, ["a"], "g", "g"), undefined)
  const first = apply(before, transferMembers(before, ["a"], "g"))
  const second = apply(first, transferMembers(first, ["b"], "g"))
  assert.deepEqual(positions(second.items).a, [undefined, 880, 0])
  assert.deepEqual(positions(second.items).b, [undefined, 1420, 0])
  assert.equal(second.rawNodes.get("g").type, "group")
})

test("自然编号排布按列宽行高留空，保留同名顺序和组外坐标，重复排布不写入", () => {
  const shot = (n, x, width, height, y = 0) => node(String(n), x, { groupId: "g", width, height, y })
  const before = snapshot([group("g"), shot(10, 400, 80, 50), shot(2, -30, 200, 140), shot(1, 200, 100, 60, -20),
    shot(3, 300, 120, 80), shot(4, 600, 150, 90), node("outside", 900)]), history = canvasHistory()
  const after = apply(before, arrangeGroup(before, "g"), history)
  assert.deepEqual(positions(after.items), { 1: ["g", -30, -20], 2: ["g", 160, -20], 3: ["g", 400, -20],
    4: ["g", -30, 160], 10: ["g", 160, 160], g: [undefined, 0, 0], outside: [undefined, 900, 0] })
  assert.equal(arrangeGroup(after, "g"), undefined)
  assert.deepEqual(apply(after, history.peek(after, "undo"), history, "undo").rawNodes, before.rawNodes)
  const equal = snapshot([group("g"), node("first", 880, { groupId: "g", title: "同名", zIndex: 4 }), node("last", 0, { groupId: "g", title: "同名" })])
  assert.equal(apply(equal, arrangeGroup(equal, "g")).rawNodes.get("first").x, 0)
})

test("禁止嵌套、重复选择、超限及隐形成员级联删除，拖放不穿透锁定目标", () => {
  const board = snapshot([group("g"), group("blocked", { locked: true, zIndex: 5 }), node("a"), node("b")])
  for (const ids of [[], ["a"], ["a", "a"], ["a", "g"], ["a", "missing"]]) assert.equal(canGroup(board, ids), false)
  assert.equal(createGroup(board, ["a", "b"], 1, "g"), undefined)
  const top = groupAt(board.items, { x: 4, y: 12 })
  assert.equal(top.id, "blocked")
  assert.equal(transferMembers(board, ["a"], undefined, top.id), undefined)
  assert.equal(groupAt(board.items, { x: 301, y: 2 }), undefined)
  const full = snapshot([group("g"), node("a"), ...Array.from({ length: 1023 }, (_, i) => node("m" + i, i, { groupId: "g" }))])
  assert.equal(transferMembers(full, ["a"], undefined, "g"), undefined)
  for (const patch of [{ hidden: true }, { locked: true }]) {
    const incomplete = snapshot([group("g"), node("a"), node("b", 0, { groupId: "g", ...patch })])
    assert.equal(dissolveGroup(incomplete, "g"), undefined)
    assert.equal(transferMembers(incomplete, ["a"], undefined, "g"), undefined)
  }
})

test("回执未确认、版本变化、组中新添成员或任务占用时不允许旧历史删除该组", () => {
  const before = snapshot([node("a"), node("b")]), history = canvasHistory()
  const edit = createGroup(before, ["a", "b"], 1, "g")
  history.prepare(before, edit.operation)("id")
  assert.equal(history.peek(before, "undo"), undefined)
  history.finish("id", 2)
  const nodes = [group("g"), node("a", 0, { groupId: "g" }), node("b", 0, { groupId: "g" })]
  const undo = history.peek(snapshot(nodes, 2), "undo")
  assert.ok(undo)
  assert.equal(history.peek(snapshot(nodes, 3), "undo"), undefined)
  assert.equal(history.peek(snapshot([...nodes, node("extra", 0, { groupId: "g" })], 2), "undo"), undefined)
  const busy = canvasSnapshot({ document: { id: "board", revision: 2, nodes }, activity: { tasks: [{ nodeId: "a" }] } }, "board")
  assert.equal(history.peek(busy, "undo"), undefined)
  assert.equal(projectMembership(snapshot(nodes), { ...undo.operation, operations: [...undo.operation.operations].reverse() }), undefined)
})

test("拖放以按下时的层级和版本为准，拒绝过期及锁定落点，组内拖到返回区才能移出", () => {
  const board = snapshot([node("a", 600), node("b", 0, { groupId: "g" }), group("g")])
  const gesture = { ids: ["a"], revision: 1 }, point = { x: 20, y: 40 }
  const enter = groupDrop(board, gesture, undefined, point, false)
  assert.equal(enter.id, "g")
  assert.deepEqual(enter.edit.operation, transferMembers(board, ["a"], undefined, "g").operation)
  assert.equal(groupDrop(board, gesture, undefined, { x: 401, y: 30 }, false), undefined)
  assert.equal(groupDrop({ ...board, revision: 2 }, gesture, undefined, point, false), null)
  assert.equal(groupDrop(board, gesture, "g", point, true), null)
  const blocked = snapshot([node("a", 600), group("g"), group("locked", { locked: true, zIndex: 3 })])
  assert.equal(groupDrop(blocked, gesture, undefined, point, false), null)
  const inside = { ids: ["b"], revision: 1, scope: "g" }
  assert.equal(groupDrop(board, inside, "g", point, false), undefined)
  const leave = groupDrop(board, inside, "g", point, true)
  assert.equal(leave.id, "g")
  assert.equal(leave.edit.operation.operations[0].patch.groupId, null)
})

test("仅完整的设备快照能移除旧选区，不采用乐观回显或部分已移入的记录", () => {
  const before = snapshot([node("a"), node("b"), group("g")])
  const edit = transferMembers(before, ["a", "b"], undefined, "g")
  const check = after => membershipSelection(after, edit.operation, ["a", "b"])
  assert.equal(check(edit), undefined)
  assert.equal(check({ ...edit, rawNodes: before.rawNodes }), undefined)
  assert.equal(check(snapshot([node("a", 0, { groupId: "g" }), node("b"), group("g")], 2)), undefined)
  assert.deepEqual(check(apply(before, edit)), [])
})
