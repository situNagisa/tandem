# 契约：模型数值改为手填优先（接口与界面）

> 本步骤的契约共四份：总览 `model-price-manual-values.md`、数据 `model-price-manual-values-data.md`、思考档位与上游规则 `model-price-manual-values-efforts.md`、接口与界面（本文）。

## 协议类型

`packages/protocol/src/model-prices.ts`：

| 改动 | 内容 |
|---|---|
| 新增 | 手填值类型 `MODEL_PRICE_CUSTOM_VERSION`、`ModelValueField`、`ModelPriceCustomEfforts`、`ModelPriceCustomEntry`、`ModelPriceCustomTable`（见 `model-price-manual-values-data.md` 的「手填值文件」） |
| 新增 | 预设类型 `ModelEffortShape`、`ModelEffortPreset`（带 `shape`、`budgets`）、`ModelEffortPresetInput`（见 `model-price-manual-values-efforts.md` 的「预设」） |
| 新增 | 档位类型 `PromptPriceTier`、`TimePriceTier`、`ModelPriceTier`（见 `model-price-manual-values-data.md` 的「官方模型表 v8」） |
| 新增 | `ModelPriceCell`、`ModelPriceCellInput`、`ModelPriceConflict`、`ModelPriceChoice`（下） |
| 改 | `ModelPriceEntry`：单价各项改为可选，`longPrompt` 删除，新增 `tiers?`；`MODEL_PRICE_TABLE_VERSION = 8`，`ModelPriceTable.defaultMaxOutputTokens` 删除 |
| 改 | `LitellmEntry.longPrompt` → `tiers?: PromptPriceTier[]`；`LitellmVendorView.others` 删除；`ModelPriceInfo.source` 注释：`custom` = 价格页手填 |
| 改 | `ModelPricePreview` 新增 `previewId: string` 与 `conflicts: ModelPriceConflict[]`；`models` 保留在响应里，写入时服务端只用 `previewId` |
| 改 | `ModelPriceRule` 的 `pages` 注释（不再「只记前两档」）；转置表的时间档写法（见 `model-price-manual-values-data.md` 的「解析规则」） |
| 不变 | `ModelEffortSpec`（官方模型表的档位）仍是 `ReasoningEffort`：官方只收六个名字 |

```ts
export type ModelPriceCell = { field: ModelValueField; tier?: string } | { effort: EffortProtocol; preset: string } | { effort: EffortProtocol; defaultEffort: true } | { effort: EffortProtocol; level: ModelEffortLevel };   // 价格页上的一个可手填格子：数值格（tier 是档位 id）、选中的预设、手填默认档、新增档位
export interface ModelPriceCellInput { model: string; cell: ModelPriceCell; value: number | ModelEffortLevel | true | null }   // 数值格：数值，清空传 null；预设：true 选中，null 取消；默认档：档位名，清空传 null；新增档位：true 添加，null 删除
export interface ModelPriceConflict { model: string; cell: { field: ModelValueField; tier?: string } | { effort: EffortProtocol; defaultEffort: true }; manual: number | ModelEffortLevel; remote?: number | ModelEffortLevel; remoteSource: 'official' | 'litellm' }   // manual：数值格是数，默认档格是档位名；remote：采用远端后这一格会生效的值，默认档格在远端没有默认档时缺省
export interface ModelPriceChoice { model: string; cell: ModelPriceConflict['cell']; choice: 'keep' | 'remote' }
export interface ModelPriceTableView extends ModelPriceTable { custom: ModelPriceCustomTable; presets: ModelEffortPreset[]; presetNotice?: string }   // GET /api/model-prices 的响应；presetNotice = 预设文件被改名保留并重建时的说明
```

`packages/protocol/src/model.ts`：

