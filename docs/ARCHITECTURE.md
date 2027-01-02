# Architecture / 架构

## Files

| Module | Responsibility |
| --- | --- |
| `src/main.mjs` | 插件生命周期、设置校验、表驱动设置面板、通用弹窗与命令/菜单注册 |
| `src/doc-model.mjs` | 纯函数 + CM6 `docModelField` 增量缓存：行分类、间距计算、格式化、图片扫描与尺寸、块范围/落点/移动、`toggleBulletList` |
| `src/layout.mjs` | CM6 可视区行装饰、`applyLayout` 跨窗口 CSS 变量、Tab 知识行与额外空行 postprocessor |
| `src/text-style.mjs` | 零依赖单行行内扫描与样式读写、Live Preview `Decoration.replace` + `atomicRanges` 隐藏标签、边缘删空剥壳、wolai 浮动样式条（`requestMeasure`） |
| `src/image-tools.mjs` | 图片定位、选中后 `Delete/Backspace/Enter/方向键/Mod+C/X` 零跳动交互、四角缩放、图片编辑文件读写（`modifyBinary` 覆盖不留备份） |
| `src/image-editor.mjs` | 图片编辑纯函数、静态离屏层 `bakedLayer` + `requestAnimationFrame` 合帧渲染、编辑弹窗与确认框 |
| `src/block-drag.mjs` | CM6 ViewPlugin：左列统一把手、基于 `view.state.doc` 引用缓存与可视区二分落点筛选的桌面/触屏块拖拽 |
| `src/speech.mjs` | 切句纯函数（跳过单点及区间时间戳）、系统/百度双源听书播放条、编辑器与阅读模式高亮、进度记忆 |
| `styles.css` | CSS Nesting 合并版 Live Preview / 语义阅读块 / PDF / 浮动条 / 编辑弹窗样式 |
| `scripts/batch-format-vaults.cjs` | 离线知识库批量格式化与四态 SHA-256 安全回滚 CLI（WAL 预写式备份清单、逐级 `lstat` 反软链越界、句柄级并发重检与原子替换） |
| `tests/` | 核心单测、文字样式单测、`fast-check` 属性测试（I1–I16）、批量安全验收测试、真实 Chromium/CM6 回归与 40,800 行性能基准 |

## Formatting

1. Read editor text and conservative source classification.
2. Compute blank-line insertions, preserving original characters and line endings.
3. Show original/result. No write before confirmation.
4. Recheck file/text, save optional original backup, recheck again.
5. Apply one editor transaction; current session can undo once.

离线批量格式化（`scripts/batch-format-vaults.cjs`）采用更严格的磁盘级 WAL 与四态回滚状态机：先获取库级 `.batch-format.lock` 排他锁，对每个待改文件先校验磁盘哈希未自扫描后变化（T1），再通过同目录唯一临时文件 `wx` + `fsync` + `rename` 持久化原始备份文件并先行更新 `_manifest.json`（`schema: 1, incomplete: true`），最后在同目录临时文件刷盘后通过 `r+` 读写句柄重验目标哈希/inode/只读位/硬链数与活跃同步临时文件（T2）并执行原子替换；写后核验（T3）若发现外部瞬间并发改写，严禁回写旧备份覆盖新内容。`--rollback` 按「元数据与路径校验 → 备份源 SHA-256 前置校验 → 目标存在与非软链逐级校验 → `== sha256Before` 幂等跳过 / `== sha256After` 原子恢复 / 其余保留现文件报冲突」顺序逐项裁决，兼容已有 `schema: 1` 清单并区分 `restored` / `alreadyRestored` / `conflicts` / `missing` / `failed` 五类结果与退出码（`0` / `2` / `1`）。由于 OS 层 `rename` 不支持对不持锁外部写者按内容 CAS 替换，批量操作前仍应关闭目标库编辑器与同步工具。

分类器不是完整 CommonMark parser。它保留 YAML、围栏代码、引用/Callout、嵌套列表、HTML、表格和不确定的多行内联语法。0.1.1 专门修复状态边界：引用不能把“直到下一个空行的所有内容”都保护起来；外部标题、列表等可立即中断引用，而真正惰性续行仍属于原块。

源码未提供空行时，合法软换行/列表续行仍按原结构解释。明确逐行分段只发生在用户格式化命令里；排版装饰不伪造新的语义段落。

