# 通用界面设计规范

面向需要阅读、输入和选择的界面，不限定产品、数据模型或页面布局。采用 [shadcn/ui Vega / Neutral](https://ui.shadcn.com/create?preset=bIkeymG) 的控件外观，图表保留青绿五档。本文从 `docs-web-design-guidelines` 分支迁入；配套样张 `design.html` 和 `overview.html` 位于该分支的 `monkeyai/web/`。章节参照 [What is DESIGN.md?](https://designmd.ai/what-is-design-md) 的设计系统内容结构。

### 变量维护约定

本文件的 CSS 代码块是公开变量的取值来源。维护离线样张时，在样张分支的 `monkeyai/web/` 运行 `python3 render_design.py`；不要在 HTML 中单独改色值、圆角标注或原文副本。

| 层级 | 什么时候定义 | 来源与边界 |
| --- | --- | --- |
| 基础尺度 | 多个尺寸需要按同一比例变化 | `--spacing`、`--radius` 及七档圆角沿用主线；字号、行高、字重的语义名是规范扩展 |
| 语义变量 | 两项用途不同，未来可能需要独立调整 | 颜色沿用主线的 34 个语义名。图表只覆盖取值，不增加颜色名；字体族与回退顺序均复用主线 |
| 共享组件约束 | 至少两种控件需要同时调整同一尺寸或状态 | `--control-height` 统一按钮、输入与选择器；不再增加三个同义高度名。组件尺寸和阴影属性属于规范扩展，而非主线全局 CSS 声明 |
| 实现细节 | 只服务于框架或计算 | RGB 通道、alpha 通道、工具类别名与单组件局部值不进入公开变量表 |

新增前先说明：**改它时谁应一起变，谁不应跟着变？** 已有语义能表达时直接复用；只有一个地方使用且无需独立配置时，写成组件规则。下文注释记录用途；只有随主题变化的值才写深色覆盖。

## 色彩

以下是可直接使用的 CSS 变量。默认使用浅色；深色仅切换根元素的 `data-theme="dark"`。`*-foreground` 是对应底色上的文字；`sidebar-*` 专用于导航表面。主线的 34 个语义名不等于 34 条同名 CSS 声明：`secondary-hover` 在主线由 RGB 通道生成，这里以同名 CSS 属性供样张调用。

```css
:root {
  /* 主色与表面 */
  --primary: oklch(0.205 0 0); /* 主操作：一组操作中只强调首要动作，不编码成功。 */
  --secondary: oklch(0.97 0 0); /* 次操作：需要可见按钮但不抢主操作的注意力。 */
  --background: oklch(1 0 0); /* 画布：页面背景，不替代浮层。 */
  --foreground: oklch(0.145 0 0); /* 正文：默认可读文字和线性图标。 */
  --card: oklch(1 0 0); /* 卡面：内容容器实底，不作为交互反馈。 */
  --popover: oklch(1 0 0); /* 浮层：菜单与弹窗实底，遮住下层内容。 */

  /* 状态与数据 */
  --success: #008236; /* 成功：操作已完成，需同时显示文字。 */
  --warning: #A65F00; /* 警告：尚可继续但需关注，不表示失败。 */
  --destructive: oklch(0.577 0.245 27.325); /* 危险：破坏性动作或输入错误，不用于普通强调。 */
  --chart-1: #134E4A; /* 深青：青绿第 1 档；仅用于数据编码。 */
  --chart-2: #0F766E; /* 青绿：青绿第 2 档；仅用于数据编码。 */
  --chart-3: #0D9488; /* 翠青：青绿第 3 档；仅用于数据编码。 */
  --chart-4: #14B8A6; /* 浅青：青绿第 4 档；仅用于数据编码。 */
  --chart-5: #5EEAD4; /* 淡青：青绿第 5 档；仅用于数据编码。 */

  /* 文字、交互与导航 */
  --card-foreground: oklch(0.145 0 0); /* 卡片文字：与卡面配对。 */
  --popover-foreground: oklch(0.145 0 0); /* 浮层文字：与菜单和弹窗底色配对。 */
  --primary-foreground: oklch(0.985 0 0); /* 主操作文字：仅作为主操作上的前景。 */
  --secondary-foreground: oklch(0.205 0 0); /* 次操作文字：与次要底色配对。 */
  --secondary-hover: color-mix(in oklch,var(--secondary),var(--foreground) 5%); /* 次操作悬停：用于次按钮悬停，不作为常态底色。 */
  --muted: oklch(0.97 0 0); /* 弱底色：非关键区域的中性表面。 */
  --muted-foreground: oklch(0.556 0 0); /* 辅助文字：说明与元数据，不替代正文。 */
  --accent: oklch(0.97 0 0); /* 强调底色：悬停或选中，不作为品牌主色。 */
  --accent-foreground: oklch(0.205 0 0); /* 选中文字：与强调底色配对。 */
  --border: oklch(0.922 0 0); /* 分隔线：结构边界，不代替表单字段轮廓。 */
  --input: oklch(0.922 0 0); /* 字段轮廓：界定输入和选择范围，不用于表格行线。 */
  --ring: oklch(0.708 0 0); /* 焦点：用于键盘定位，不作装饰性分隔线。 */
  --sidebar: oklch(0.985 0 0); /* 导航底色：仅用于导航区域。 */
  --sidebar-foreground: oklch(0.145 0 0); /* 导航正文：导航表面的文字与图标。 */
  --sidebar-primary: oklch(0.205 0 0); /* 导航主操作：仅用于导航内的主操作。 */
  --sidebar-primary-foreground: oklch(0.985 0 0); /* 导航主操作文字：与导航主操作配对。 */
  --sidebar-accent: oklch(0.97 0 0); /* 导航强调：导航项选中或悬停。 */
  --sidebar-accent-foreground: oklch(0.205 0 0); /* 导航强调文字：与导航强调底色配对。 */
  --sidebar-border: oklch(0.922 0 0); /* 导航边界：仅用于导航边缘与分隔。 */
  --sidebar-ring: oklch(0.708 0 0); /* 导航焦点：用于导航控件的键盘焦点。 */
}
html[data-theme="dark"] {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.205 0 0);
  --popover-foreground: oklch(0.985 0 0);
  --primary: oklch(0.922 0 0);
  --primary-foreground: oklch(0.205 0 0);
  --secondary: oklch(0.269 0 0);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --accent: oklch(0.269 0 0);
  --accent-foreground: oklch(0.985 0 0);
  --destructive: oklch(0.704 0.191 22.216);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.556 0 0);
  --chart-1: #0D9488;
  --chart-2: #14B8A6;
  --chart-3: #2DD4BF;
  --chart-4: #5EEAD4;
  --chart-5: #99F6E4;
  --sidebar: oklch(0.205 0 0);
  --sidebar-foreground: oklch(0.985 0 0);
  --sidebar-primary: oklch(0.488 0.243 264.376);
  --sidebar-accent: oklch(0.269 0 0);
  --sidebar-accent-foreground: oklch(0.985 0 0);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.556 0 0);
  --success: #24C55F;
  --warning: #FE9A00;
}
```

中性色表达结构和操作优先级，状态色说明结果，青绿色只编码数据。按用途引用已有变量，不为单个按钮或悬停态创建颜色名。

青绿五档覆盖主线同名图表色的灰阶取值；保留原来的角色和使用边界。

双系列优先用 chart-2 和 chart-4；图例、图形与提示保持同色。用标签说明系列，不只依靠色差。

## 字体

`--font-sans`、`--font-heading`、`--font-mono` 复用主线字体栈。字号、行高与字重按阅读角色定义；同一字体也可以通过这些属性区分标题、正文和注释。

```css
:root {
  --font-sans: "JetBrains Mono Variable", "Noto Sans SC Variable", sans-serif;
  --font-heading: var(--font-sans);
  --font-mono: "JetBrains Mono Variable", "Noto Sans SC Variable", sans-serif;
  --text-meta: 12px; --line-meta: 16px; /* 辅助说明 */
  --text-body: 14px; --line-body: 20px; /* 正文和控件 */
  --text-title: 16px; --line-title: 24px; /* 分组标题 */
  --text-stat: 24px; --line-stat: 32px; /* 首要标题与数字 */
  --weight-regular: 400; --weight-medium: 500; --weight-semibold: 600;
}
html:lang(ar) {
  --font-sans: "Noto Sans Arabic Variable", "JetBrains Mono Variable", "Noto Sans SC Variable", sans-serif;
  --font-heading: var(--font-sans);
}
```

标题、正文和控件的拉丁字母与数字使用 JetBrains Mono，中文使用 Noto Sans SC；代码与变量名引用 `--font-mono`。阿拉伯语页面的正文与标题优先使用 Noto Sans Arabic。图标仍用 Lucide，常规尺寸 16 px、笔画 2 px。

## 间距

`--spacing` 和 `--radius` 是主线基准，不随主题切换。间距直接按基准的倍数计算，不再单独公开 `--space-1` 等六个同类名称。

```css
:root {
  --spacing: 0.25rem; /* 间距基准，以倍数应用 */
  --radius: 0.625rem; /* 比例基准，亦是 lg 的取值 */
  --radius-sm: calc(var(--radius) * .6); /* 菜单项 */
  --radius-md: calc(var(--radius) * .8); /* 按钮与表单字段 */
  --radius-lg: var(--radius); /* 基准档 */
  --radius-xl: calc(var(--radius) * 1.4); /* 卡片与弹窗 */
  --radius-2xl: calc(var(--radius) * 1.8); /* 较大容器，可选 */
  --radius-3xl: calc(var(--radius) * 2.2); /* 大容器，可选 */
  --radius-4xl: calc(var(--radius) * 2.6); /* 最大容器，可选 */
}
```

以 4 px 为基础单位：4 px 表达紧密关联，8 px 分开标签和控件，12 px 分隔相关内容，16 px 用于紧凑卡片内距，24 px 用于标准卡片、对话框内距，32 px 分隔独立章节。截断说明之前，优先允许换行或改为单列。

图标与按钮文字之间通常留 6 px，按钮水平内距 10 px。

### 圆角

`--radius` 是尺寸基准，不是所有组件的默认圆角。样张中的像素值按浏览器实际尺寸换算（通常根字号为 16 px）。

七档公式与用途见上方 CSS 块。`lg` 直接引用基准，不另存一个值。大圆角只是可用档位，不要求普通卡片使用。

同一表单内，按钮、输入框与选择器都用 `--radius-md`；悬停、聚焦或报错不改变轮廓。内容容器用 `--radius-xl`，不要把普通按钮做成胶囊。胶囊是形状规则，不是第八档：徽标与开关用 `border-radius: 9999px`（实际半径受短边限制），不设 `--radius-pill`。

## 组件

以下是**规范扩展**，不是主线全局 CSS 名。只公开需联动的控件高度、水平内距、图文间距、图标大小、边框、焦点和禁用反馈。单用途规格（例如徽标高 20 px、文本域最小高 64 px）保留为组件规则。

```css
:root {
  --control-height: 36px; --control-height-sm: 32px;
  --control-padding-x: 10px; --control-gap: 6px;
  --icon-size: 16px; --border-width: 1px; --focus-width: 3px;
  --disabled-opacity: .5;
}
```

| 组件 | 默认外观 | 状态与行为 |
| --- | --- | --- |
| 按钮 | 主按钮实底；次按钮弱底；描边按钮用于取消等次要动作；轻量按钮默认透明；危险按钮用危险色文字与浅底 | 常规高 36 px，紧凑高 32 px。悬停只改变填色或对比，不改变尺寸。禁用降至 50% 不透明度且不可操作 |
| 输入框、选择器、文本域 | 同组共用 1 px input 边框、8 px 圆角和微阴影。单行高 36 px，文本域最小高 64 px。浅色底透明，深色用 input 色的 30% | 选择器保留下拉箭头。聚焦时使用 ring 边框与 3 px、50% 的焦点环。无效字段另有错误文字并关联到字段 |
| 复选框、开关 | 复选框用于选取，开关表示即时二态。复选框约 16 px，常规开关轨道约 32 × 18 px | 标签可点击；勾选或滑块位置表达状态。不能只靠颜色区别开关 |
| 徽标 | 12 px 文字、约 20 px 高；普通徽标采用中性浅边，状态徽标可用语义文字色 | 徽标默认不可点击；需要执行操作时使用按钮 |
| 卡片 | 实底、14 px 圆角、浅轮廓与微阴影；一个标题对应一组内容 | 普通卡片无悬停抬升；卡内按需用单边分隔线，不为每行套框 |
| 菜单、对话框 | 菜单贴近触发器，实底并带浮层阴影；对话框有标题、24 px 内距和背景遮罩 | 菜单支持方向键；Esc 收起，焦点回到触发器。危险动作写明后果，不能只用「确定」 |

## 层级

以下是规范扩展：主线的 `shadow-xs` 是 Tailwind 工具类，不是同名全局 CSS 变量。字段可使用 `--shadow-xs`；卡面和菜单分别组合 `--surface-ring` 与相应阴影，不用焦点环冒充浮层轮廓。

```css
:root {
  --shadow-xs: 0 1px 2px rgb(0 0 0 / 5%);
  --surface-ring: 0 0 0 1px color-mix(in oklch, var(--foreground) 10%, transparent);
  --shadow-card: var(--surface-ring), var(--shadow-xs);
  --shadow-menu: var(--surface-ring), 0 4px 6px -1px rgb(0 0 0 / 10%), 0 2px 4px -2px rgb(0 0 0 / 10%);
}
```

1. **同一平面**：画布和普通行不加阴影，用间距和分隔线组织内容。
2. **内容容器**：卡片使用 1 px、10% 前景色外圈与微阴影（0 1px 2px，黑色 5%）；输入字段只用字段轮廓与同款微阴影。
3. **临时浮层**：菜单在实底之外加浅外圈和中等阴影；对话框靠浅外圈与黑色 10% 遮罩区分前后，可轻微模糊背景。不要给每个层级都加重阴影。

## 使用指南

### 管理后台菜单页的操作层级

菜单正文按控件用途区分样式，以下约定优先于通用字段外观：

| 用途 | 常态与交互 |
| --- | --- |
| 新增、配置、测试、回滚等次要操作 | 使用次要底色和前景色；悬停使用次要悬停色。不要用无底色文字代替操作按钮。 |
| 选择值（含组合框、日期与分组选取）或展开操作菜单 | 触发器常态透明，仅悬停时显示次要底色；保留选择箭头或更多图标。键盘焦点使用焦点环，不用填色代替。弹层本身保持实底。 |
| 保存、提交与危险确认 | 主操作保留主色，危险操作使用危险变体；弹窗中的取消仍可使用描边。 |
| 导航、链接、图标工具及状态控件 | 不把侧栏、链接、开关、选中标签或状态徽标改成次要操作按钮。 |
| 只读详情值 | 字段标签保持正文色，客户名、日期、机器码、版本等只读值使用次要文字色，保持字号与可复制性。过期或不可用等告警保留警示色，同一行的操作按钮不降级。 |

页面应使用共享 Button、SelectTrigger 等控件，不要在调用点重写背景色来表示层级。

- **保持一致**：同组字段共享高度、内距、轮廓和焦点样式；用箭头、勾号或滑块说明不同交互，而非切换整套外观。
- **说清动作**：用简短动词命名按钮；把原因和修正方法写在错误字段旁，不用颜色或短暂提示代替说明。
- **支持不同输入方式**：提供可见标签和键盘焦点，弹层关闭后恢复焦点。触屏上的小图标可扩大到 44 px 命中区；减少动态效果时保留文字反馈。
