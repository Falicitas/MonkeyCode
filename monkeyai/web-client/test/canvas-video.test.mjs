import test from "node:test"
import assert from "node:assert/strict"
import { catalogModel } from "../src/lib/device-models.ts"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { existingVideoDraft, videoRequest, videoSettings } from "../src/lib/canvas-video.ts"

const config = {
  modes: ["text_to_video", "image_to_video", "first_last_to_video", "last_frame_to_video", "reference_image_to_video"],
  params: [
    { name: "resolution", type: "string", choices: ["480p", "720p", "1080p"] },
    { name: "aspect_ratio", type: "string", choices: ["adaptive", "16:9", "9:16"] },
    { name: "duration_seconds", type: "integer", min: 3, max: 15, step: 1 },
  ],
  limits: { text_to_video: { duration_seconds: { min: 4, step: 2, max: 10 } } },
  defaults: { text_to_video: { aspect_ratio: "16:9", resolution: "720p", duration_seconds: 8 } },
  param_rules: [
    { name: "aspect_ratio", when: { modes: ["image_to_video", "first_last_to_video"] }, choices: ["adaptive"] },
    { name: "duration_seconds", when: { modes: ["text_to_video"], param_equals: { resolution: "1080p" } }, max: 6 },
    { name: "resolution", when: { modes: ["reference_image_to_video"] }, choices: ["720p"] },
  ],
  references: [{ role: "first_frame", max_count: 1 }, { role: "last_frame", max_count: 1 },
    { role: "reference_image", max_count: 2 }, { role: "reference_audio", max_count: 1 }],
  reference_modes: [{ mode: "reference_image_to_video", required_roles: ["reference_image"], optional_roles: ["reference_audio"] }],
  prompt_required_when: [{ modes: ["text_to_video"] }], prompt_max_characters: 8,
}
const model = (patch = {}) => catalogModel({ id: "movie", kind: "video", video_config: { ...config, ...patch } }, "user")[0]
const node = { type: "video", empty: true, id: "clip", width: 320, height: 180, x: 0, y: 0 }
const images = [1, 2, 3].map(n => ({ ...node, id: "img" + n, type: "image", empty: false, source: "assets/images/" + n + ".png" }))
const audio = { ...node, id: "song", type: "audio", empty: false, source: "assets/audio/track.mp3" }
const board = (patch = {}) => canvasSnapshot({ document: { id: "c", revision: 7, nodes: [{ ...node, ...patch }, ...images, audio] } }, "c")
const snapshot = board()
const ref = (i, role) => ({ role, id: snapshot.items[i].id, source: snapshot.items[i].source })
const submit = (draft, video = model(), view = snapshot) => videoRequest(view, view.items[0], video, draft)

test("文生视频遵循默认配置和条件交集；不发送未声明的音频和种子", () => {
  assert.deepEqual(submit({ prompt: "  落日  " }), {
    kind: "video", nodeId: "clip", model: "movie", mode: "text_to_video", prompt: "落日", references: [],
    parameters: { resolution: "720p", aspect_ratio: "16:9", duration_seconds: 8 },
  })
  const narrow = videoSettings(model(), { params: { resolution: "1080p", duration_seconds: 9 } })
  assert.deepEqual(narrow.durations, [4, 6])
  assert.equal(narrow.params.duration_seconds, 6)
  assert.equal(submit({ prompt: "" }), undefined)
  assert.equal(submit({ prompt: "字".repeat(9) }), undefined)
  assert.equal(submit({ prompt: "文字", mode: "image_to_video" }, model({ modes: ["text_to_video"] })), undefined)
})

test("首尾帧指向画布的实际素材路径，按角色顺序发送，缺帧、失效路径与空容器被拦截", () => {
  const first = ref(1, "first_frame"), last = ref(2, "last_frame")
  const mode = "first_last_to_video"
  const input = submit({ mode, refs: [last, first], params: { aspect_ratio: "16:9" } })
  assert.equal(input.parameters.aspect_ratio, "adaptive")
  assert.deepEqual(input.references, [
    { role: "first_frame", source_path: ".monkeyai/design/c/assets/images/1.png" },
    { role: "last_frame", source_path: ".monkeyai/design/c/assets/images/2.png" },
  ])
  assert.equal(submit({ mode, refs: [first] }), undefined)
  assert.equal(submit({ mode, refs: [first, { ...last, source: "../x" }] }), undefined)
  assert.equal(submit({ mode, refs: [first, ref(0, "last_frame")] }), undefined)
  assert.equal(submit({ mode: "last_frame_to_video", refs: [last] }).references.length, 1)
})

test("参考模式按角色和数量限制素材，不允许拿音频替代参考图", () => {
  const mode = "reference_image_to_video", refs = [ref(1, "reference_image"), ref(2, "reference_image"), ref(4, "reference_audio")]
  const input = submit({ mode, refs })
  assert.equal(input.references.length, 3)
  assert.equal(input.parameters.resolution, "720p")
  assert.equal(submit({ mode, refs: [refs[2]] }), undefined)
  assert.equal(submit({ mode, refs: [...refs, ref(3, "reference_image")] }), undefined)
  assert.equal(submit({ mode, refs: [ref(4, "reference_image")] }), undefined)
  assert.equal(submit({ mode, refs: [refs[0], refs[0]] }), undefined)
})

test("重新生成时继承节点模型和参数，用当前约束重新校验，不复用已失效的型号", () => {
  const view = board({ empty: false, parameters: { model: "movie", durationSeconds: 12, aspectRatio: "9:16", resolution: "1080p" } })
  const draft = { ...existingVideoDraft(view, "clip"), prompt: "片头" }
  assert.deepEqual(submit(draft, model(), view).parameters, { duration_seconds: 6, aspect_ratio: "9:16", resolution: "1080p" })
  assert.equal(submit({ ...draft, model: "removed" }, model(), view), undefined)
})

test("显式音频关闭和零种子保留，超限种子、锁定和序列工程不能发起生成", () => {
  const video = model({ params: [...config.params, { name: "generate_audio", type: "boolean", choices: [true, false] },
    { name: "seed", type: "integer", min: 0, max: 100 }] })
  const draft = { prompt: "测试", params: { generate_audio: false }, seed: "0" }
  assert.equal(submit(draft, video).parameters.generate_audio, false)
  assert.equal(submit(draft, video).parameters.seed, 0)
  assert.equal(submit({ ...draft, seed: "101" }, video), undefined)
  assert.equal(submit(draft, video, board({ locked: true })), undefined)
  assert.equal(submit(draft, video, board({ clips: [{}] })), undefined)
})