0.1.3 的 Tab 知识行是明确标注的可关闭显示增强：标准 Markdown 的独立 Tab 缩进仍为代码块，不改源 Tab，不声称改变标准段落语义。仅当独立缩进块所有非空行都以 Tab 开头时，LP 每个物理行加独立留白；阅读 postprocessor 根据 section 原文与 code 文本匹配生成行 span，保留原始文本/换行。围栏、空格缩进和同文真实代码歧义保守不转换。设置变化及 unload 清理 span、恢复 code 文本；自动折行不插 DOM 换行或额外留白。PDF 使用同一渲染后行样式。

0.1.2 分类返回引用分隔行、缩进代码和普通列表续段元数据：不再把所有缩进行都当不可排版的不透明块。独立缩进代码的内部空行保留。显式格式化可分隔普通列表缩进正文，并在返回顶层正文时终止列表；不去缩进、不拆代码/多行内联表达。

## Layout

一个块上下各 0.28em；关闭主题段落/list 的额外间距；LP 结构性空行视觉高度为零。

0.1.7 “涂色块”（围栏代码背景、引用竖线、Callout 盒子、表格框线、单独图片；之后加入 Tab 知识行灰底与分割线）外侧各留 `--tet-paint-gap` = 块留白 + 半份行距（按约 1em 的中文字形计算），使“涂色边 ↔ 文字字形”“涂色边 ↔ 涂色边”与正文字形之间的可见空白相同。该变量用 `@property` 注册为长度，在编辑/阅读根节点各解析一次，标题行引用时不随标题字号放大。LP：`paintedGaps()` 只认顶格代码块与引用，给它们旁边第一个普通空行加 `tet-paint-gap`（两侧都是时 `tet-paint-gap-2`），无空行直接相连时给贴着的非涂色行加 `tet-paint-above/below`（用 padding，不用 border，避免整像素取整）；表格 widget、图片行、块状嵌入图（`.cm-content > .internal-embed.image-embed`，如 Excalidraw）和分割线行（`.cm-line.hr`）自带该留白。Tab 知识行段由布局传入 `paintedGaps({tabRows})` 计为涂色，编辑模式把整段画成与阅读模式相同的代码背景块（首尾行圆角，隐藏缩进参考线）。阅读/PDF：PDF 导出在隐藏窗口里把每个顶层块包进无类名的 div（`.print > .markdown-preview-view > div`），没有 `el-*` 分区，因此规则按容器所含内容匹配 `:is(.markdown-preview-sizer, .print > .markdown-preview-view) > div:has(> …)`，两处共用。

普通引用、嵌套列表、列表内已有空行的续段与独立缩进代码参与同一留白模型。阅读模式取消容器的重复 padding；列表/引用内部段落之间只留下等效 0.56em。0.1.4 移除 Enter keymap 和 paragraphEnter 设置，常规文本编辑交由宿主；0.2.0 仅额外注册 `Ctrl/Cmd+Shift+8` 无序列表切换命令与图片选中态覆层键盘交互。

编辑器焦点/选区变化时重新计算行装饰：光标或选区覆盖的结构空行获得 tet-input-gap，保留可见行高；其他 tet-gap/tet-quote-gap 才压缩到零。失焦/移走光标恢复紧凑显示；空文档保留可点击输入区域。装饰只改变视图，不派发内容编辑，不改阅读/PDF DOM，也不增加永久块留白。

`layoutVersion:2` 用于从旧像素原型迁移设置，保留配色与功能开关。阅读与 PDF 使用语义 `p/li/h*`，打印不显示覆盖层。第三方主题仍可能改变字体、特殊容器与页宽。

## Image selection and commit

- LP 通过注册的 CM6 editorInfoField、DOM anchor 和文档偏移匹配 token。
- 表格 widget 的 DOM anchor 可能只指向表头；另用 rendered row/cell 映射到 source row/cell，排除 Markdown delimiter 行。
- 阅读模式通过 Markdown postprocessor section 信息定位；重复实例仅在源码/DOM 数量完全匹配时用顺序映射。
- 核心图片可能让 wrapper 而非 IMG 接收鼠标；Excalidraw 异步替换为 `filesource` wrapper，需要按解析后的规范路径匹配。
- 拖动只改变固定覆盖层，不触发每个 mousemove 的表格重排。
- 触屏上只有轻点（300ms 内、移动 <10px 抬起）才打开缩放框：长按留给拖动移动块，滑动留给滚动。
- Pointer release 校验原文未变、file 未换、表格列数不变，写一次事务或 guarded `vault.process`。
- Reading 无打开的编辑器时先备份；不在脏编辑器背后静默写文件。

优先写原生 `![[path|width]]` / Markdown alt dimensions；表格转义 pipe。别名需要原生 Markdown 表达时，转换时保留相对解析路径和说明。Excalidraw 是可选依赖；兼容 registry probe 有 guard，不使未安装绘图插件时整个插件崩溃。