- `ReasoningEffort` 保留（官方档位名与 `off`）；新增 `export type ModelEffortLevel = ReasoningEffort | (string & {})`——六个官方名字保留字面量类型，任意名字都能通过。
- `ModelCapabilities.efforts` / `effortLabels` / `defaultEffort` 与 `ModelInfo.efforts` / `effortLabels` / `defaultEffort` 改用 `ModelEffortLevel`；会话、自动化等处存档位名的 `effort?: ReasoningEffort` 也改用它：`conversation.ts`、`session-tree.ts`、`automation.ts`、`automation-board.ts`、`exec-changes.ts`、`host-projects.ts`、`transport-model-proxy.ts`。
- `ProfileGroup` / `ProfileGroupInput` 删 `price`、`modelCapabilities`；`Profile` / `ProfileInput` 删 `modelCapabilities`（见 `model-price-manual-values-data.md` 的「分组与账号的新形状」）。
- `ModelInfo`：`contextWindowSource` 与 `maxOutputTokensSource` 改为 `'custom' | 'official' | 'litellm' | 'demo'`；删除 `inheritedContextWindow`、`inheritedContextWindowSource`、`inheritedMaxOutputTokens`、`inheritedMaxOutputTokensSource`；`LongContextChoice` 增加 `timeTiers?: true`（`threshold` 不变，见 `model-price-manual-values.md` 的「选档与计价」）。

## REST

`packages/server/src/routes/model-prices.ts`，沿用现有命名与风格；预设路由在新增的 `routes/effort-presets.ts`。

| 方法与路径 | 请求 | 响应 | 说明 |
|---|---|---|---|
| `GET /api/model-prices` | — | `ModelPriceTableView` | 官方模型表 + `custom` + `presets` + `presetNotice` |
| `GET /api/model-prices/litellm?vendorId=` | — | `LitellmVendorView` | 只有 `matches`，没有 `others` |
| `PUT /api/model-prices/vendors/:id` | `{ source?, rules? }` | `{ vendor }` | 不变 |
| `PUT /api/model-prices/custom/cell` | `ModelPriceCellInput` | `{ custom }` | 手填 / 清空一个格子 |
| `DELETE /api/model-prices/custom/vendors/:id` | — | `{ custom, cleared: string[] }` | 清空该厂商当前所有型号的全部手填内容：数值格手填值、手填默认档、新增档位、选的预设（MODEL-40）；`cleared` 是有手填值被清掉的模型名 |
| `POST /api/model-prices/vendors/:id/refresh` | `{}` | `{ preview }` | `preview.previewId` 与 `preview.conflicts` 见「刷新预览与写入」 |
| `POST /api/model-prices/vendors/:id/apply` | `{ previewId, choices: ModelPriceChoice[] }` | `{ vendor, custom }` | 见「刷新预览与写入」 |
| `GET /api/effort-presets` | — | `{ presets }` | 全部预设 |
| `POST /api/effort-presets` | `ModelEffortPresetInput` | `{ preset }` | 新增；id 由服务端生成 |
| `PUT /api/effort-presets/:id` | `Partial<ModelEffortPresetInput>` | `{ preset, affected }` | 修改；引用它的模型跟着变 |
| `DELETE /api/effort-presets/:id` | — | `{ presets, affected }` | 删除；引用它的模型的 `presetId` 一并清掉 |

`affected: Array<{ model: string; protocol: EffortProtocol; reason: 'preset-removed' | 'default-removed' }>`：`preset-removed` = 预设被删、这个模型的预设引用没了；`default-removed` = 预设改过之后这个模型的手填默认档不在档位列表里了（不自动清掉，见 `model-price-manual-values.md` 的「已知取舍」）。

- 预设校验（失败 400）：`name` 去空白后非空、不超过 40 字；`levels` 非空、不重复，每项符合档位名规则；`labels` 的键必须在 `levels` 里，值非空、不超过 40 字；`shape` 是三种之一；`budgets` 只在 `anthropic-budget` 下出现，且每个不是 `off` 的档位都有（正整数）。`PUT` 是补丁：没给的字段不变，给了 `levels` 时不在新 `levels` 里的 `labels` / `budgets` 键丢掉，校验作用在合并后的结果上。id 不由请求指定；预设不存在 → 404，`预设不存在`。
- `PUT /api/model-prices/custom/cell` 的校验（失败 400，`{ error }` 写明模型名与原因）：
  - 数值格：最大输出 / 上下文长度是正整数，单价各项是非负有限数；`tier` 不带时该模型必须有无分档单价，带 `tier` 时价格里必须有这一档。
  - 预设：`value: true` 时预设必须存在且形状与这一格的协议相符；`value: null` 取消（本来就没选也返回 200）。
  - 默认档：名字符合档位名规则且在当前档位列表里；新增档位：名字符合档位名规则且不在当前档位列表里；删除新增档位时若它正是手填默认档，手填默认档一并清空。
  - `value: null`：清空这一格，本来就没有也返回 200；模型不在官方模型表里：400，`表里没有模型 ${model}，表外型号不能在价格页手填`。
  - 档位名规则与当前档位列表见 `model-price-manual-values-data.md` 的「手填值文件」、`model-price-manual-values-efforts.md` 的「一个模型在一种协议下的档位」。

