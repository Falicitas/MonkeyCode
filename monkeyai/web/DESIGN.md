# 管理后台 UI 设计规范

本规范适用于 `monkeyai/web` 的全部管理后台页面，包括导航、列表、表单、设置、统计、弹窗和各类反馈状态。新建和改造页面遵循同一标准，已有页面中的特例不是新设计的依据。

**优先复用，禁止重复实现。先用主线基础组件，再复用已有的业务组合。只有两者都无法表达业务需求时，才新增基于现有组件的业务组合。页面负责组合，不自行实现控件。**

## 1. 默认预设与字体

基础组件以主线 `src/components/ui/` 和 `components.json` 为准。[shadcn/ui 官方组件](https://ui.shadcn.com/docs/components) 和 [预设 `bIkeymG`](https://ui.shadcn.com/create?preset=bIkeymG&item=preview) 用于参考组合方式，不覆盖主线组件。**字体沿用主线；图表沿用项目的青绿色阶。**

| 项目 | 后台标准 |
| --- | --- |
| 组件风格 | Vega。沿用项目的 Base UI 实现（`base-vega`），按对应版本的 API 和插槽组合。 |
| 基础色、主题 | Neutral。 |
| 图表 | 明暗主题均使用 `src/index.css` 中的青绿色阶 `chart-1` 至 `chart-5`。失败和警告沿用语义色，不在页面另设色板。 |
| 圆角、菜单 | `radius: default`、`menuColor: default`、`menuAccent: subtle`。 |
| 图标 | 基础组件沿用主线配置的 Hugeicons。业务层已有的 Lucide 图标按原用途复用。 |
| 正文、标题、等宽文字 | 使用 `font-sans`、`font-heading`、`font-mono`。主线字体栈为 `"JetBrains Mono Variable", "Noto Sans SC Variable", sans-serif`。 |
| 阿拉伯语 | 正文和标题优先使用 `"Noto Sans Arabic Variable"`，再回退到主线字体栈；等宽文字保持主线配置。 |

配置入口为 [components.json](./components.json)，主题与字体由 [src/index.css](./src/index.css) 和 [tailwind.config.cjs](./tailwind.config.cjs) 统一维护。不要在页面、业务组件或本文另写一套变量值。

## 2. 组件选用顺序

动手前先按功能和交互检索 `src/components/ui/`、`src/components/` 和已有页面的用法，不能只按拟用的组件名搜索。按顺序判断，前一步能满足需求就停止。

1. **直接使用主线组件。** 从 `@/components/ui` 引用项目已有的组件。先看它的属性、`variant`、`size` 和子组件。按钮提交用 `loading`，横向滚动和虚拟列表使用 `ScrollArea` 的 `horizontal` 和 `viewportRef`，不在页面重复实现。
2. **缺少组件时，先查官方目录。** 本地没有不代表官方没有。官方提供的组件按项目配置引入；官方提供的组合示例按示例组合。第三方 registry 和自行仿制的控件都不算官方组件。
3. **组合已有组件。** 用官方组件或已经符合本规范的业务组合表达页面区块。一次性的排列直接写在页面里，不为换标题、改颜色、调间距或转发属性新增组件。
4. **确实无法表达时，才提取业务组件。** 新组件仍由官方组件组合，只补足缺少的业务行为或数据展示。提交说明中写清：官方方案和现有组件缺少什么、复用了哪些组件、新组件负责什么。

同一能力只保留一份实现。已有组合缺少一个场景时，优先用其插槽、参数或提取共享逻辑补齐，禁止复制后改名、在不同页面各写一份、为同一控件再套一层同义封装。发现重复实现时，迁移所有调用方后删除旧实现。

例如，「删除成员」直接使用 `AlertDialog` 和危险操作变体，不新增 `DangerButton` 或通用确认框。「按部门远程搜索成员」若现有选择器无法表达，可组合官方 `Combobox`、`Avatar`、`Spinner` 和 `Empty`，业务层只处理查询、范围和选中值，不重写列表导航和焦点管理。

## 3. 页面怎样组合

| 层级 | 职责 | 不应承担的职责 |
| --- | --- | --- |
| 基础组件 `src/components/ui/` | 沿用主线组件及其兼容适配 | 业务请求、权限判断、页面专用样式或同类控件的第二套实现 |
| 业务组件 `src/components/` | 组合基础组件，表达独立的业务行为或数据展示 | 重新定义按钮、输入框、菜单、弹窗、卡片等基础外观和交互 |
| 页面 `src/pages/admin/` | 组织路由、数据、状态、操作和区块布局 | 手写基础控件、复制组件内部结构、用选择器穿透组件改样式 |

页面可以用 `main`、`section`、标题、段落和普通容器表达语义，用 `flex`、`grid`、`gap`、宽度和断点安排布局。不要给每个区块都套一层卡片，也不要用带点击事件的 `div` 模拟按钮或菜单。

| 场景 | 推荐组合 |
| --- | --- |
| 后台框架 | `Sidebar` + `Breadcrumb` + 页面内容区。页面复用现有框架，不另做侧栏和顶栏。 |
| 列表与筛选 | `Input`、`Select` 或 `Combobox` + `Table` + `Pagination`。行内次要操作收进 `DropdownMenu`。 |
| 表单与设置 | `FieldGroup` 组织 `Field`；标签、控件、说明和错误分别使用 `FieldLabel`、对应输入组件、`FieldDescription` 和 `FieldError`。 |
| 统计与详情 | `CardHeader` 组织标题、说明及 `CardAction`，`CardContent` 放指标、表格或 `Chart`。图例、图形和提示使用同一系列配置。 |
| 编辑与确认 | 常规编辑用 `Dialog`，侧边详情用 `Sheet`，需要明确确认的破坏性操作用 `AlertDialog`。 |
| 加载、空态、失败 | `Skeleton` 或 `Spinner` 表示加载，`Empty` 说明无数据，`Alert` + `Button` 提供错误说明和重试。不要用零值代替未加载或未采集。 |

## 4. 外观与交互边界

- **操作层级交给组件。** 同一组操作只突出一个主动作。提交用默认 `Button`，次要操作用 `secondary` 或 `outline`，轻量工具用 `ghost`，破坏性操作用 `destructive`。跳转用链接，状态用 `Badge`。
- **外观沿用主线。** 保留组件默认高度、内距、圆角、阴影、边框、字号和交互状态。用公开属性调整规格，禁止用页面级 `className`、内联样式、`!important` 或深层选择器重画控件。
- **颜色使用语义变量。** 遵循[官方主题规则](https://ui.shadcn.com/docs/theming)，前景和背景成对使用，如 `bg-card text-card-foreground`。辅助说明用 `text-muted-foreground`，焦点用 `ring`。深色模式沿用项目的 `.dark`，不单独配色。
- **保留官方交互。** 不绕过触发器、焦点管理、键盘导航和禁用逻辑。图标按钮提供可访问名称；表单错误关联到字段；弹层关闭后恢复焦点。危险确认写出动作、对象和后果。
- **适配真实内容。** 文字通过 i18n 提供，方向使用逻辑属性。窄屏和长译文优先换行、堆叠或调整布局，不缩小控件。宽表格在内容区滚动，不让整页横向溢出。

## 5. 引入与验收

在 `monkeyai/web/` 下使用项目自带的 [shadcn CLI](https://ui.shadcn.com/docs/cli)。例如需要可搜索选择器时，先查看官方说明和预计改动：

```sh
pnpm exec shadcn preset decode bIkeymG
pnpm exec shadcn docs combobox
pnpm exec shadcn add combobox --dry-run
```

确认符合预设、字体和项目依赖后再引入。不要为添加单个组件重新初始化项目、全量应用预设或覆盖已有公共组件。项目使用 Tailwind CSS 3，官方示例若依赖更新的语法，按 [README 的兼容要求](./README.md#chrome-86-兼容) 在共享层适配，不改变组件语义或默认视觉。

**后台 UI 变更合并前逐项检查：**

- [ ] 已查官方组件、组合示例和仓库现有实现；每个新增业务组件都能说明无法直接复用的原因，没有同功能的第二套实现。
- [ ] 页面只做组合和布局，没有重复基础控件、私有主题或页面级外观覆盖。
- [ ] 对照主线基础组件检查明暗主题，保留主线字体和青绿色图表；验证窄屏、长译文和 RTL。
- [ ] 验证键盘操作、焦点恢复及适用的加载、空态、失败、禁用和提交中状态。
- [ ] 按改动范围执行构建、静态检查及相关浏览器回归；修改共享组件时检查其他使用页面。