## Image editing

照搬猛人学习的截图编辑（`shotedit.js`），去掉翻译。数据格式一致：`crop = [左, 上, 右, 下]`（比例），条目 `{k:'pen'|'erase', w, p}`、`{k:'arrow'|'line'|'ellipse'|'rect'|'fill', c, w, p:[起点,终点]}`、`{k:'text', c, s, x, y, t}`；坐标是镜像后整张图的像素，裁剪最后做；线宽字号按 `图宽/1280`（最少 0.6）换算。这些数据只在窗口里用，不存盘。

入口三个，都进同一个窗口：缩放框右上角的「✏ 编辑」（定位结果直接复用 `ImageResizeManager.locate()`）、命令「编辑光标处图片」、`workspace.on('file-menu')` 里对图片文件的一项。第四个入口（编辑器里右键图片的菜单）没有做：Obsidian 1.13 没有可挂菜单的公开事件，不猜内部 DOM。

状态在弹窗实例上（没有全局 `SE`），`document`/`window` 从 `modalEl.ownerDocument`/`defaultView` 取，弹出窗口里也能用。按钮、菜单用 `createEl` 和 `createElementNS` 建，不用 `innerHTML`。图片走 `vault.readBinary` → `Blob` → `createObjectURL` → `Image`，不用 `getResourcePath`，避免画布被跨源污染而导不出来；关窗口时 `revokeObjectURL`。

快捷键注册在 `Modal.scope`（Ctrl/Cmd+Z、Ctrl+Y、Ctrl+Shift+Z、Delete、Ctrl+C、Ctrl+S、Esc），另加一层 `modalEl` 捕获监听做兜底；两处用事件上的同一个标记去重，执行一次。写字时事件目标是 textarea/input，两层都放行，交给文本框自己处理，避免抢走输入法。

保存顺序（任何一步失败都不写文件）：没改过 → 直接关窗口、不写、不弹确认；确认框（自己的 `Modal`，不用 `window.confirm`；`metadataCache.resolvedLinks` 数出还有几篇笔记引用这张图）；`adapter.stat` 核对 mtime 与 size 未变；按裁剪范围导出并按原格式编码（png；jpg/webp 质量 0.92）；`blob.type` 与文件格式不一致则拒绝（某些设备存不了 webp）；`vault.modifyBinary` 覆盖同一个文件。**不留原图备份、不调用 `createBinary`/`writeBinary`**（用户明确要求，测试专门断言）。克隆窗口的关闭路径（包括 Obsidian 自己的 Esc 和标题栏关闭按钮）都先经过「放弃这次的修改？」。

裁剪改变了比例、而笔记里这张图写的是 `|宽x高` 时，保存后调用 `ImageResizeManager.commit(source, 原宽度, null)` 去掉高度，避免被拉变形；失败只提示，不影响图片已保存。

能编辑：库里的 png / jpg / webp。拒绝并说明原因：网络图片、gif、svg、bmp / avif / heic / tif、Excalidraw 绘图、找不到文件。手机上超过 16,777,216 像素拒绝（iOS 画布上限），电脑上超过约 5000 万像素只提示可能慢。

## Performance & Text Styles Architecture

- **零运行时第三方依赖**：移除了运行时 `marked` 依赖，以零回溯单行行内扫描器替代；`docModelField`（CM6 `StateField`）仅在 `tr.docChanged` 时按受影响区间增量更新行分类缓存，光标移动与视口滚动分类开销为 0。
- **Live Preview 零源码外露文字样式**：通过 `Decoration.replace({})` + `EditorView.atomicRanges` 隐藏 `<span data-mengren-style="1" ...>` 与 `</span>` 标签外壳，并用 `Decoration.mark` 直接渲染颜色/背景/下划线，天然继承外层粗体/斜体/删除线；`edgeDelete` 按键拦截与 `transactionFilter` 在删空最后字符时自动清除空标签外壳；浮动样式条通过 `view.requestMeasure` 读写分离定位，绝不在 `update` 中同步读布局。
- **Canvas 离屏烘焙**：图片编辑弹窗将已完成笔画烘焙至 `bakedLayer` 并以 `requestAnimationFrame` 合帧叠加当前笔画，避免大图拖动时重放全部历史路径。

## Block drag