## 刷新预览与写入

刷新路由的顺序：先记下刷新前每一格会生效的远端值，再拉 LiteLLM（MODEL-36），再抓官方页面、解析、合并出要写入的模型列表，然后算冲突；预览留在服务端内存里（按 `previewId` 索引，不落盘）。

```ts
// model/conflicts.ts
export interface RemoteValue { value?: number | ModelEffortLevel; source: 'official' | 'litellm' }
export function remoteValuesBefore(): Map<string, RemoteValue>   // 刷新前每一格会生效的远端值（拉 LiteLLM 之前算）：官方模型表现有值，官方没有这一格时取 LiteLLM 当前副本；键的写法由 S1 定
export function previewConflicts(models: ModelPriceEntry[], before: Map<string, RemoteValue>): ModelPriceConflict[]   // 要写入的模型列表 → 冲突列表
export function resolveConflicts(table: ModelPriceCustomTable, conflicts: ModelPriceConflict[], choices: ModelPriceChoice[]): ModelPriceCustomTable   // 按选择改手填值，返回新的手填值表（不写盘）
```

- 冲突规则（MODEL-41）：只列这次刷新里远端值变了的手填格，同一格最多一条。
- 数值格（有手填值的）：`remote` = 写入后这一格会生效的远端值（官方新值；官方没有这一格时取 LiteLLM 这次拉到的副本）；没有手填值、`remote` 没有值、`remote` 与刷新前一样、`remote` 与手填值相等 → 不列为冲突，其余进 `conflicts`，`remoteSource` 写 `official` 或 `litellm`。
- 手填默认档：官方这次给出了默认档或默认档变了、且与手填默认档不同 → 冲突（保留手填 / 采用远端：清掉手填默认档，官方默认档生效）；刷新后手填默认档不在可选档位里（官方不再收录它，它也不是新增档位或预设档位）→ 冲突（保留：把它转成新增档位、仍是默认档 / 采用远端：清掉手填默认档，官方有默认档就用官方的，没有就是「—」）；其余情况不列为冲突。
- 预设与新增档位不参与冲突；档位格按档位 id 对应，档位 id 在新数据里不存在 → 不提，手填值留在文件里但不生效（见 `model-price-manual-values.md` 的「已知取舍」）。
- 预览：`ModelPricePreview` 带 `previewId`（服务端生成的随机串）与 `conflicts`；路由把它连同要写入的模型列表、厂商 id、当时手填值文件的 `revision` 存在进程内的表里，同一厂商再次刷新时旧的那份作废。
- `POST …/apply`（`{ previewId, choices }`）：找不到 `previewId`（没预览过、已被另一次刷新替换、进程重启）、它不属于路径里的厂商、或手填值文件的 `revision` 与预览时不同 → 409，`预览已过期，请重新刷新`；有冲突没有对应选择 → 400，`还有 N 处手填值与远端不同，没有选择保留手填还是采用远端`；`choices` 里有预览里没有的冲突 → 400，`选择与预览不一致，请重新刷新`。
- 全部选定后：先写官方模型表，再按选择改手填值（采用远端的数值格删手填值；默认档「采用远端」清手填默认档；默认档「保留」且档位已不在列表里时把它加进 `addedLevels`）并写手填值文件；官方表写成功而手填值文件写失败时返回 500 并写明，手填值保持原样，重试时冲突仍在。
- 成功返回 `{ vendor, custom }`，删掉这份预览，并清空主机的能力缓存。

## 会话提示

形状不变：`host.appendNotice(rec, text)`（`role: 'assistant'`、`notice: true` 的一条消息）。上游纠正上限后的文字照用，不加别的（{X} 是这次请求用的值 `target.outputLimit.maxOutputTokens`，{Y} 是上游给出的值 `ctx.limitCorrected`）：

> 当前请求最大输出为：{X}，上游最大输出值为：{Y}，请到"模型价格"页调整该值

`agent/turn/response.ts` 的 `announceAdjustments` 不再调用 `recordOutputLimit` 与 `notifyProfilesChanged`；`workstation/modelProxy.ts` 不再调用 `store.recordOutputLimit`（`limitCorrected` 仍回传主机用于提示）。

## 界面

`packages/web/src/`：

- 格子编辑：把 `components/session/SessionRow.tsx` 里重命名标题的内联输入抽成 `components/ui/InlineEdit.tsx`（进入编辑时聚焦并全选、Enter 或失焦提交且只提交一次、Esc 取消），会话重命名与价格页格子共用；重命名的行为、`aria-label` 与现有 e2e 断言不变。
- 价格页表格：有档位的型号占多行，每行一档，模型名 / 思考档位 / 最大输出 / 上下文长度跨行；提示长度档标区间 `[0~512k]`、`[512k~1M]`，上限取该模型生效的上下文长度，没有写 `-`；时间档标 `label`（高峰 / 低谷），悬停显示时区、星期与时间窗（如 `UTC 周一至周五 01:00–04:00、06:00–10:00`；`otherwise` 档显示「其余时间」），末尾写明「法定节假日产品无法判断，按工作日计」。
- 每个数值格显示生效值与来源：有手填 → 值后标「自定义」；否则官方值，或带 LiteLLM 标记的值（现状）；三处都没有 → `—`；点击进入编辑，提交空内容即清空手填。
- 思考档位格：下拉（`ui/MenuSelect`），选项 = 当前档位列表（预设档位或官方档位，再加新增档位），选中 = 手填默认档 ?? 官方默认档 ?? `—`；`—` 只在没有官方默认档时作为选项（选了它就是清空手填默认档），有官方默认档时选回官方默认档即清空手填；选中项不是官方默认档 → 标「自定义」。
- 下拉旁有「新增档位」（名字手写；新增档位可删除，官方档位与预设档位不能删，要改预设去「管理预设」）和「选择预设」（只列形状与当前协议相符的预设与「不使用预设」，选中后这一格标「自定义」并显示预设名）；同一页有「管理预设」：新增（选形状）、改名、改档位与显示名、预算形状下每档的预算、删除。
- 两种协议当前的档位与默认档都相同时只画一个下拉（改它等于两个协议都改：选默认档、新增档位都同时记到两个协议下；选预设只记到形状对应的那个协议下，之后这一格拆成按协议的两个下拉）；不同时按协议各一个。
- 上下文长度的选项文案「只用 200K」改为「200K」：会话菜单与分组编辑「新会话默认」两处可见文案都改，提到它的注释一并改（清单见 `model-price-manual-values.md` 的「要删掉的东西」）；会话菜单在「200K」旁按 `ModelInfo.longContext` 注明提示长度档阈值或时间档。
- 厂商页顶部：「清空手填值」按钮 → 弹确认（`ui/Modal`，说明清掉的是数值格的手填值、手动选的默认档、新增的档位、选的预设）→ `DELETE …/custom/vendors/:id`。
- 刷新预览：冲突用现有的「旧 → 新」样式展示 `手填值 → 远端值`（来源写「官方」或「LiteLLM」）；默认档的冲突展示 `手填默认档 → 远端默认档`（远端没有默认档时写「—」），「保留」旁写明「转为新增档位」；每处两个选择：保留手填 / 采用远端，还有没选的冲突时「写入」按钮不可用；写入返回 409 时关掉预览并提示「预览已过期，请重新刷新」。
- 改 / 删预设后：把响应里的 `affected` 列在价格页顶部（模型名、所属厂商、原因：预设已删除 / 默认档已不在档位列表里），点击切到那个厂商的页；列表保留到用户关掉它，或这些格子被重新设置为止。
- 模型菜单：来源标注 `custom` 显示「自定义」，`demo` 显示「内置演示」；「未收录官方价」的去向从分组自定义单价改为「模型价格」页。