`doc-model.mjs` 复用 `classify()` 的保守分类，只在源码行上计算：`blockAt` 给出把手所属块（标题到下一个同级或更高级标题；列表项按缩进列数含子树与惰性续行；正文为相邻的正文行；图片单行；顶格的围栏代码、引用 / Callout、表格整块，缩进的归列表项；连续的缩进代码 / Tab 知识行整段；顶格正文后紧跟的缩进行和列表（顶格的也算，可隔空行）算它的子块），`dropTargets` 列出落点（和 wolai 一样任何块都可落在任意两个顶层块之间，标题整节也是；列表项另外可落在任一列表项前或其子树后并带该项的缩进前缀），`moveBlock` 产生新文本：先移除块并把留下的两个分隔空行并成一个，再按落点补空行，列表项按目标前缀改写缩进。都是纯函数，核心测试覆盖。

`block-drag.mjs` 是独立 ViewPlugin：鼠标在编辑器里移动时按高度（`lineBlockAtHeight`，折叠的标题和图片组件都算一行）找块，把手放在 `.cm-editor` 内、块首行的高度上；横向所有块同一列（正文起点左边 48px，让开 Obsidian 的折叠箭头），不随缩进和种类变化。单击把手（没移动）在块首行派发 contextmenu 打开 Obsidian 的菜单（图片取 img），和 wolai 单击把手出块菜单一致。按下把手后 pointer capture，移动超过 4px 显示整块卡片挂在鼠标下方，原位置变淡，只在编辑器可见区域（滚动区 ∩ 可视窗口）里按落点的行顶和缩进 x 选最近的一个（都不在屏幕上时不选，松手即取消），画落点线和被拖块的浅底；靠近滚动区上下边缘逐帧滚动。松手时原文未变才写：取前后公共部分，只替换中间一段，一次事务一次撤销，并在新位置短暂高亮；原来折叠的标题用 `@codemirror/language` 的 `foldEffect` 重新折叠（Obsidian 提供该模块，构建时 external）。折叠区里看不见的落点不参与选择。鼠标走 pointer 事件（pointerType mouse）。触屏走 touch 事件：touchstart 记下块并计时 300ms（默认编辑器有焦点也一样，设置 `touchSelectWhileTyping` 打开时有焦点则交给系统选字），期间移动超过 10px 视为滚动放弃；到时浮起（`begin` 同鼠标，另用 `MarkdownRenderer.render` 把这一块重新排成悬浮卡片——不克隆编辑器行，它们离开编辑器就失去排版——卡片底边固定在指尖上方以免挡住落点线），浮起时把 contentDOM 的 contenteditable 暂设为 false 并清选区（取消 / 放下时恢复原值），之后 touchmove（非 passive）preventDefault 阻止滚动，捕获阶段拦下 contextmenu / selectstart 防止长按选字和菜单；touchend preventDefault 不产生点击，放下后不 focus（不弹键盘）；浮起后没拖过（离起点 ≤10px）就松手则不移动，取消后在按下的元素上派发 contextmenu，交给 Obsidian 打开平常的长按菜单（图片菜单等）。编辑器有焦点（在打字）时长按交给系统选字。只读编辑器不显示把手。

## Listening

两种朗读来源：系统声音（Web Speech API）与百度翻译朗读音频（`requestUrl` 取 MP3，`Blob` + `Audio` 播放，语速用 `playbackRate`，预取后两句，内存缓存上限 6 句，停止时清空并释放对象 URL）。“自动”在 `speechSynthesis` 不存在或首句 5 秒无声时改用百度。系统声音一次只朗读一句（`SpeechSynthesisUtterance`），读完由 `onend` 推进；系统声音的暂停 = 取消并在继续时重读当前句，避免各平台 `pause()` 行为不一；百度音频暂停后从句中继续。每次朗读带递增 token，取消产生的迟到事件被忽略；首次朗读 5 秒内既没开始也没在说话，判定设备不能发声并提示。编辑模式的当前句写进 CM6 StateField，随编辑映射；下一句开始前若笔记已改，按映射位置重新切句接着读。阅读模式用 CSS Custom Highlight API 画高亮，不改阅读 DOM；只在包含该句源码偏移的已渲染分区里查找文字（依赖 `previewMode.renderer.sections` 的 `start/end.offset`，属内部数据，缺失时退回整页查找），找不到时按行号滚动后重试。朗读位置存 `data.json` 的 `speechProgress`，加载与写入时裁剪为最近 200 篇、180 天。

## Maintenance risks

Obsidian 内部 editor DOM、表格 widget 和第三方 Excalidraw 渲染器可能改变。公共 API 优先，少量 registry/DOM 兼容点需注明版本并补实机验证。手写 Markdown 边界不能泛化为“所有格式均支持”；模糊结构保守处理。移动触控/软键盘仍需真机专项验收。
