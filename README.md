# 空间工坊

本地 Owner、可选 Editor、多场景的只读 3D 监测平台。编辑器使用 Vue 3、TypeScript 和 Three.js 0.182.0，服务端使用 Fastify、SQLite 与私有文件存储；原固定机房保留为独立回归示例。

- [正式 PRD 与 24 项验收定义](docs/PRD-v1.0.md)
- [PE 操作与实测边界](docs/PE验收报告.md)
- [P0 测试报告与验收矩阵](docs/测试报告.md)
- [Scene v1 JSON Schema](packages/scene-contract/scene.v1.schema.json)
- [依赖与测试资产许可](docs/依赖许可.md)
- [原机房示例说明](apps/legacy-room/README.md)
- [早期 DCIM 体验审查](docs/DCIM体验审查.md)
- [P1 实际验收范围与证据](docs/P1验收报告.md)
- [PE15 第三类通用医疗场景实测与简明教程](docs/PE15通用医疗场景验收.md)
- [PE16 手机只读入口与桌面草稿保护实测](docs/PE16手机只读入口验收.md)
- [PE17 分步数据绑定与渐进披露实测](docs/PE17分步数据绑定验收.md)
- [PE18 分享复制与发布状态管理实测](docs/PE18分享与发布管理验收.md)
- [PE19 资产加载状态与故障恢复实测](docs/PE19资产加载可靠性验收.md)
- [PE20 WebGL 上下文丢失与恢复实测](docs/PE20WebGL上下文恢复验收.md)
- [PE21 轻量代码质量复核](docs/PE21轻量代码复核.md)
- [PE22 启动分包失败处理与待验边界](docs/PE22启动分包失败处理.md)
- [PE23 发布记录到期状态时钟](docs/PE23发布记录到期时钟.md)
- [PE24 草稿存储异常完成保护](docs/PE24草稿存储异常恢复.md)
- [PE25 智能汇报编排首个可见切片](docs/PE25智能汇报编排.md)
- [PE29 批量数据绑定复用](docs/PE29批量数据绑定复用.md)
- [PE30 批量设备清单快捷录入](docs/PE30批量设备清单快捷录入.md)
- [PE31 现场告警巡检](docs/PE31现场告警巡检.md)
- [PE32 现场巡检记录导出](docs/PE32现场巡检记录导出.md)
- [PE33 机柜/设备阵列摆放](docs/PE33机柜设备阵列摆放.md)
- [PE34 设备台账与快速定位](docs/PE34设备台账与快速定位.md)
- [PE35 场景快速标准视角](docs/PE35场景快速标准视角.md)

## 当前能力

- 上传 GLB 或包含 `.gltf`、`.bin`、PNG/JPEG 纹理的 ZIP；校验文件、依赖、尺寸与性能预算，保留原件、SHA-256、不可变资产版本和引用保护。
- 多场景创建、复制、归档、软删除与恢复；模型实例、分组、表面热点、变换、显隐、锁定、相机和环境设置。
- 停止编辑 1.5 秒后自动保存，IndexedDB 保留本地草稿；服务端 `revision`/ETag 防止静默覆盖，冲突可比较或另存副本。
- 命名版本、回滚为新草稿、项目包导出导入。项目包包含 `manifest.json`、`scene.json`、`assets/`、`templates/` 与校验和；不导出凭证或访问令牌。
- REST 集合/单设备数据源、设备档案与实例、JSON Pointer 映射、补充字段、状态规则和安全链接。后台按来源轮询，发布页通过一条 SSE 更新。
- P1 服务端只读流式接入：MQTT 按主题段映射设备，上游 SSE/WebSocket 使用集合 JSON；统一质量语义、指数退避、每设备最多 5 次/秒合并，最后访客断开后释放上游连接。
- P1 渲染增强：真实 Draco/Meshopt/KTX2 上传与 Three.js 解码、原生 `EXT_mesh_gpu_instancing`、条件化距离 LOD 和状态标签密度管理；本地生成 fixture 并进行像素视觉回归。
- P1 权限与审计：部署级多 Editor 最小权限、独立预览、Owner-only 数据源/密钥/发布/审计，以及发布会话/清单/模型/遥测/拒绝的脱敏访问日志。
- P1 发布归档与离线包：PostgreSQL 保存发布清单、S3 保存模型对象；静态 ZIP 含公开读数、模型、Viewer 与解码器，明确非实时且不含密钥或访问令牌。
- P1 模型版本差异与迁移：同根版本几何/纹理/哈希差异和左右真实预览，按对象选择性迁移当前草稿，单次撤销可恢复，命名版本和已发布快照不变。
- 不可变发布快照、随机分享令牌、撤销/过期、公开字段最小化；WebGL 不可用或上下文丢失时保留对象列表和映射数据。
- 首项目三步指引、双真实 GLB 模板、测试来源默认映射和独立发布配置；发布 Viewer 使用深色 DCIM 画布、真实状态摘要、对象详情、异常条、键盘选择与全屏/沉浸模式。
- P1 编辑增强：Shift 范围选择与 Ctrl/⌘ 追加多选、真实包围盒三轴对齐/中心等距分布、一次命令撤销，以及随场景保存并可在发布页切换的命名相机书签。

## 环境要求

- Node.js `>=22.19 <23`，npm 10+
- 自动化浏览器测试需要本机 Chrome
- 所有命令均从项目根目录执行

```bash
npm ci --no-audit --no-fund
npm run build
```

PE 在 Linux 使用 Node.js 22.24.0、npm 10.9.9、Chrome 156.0.8078.47 和 SwiftShader 验证。Node.js 24 不属于声明的受支持范围。

## 本机快速启动

终端一启动独立测试 API。它只在测试模式运行，默认监听 `127.0.0.1:8787`，重启后恢复初始数据。

```bash
npm run test-api
```

终端二启动平台。管理密钥至少 20 字符，请使用本地临时值；不要用真实业务凭证。

```bash
read -rs -p '工作区管理密钥: ' OWNER_KEY
export OWNER_KEY
export TEST_ENDPOINT=http://127.0.0.1:8787/devices
export POLL_MS=2000
npm start
```

打开 `http://127.0.0.1:8080/`，用同一管理密钥登录。原机房入口为 `http://127.0.0.1:8080/legacy-room/`。

## PE 工作台和大屏

空白场景的交付指引和「场景管理」均可创建**机房空间样板**或**泵站空间样板**。机房有 20 台独立机柜、成排设备、地坪走道与桥架。泵站有四台独立泵组、供回水管汇、两座缓冲罐和带护栏的检修平台。每个样板有预设全景和两组巡检书签。原「机房模板」「泵站模板」仍提供各三个对象的入门布局。

空间样板初始为未绑定。先选设备并配置已批准的数据源，再「测试映射」、保存和发布。本机测试 API 为泵 A/B 提供出口压力、瞬时流量和原温度字段，为缓冲罐 C 提供液位字段；PE 专项回归绑定循环泵 01、04 和缓冲罐 01，原温度回归继续使用 A/B。关掉「显示网格与展示底景」即可使用 GLB 自带地坪。几何和标记可用 `node scripts/generate-spaces.mjs` 重建，生成资产经现有 GLB 校验入库。

- 左栏可按名称或标签筛选模型。点击模型缩略图加入场景，选中后在右栏调整位置、单位、阈值和字段。设备图标标记已关联的对象，数据质量以映射测试和发布页为准。
- 点击下拉框或用 Tab 聚焦后键入筛选词，方向键选择，Enter 确认，Esc 关闭。迁移资产时可搜索对象，用空格切换复选框。清空搜索词可核对全部已选对象。
- “测试映射”显示单次采样的时间、读数和质量。修改映射后重新测试。导入项目后须重新配置来源。保存前可撤销，出现版本冲突时先比较草稿或另存副本。
- 发布页可点模型、浮签或异常条查看详情。未选中的普通未绑定模型仅保留状态点和列表项。画布最多同时显示五张浮签，优先保留选中和告警对象，重叠时可从列表访问。
- 在编辑器保存相机书签后重新发布。展示工具栏可切换书签，点击“开始巡航”绕当前目标旋转，再点击暂停。拖动画布、滚轮缩放或切换对象会停止巡航；非输入状态下按 `Esc` 也可停止巡航并保持页面和选中对象，全屏时同时退出全屏。“减少动态”跟随系统初值，开启时关闭镜头惯性并停用巡航。
- 画质按钮循环切换均衡、精细、流畅。均衡限制像素比上限为 1.25，精细使用 1.25 至 2，流畅使用 0.75 并关闭阴影。高面数场景可优先使用流畅和固定书签。
- 实时计数仅包含有效期内的实时读数。失效或断线后当前数值显示为 `—`、状态为未知；已接收后断线会保留最后成功接收时间，顶栏和页脚均可核对，恢复后刷新。离线包保留采集时数值并显示“离线快照 · 非实时”。本机 fixture 的数据始终标明测试环境。

## DCIM 大屏快速演示

以下步骤使用上述本地测试 API，所有读数都是真实 HTTP 响应；发布页会持续显示“测试环境 · 测试数据”。

1. 登录后，在右侧“完成第一个项目”选择“从机房模板开始”或“从泵站模板开始”。模板包含可编辑 GLB，不附带模拟设备读数。
2. 点击“配置首台设备”与“绑定设备”。内置测试来源已预填设备 `A` 和集合映射；点击“测试映射”，确认返回 `24.1`。需要第二台时，选择另一对象，绑定后将外部设备 ID 改为 `B`。
3. 保存后点击“预览”。对象列表支持方向键/Home/End，双击对象聚焦；`F` 或“全屏”切换展示。浏览器拒绝原生全屏时，页面会明确标记“全视口沉浸模式”，可退出或按 `Esc`。
4. 打开“发布设置”确认有效期、对象/绑定数与公开范围，再确认发布；也可沿用顶栏“发布只读版”。复制完整分享链接到新窗口打开。
5. 执行下方 `curl` 将 A 的温度改为 `41.8`，观察大读数、正常/异常摘要和底部事件条更新。浏览器回归会在 `evidence/` 生成 `pe-room-*.png` 和 `pe-pump-*.png`。

自登记客户来源不会自动套用测试设备映射；请按真实接口确认设备 ID、JSON Pointer、单位、阈值和有效期。更多取舍与限制见 [DCIM 体验审查](docs/DCIM体验审查.md)。

### 空间泵站多指标复测

专项回归使用真实本机 HTTP fixture：循环泵 01/04 分别绑定 A/B 的 `/metrics/dischargePressure`（出口压力，MPa），补充字段为 `/metrics/flowRate`（瞬时流量，m³/h）；缓冲罐 01 绑定 C 的 `/metrics/tankLevel`（液位，%）。测试通过 PUT 改值并检查轮询、SSE、浮签和详情，也分别覆盖压力、流量、液位缺字段。所有数值和阈值仅用于明确标识的测试场景，不代表客户生产配置，Viewer 不含这些行业字段的硬编码值。

新空间样板在同一发布版本上检查 1280×720、1440×900、1920×1080 和 3840×2160 布局，保留正常、告警和缺数据截图。4K 截图只证明布局，不构成目标 GPU 帧率证据。修复前独立复审见 `evidence/PE-independent-audit.md`，最新实测结果见 [PE 验收报告](docs/PE验收报告.md)。

## PE35 场景快速标准视角

Editor 的“标准视角”工具支持顶视、正视、侧视和斜俯视，可选择当前可见场景或选中对象作为适配范围。相机按真实边界、FOV 和纵横比调整距离，顶视保留防奇点偏移，空场景有明确回退。

这些按钮只进行临时透视观察，不修改默认镜头、书签或撤销历史；原全景、双击聚焦和显式保存路径不变。真实投影与界面交互待 Chrome 验收，详见 [PE35 验收记录](docs/PE35场景快速标准视角.md)。

```bash
NODE_ENV=test node --test tests/standard-view.test.mjs
npm run typecheck
```

## PE34 设备台账与快速定位

Viewer 顶栏新增“设备台账”，按当前授权空间列出对象全路径、公开别名、绑定状态、主指标、当前读数、数据质量和最后接收时间。支持独立搜索、绑定/质量过滤及摘要，点击“定位”关闭台账并定位三维对象。

台账只读公开 Manifest 与当前读数，不显示源 URL、凭证、外部设备 ID 或隐藏对象，不写后端。桌面使用语义表格，窄屏转为字段卡片。实际浏览器与定位验收待执行，详见 [PE34 验收记录](docs/PE34设备台账与快速定位.md)。

```bash
NODE_ENV=test node --test tests/device-ledger.test.mjs
npm run typecheck
```

## PE33 机柜 / 设备阵列摆放

选中带资产且未锁定的模型后，点击“阵列摆放”设置总行/列和 X/Z 间距。默认总 2×3（含原对象），列沿 +X、行沿 +Z；间距单位是米，按同一父空间内的对象锚点距离计算。对话框预览位置和新增数量，一次生成可一次撤销。

新对象保留资产、材质、旋转、缩放和父级，使用独立 ID 和确定名称，全部未绑定，可继续批量绑定。单次最多 100 个位置，并校验场景节点和三角面容量。真实机房模板草稿 API 已通过，实际 UI 与三维交互待验，详见 [PE33 验收记录](docs/PE33机柜设备阵列摆放.md)。

```bash
NODE_ENV=test node --test tests/array-placement.test.mjs
npm run typecheck
```

## PE32 现场巡检记录导出

Viewer 的“越限与数据质量”区域可一键导出当前巡检快照 CSV。巡检中导出当前队列，退出后导出当前空间、搜索和筛选范围；摘要与明细包含真实异常、质量、单位、原因及采集/接收/导出时间。无异常也生成真实 0 计数摘要，无数据和失联明确标记。

文件使用中文文件名、UTF-8 BOM 和 CSV 公式注入防护，仅在本地生成，不写服务端确认或历史记录，不导出源 URL、凭证或隐藏对象。实际浏览器下载与 Excel/WPS 打开待验，详见 [PE32 验收记录](docs/PE32现场巡检记录导出.md)。

```bash
NODE_ENV=test node --test tests/inspection-export.test.mjs tests/inspection.test.mjs
npm run typecheck
```

## PE31 现场告警巡检

Viewer 的“越限与数据质量”区域新增“定位最高优先级异常”。值守人员可按真实严重度和数据质量顺序巡检，查看当前第几项/总数、严重度、质量和读数，并用上一项/下一项定位对象。当前异常恢复后自动转到剩余项，全部恢复显示空队列。

进入巡检会保存原相机、空间、搜索、筛选和选中状态，退出或 Esc 恢复；巡检与巡航、汇报和专题互斥。功能只读现有可见对象与实时数据，不写告警确认状态。真实浏览器验收待执行，详见 [PE31 验收记录](docs/PE31现场告警巡检.md)。

```bash
NODE_ENV=test node --test tests/inspection.test.mjs
npm run typecheck
```

## PE30 批量设备清单快捷录入

“批量复用数据绑定”对话框可展开“从表格快捷填充”，粘贴两列：目标对象全路径或唯一名称、外部设备 ID。支持标题行和空行；同名对象必须写完整路径。逐行预览匹配、歧义、受保护、重复和非法状态，全部通过后才填入原表单，仍需用户确认应用。

快捷填充不修改 PE29 的草稿写入与一次撤销路径，错误时保留手动内容。真实泵组场景已验证两列解析到草稿 API 200；真实剪贴板和浏览器交互待验，详见 [PE30 验收记录](docs/PE30批量设备清单快捷录入.md)。

```bash
NODE_ENV=test node --test tests/binding-reuse.test.mjs
npm run typecheck
```

## PE29 批量数据绑定复用

在已配置对象的“数据绑定”页点击“批量复用数据绑定”，可全选或复选多个未绑定、未锁定的模型和非继承热点。每个目标分别填写必填外部设备 ID；ID 不得与源设备或本批其他目标重复。对话框显示数据源、主/附加字段和映射路径，应用后各绑定均为待测试，可一次撤销。

批量命令先完整校验，再一次生成新 Scene，不覆写已有绑定，不复制凭证、源身份、说明、链接或验证结果。真实模板上的单目标和批量草稿 API 已通过；实际界面与 Ctrl+Z 待 Chrome 验收，详见 [PE29 验收记录](docs/PE29批量数据绑定复用.md)。

```bash
NODE_ENV=test node --test tests/binding-reuse.test.mjs
npm run typecheck
```

## PE25 智能汇报编排

相机书签可按顺序作为汇报站点。Editor 的“相机书签”菜单可为每站填写可选重点讲解和 2–60 秒停留时间，默认 5 秒；旧书签无需迁移。保存并重新发布后，配置进入不可变只读清单。

Viewer 点击“汇报演示”自动按顺序切换镜头，可暂停/继续、手动前后切站；末站停止，可重新演示。结束演示或按 Esc 恢复进入前相机，演示与环绕巡航互斥。实际浏览器验收仍待执行，详见 [PE25 验收记录](docs/PE25智能汇报编排.md)。

```bash
NODE_ENV=test node --test tests/story-playback.test.mjs tests/p1-editor.test.mjs
npm run typecheck
```

## PE20 WebGL 上下文恢复

真实上下文丢失会停止巡航和 RAF、隐藏失效画布并保留设备列表、实时读数和告警。手动恢复复用原引擎、相机和选中状态；初始化异常仅提供显式重试，不自动循环重载。不支持测试扩展的浏览器不宣称可主动恢复。

```bash
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test --test-concurrency=1 --test-name-pattern='PE20|AC-21' tests/render.e2e.mjs
```

已实测 Chrome 真实 lost/restore、丢失期间实时告警、相机与未保存草稿保留、390 及离线回归，详见 [PE20 验收报告](docs/PE20WebGL上下文恢复验收.md)。

## PE19 资产加载可靠性

画布明确区分加载中、部分模型失败、全部失败、重试和加载完成。失败时保留合法设备列表、实时读数、告警和已加载模型；“重试失败模型”只重建失败资产，成功后清除对应错误，不刷新场景或产生业务写请求。

```bash
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test --test-concurrency=1 --test-name-pattern='PE19|AC-21' tests/render.e2e.mjs
```

实测特定 GLB 失败后恢复、失败期间实时告警、共享资产多实例、390 布局和编辑草稿保留，详见 [PE19 验收报告](docs/PE19资产加载可靠性验收.md)。

## PE18 分享与发布管理

发布成功后可用明确按钮复制只读链接；剪贴板失败时聚焦并全选链接供手动复制。分享区和发布记录使用真实截止时间与撤销元数据，分别标明有效、已过期和已撤销。记录不显示或重建旧令牌，服务端访问与撤销权限保持不变。

```bash
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test tests/sharing.e2e.mjs
```

已实测复制/失败回退、桌面与 390 首次打开、撤销/过期 403 和 Editor/访客权限隔离，详见 [PE18 验收报告](docs/PE18分享与发布管理验收.md)。

## PE17 分步数据绑定

Editor 数据绑定按“选择来源与设备 → 填写读数与显示 → 测试真实映射”组织。高级路径、有效期、详情和规则使用原生展开区，已有非默认设置显示“已配置”；错误和真实诊断结果保持可见，样本仍只含已映射路径。

```bash
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test tests/editor-steps.e2e.mjs
```

集合/单设备、错误纠正、复杂规则保存重载及既有绑定回归均已实测，详见 [PE17 验收报告](docs/PE17分步数据绑定验收.md)。

## PE16 手机只读与桌面搭建

首次以不超过 950 px 的窄视口打开根搭建入口时，只显示“请用电脑搭建，手机请打开已发布的查看链接”，不加载 Editor 或请求管理 API。合法 `?view` 与 `?offline` 继续进入 Viewer，服务端鉴权不变。已进入的桌面 Editor 不随 resize 卸载，未保存草稿继续保留。

```bash
npm run typecheck
npx vite build apps/studio
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test --test-concurrency=1 tests/mobile-entry.e2e.mjs tests/offline.test.mjs
```

实测覆盖无/错误令牌 403、手机真实读数与告警、390 离线查看、旋转缩放和桌面草稿恢复。截图写入 `evidence/pe16-*.png`，详见 [PE16 验收报告](docs/PE16手机只读入口验收.md)。

## PE15 第三类通用场景验收

门诊楼层场景使用五份原创合成 GLB 和独立本地 REST fixture，从空场景经真实 Chrome UI 完成 10 个对象、2 个分组、4 个不同设备绑定、预览和不可变发布。医疗名称、字段和阈值只存在于测试 fixture 与专项测试，不进入通用引擎或 Viewer。

```bash
node scripts/generate-clinic.mjs
npm run build
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test tests/clinic.e2e.mjs
```

测试自动启动和清理随机端口的本机服务，截图写入 `evidence/pe-clinic-*.png`。实际配置、异常恢复、手机布局、实拍索引及未验证边界见 [PE15 验收与教程](docs/PE15通用医疗场景验收.md)。

## 从模型到实时发布

1. 在“模型库”导入 `packages/test-fixtures/vessel.glb`，两次点击缩略图加入场景。分别命名北罐、南罐，将位置 X 设为 `-1.5`、`1.5`，可直接输入移动、旋转和缩放数值。
2. 选中北罐，打开“数据绑定”并绑定设备。使用下列映射，然后点击“测试映射”检查真实 HTTP 状态、耗时和脱敏字段样例。

| 表单 | 示例输入 |
| --- | --- |
| 外部设备 ID | `A` |
| 集合路径 | `/items` |
| 设备 ID 路径 | `/id` |
| 时间路径 | `/time` |
| 读数字段路径 | `/metrics/temperature` |
| 卡片标题、字段标签、单位 | 北罐监测、进水温度、`°C` |
| 字段类型、越限 ≥、有效期秒数 | 数值、`35`、`3600` |

3. 等待自动保存，或点击“保存”。刷新后检查对象与绑定；命名版本和发布记录位于左侧下方。
4. 点击“发布只读版”，复制完整链接并在另一窗口打开。初始值应为 `24.1`、状态正常。
5. 通过真实测试 API 改值，发布页应在轮询后自动显示 `41.8` 和越限。

```bash
curl -X PUT \
  -H 'Content-Type: application/json' \
  -d '{"temperature":41.8}' \
  http://127.0.0.1:8787/__test__/devices/A
```

测试 API 还支持缺字段、非法 JSON、401、429、500 与慢响应路径，具体回归由 `tests/platform.e2e.mjs` 执行。

## 项目迁移

在“场景管理”中导出或导入项目包。导入会校验 Schema、摘要、资产版本谱系与 ID 冲突，并创建独立场景。

所有导入绑定都会清除原 `sourceVersion`，界面显示“待配置凭证”。重新选择本实例已批准的数据源，按需要录入凭证并测试映射后才能发布；系统不会沿用导出来源自动连接上游。

## 正式 REST 来源与凭证

`TEST_ENDPOINT` 是固定本机测试入口。通过 UI“管理数据源”登记其他本地测试来源时，改用部署级 `REST_ALLOWLIST` 精确声明端点、模式和解析地址。例如：

```bash
export REST_ALLOWLIST='[{"endpoint":"http://127.0.0.1:8787/devices","mode":"collection","addresses":["127.0.0.1"]}]'
export SOURCE_MASTER_KEY='替换为 Base64 编码的 32 字节本地测试主密钥'
npm start
```

`mode` 可为 `collection` 或 `device`；单设备端点必须把 `{deviceId}` 作为独立路径段。需要 Bearer 凭证的来源还需配置 `SOURCE_MASTER_KEY`，服务端使用 AES-256-GCM 加密保存。重启后必须复用同一主密钥，主密钥不应写入仓库、Scene JSON 或项目包。

默认只允许明确批准的目标，禁止重定向和未批准地址。管理接口要求同源 `X-Studio: 1`，发布访客不能访问管理 API、数据源配置或审计日志。

## P1 角色与审计

Editor 由部署者通过本地环境配置，不提供用户管理 UI。ID 唯一，密钥至少 20 字符，仅使用本地临时值：

```bash
export EDITORS='[{"id":"alice","key":"替换为至少20字符的本地Editor密钥"}]'
```

| 角色 | 实际权限 |
| --- | --- |
| Owner | 全部场景/资产能力，以及数据源、密钥、发布/撤销、审计和发布访问日志 |
| Editor | 场景、资产、设备档案/绑定、命名版本、导入导出和独立预览；不可管理数据源/密钥、发布/撤销或查看审计 |
| 发布访客 | 仅指定发布版本的场景、模型、公开字段和遥测，不可访问管理 API |

- 不同 Editor 的预览按会话隔离，直接请求他人预览也会得到 403。隐藏按钮不是权限边界，所有 Owner-only API 均在服务端再次检查。
- Owner 顶栏“审计日志”可切换管理审计和指定发布访问日志，最多显示最近 50 条。记录事件、结果、角色、时间、目标摘要和 IP 摘要，不记录令牌、密钥或原始 IP。
- 公开访问覆盖会话交换成功/拒绝、清单、模型、遥测打开和权限/撤销拒绝。`008.sql` 增量加入角色与 IP 摘要，旧记录默认 Owner。
- 这是基础操作审计，不含组织/项目级 RBAC、SSO、审计防篡改、保留策略或 SIEM；这些属于后续商业化工作。

真实双角色演示：`CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" NODE_ENV=test node --test tests/roles.e2e.mjs`。

## P1 流式数据源

部署级 `REST_ALLOWLIST` 沿用原变量名，并为每种目标增加 `protocol`（默认 `rest`）。MQTT 的只读用户名也放在部署规则中，密码通过 Owner 的“上游凭据”输入并加密保存：

```json
[
  {"endpoint":"mqtt://127.0.0.1:1883/devices/{deviceId}/telemetry","mode":"device","protocol":"mqtt","username":"reader","addresses":["127.0.0.1"]},
  {"endpoint":"http://127.0.0.1:8787/sse","mode":"collection","protocol":"sse","addresses":["127.0.0.1"]},
  {"endpoint":"ws://127.0.0.1:8787/ws","mode":"collection","protocol":"ws","addresses":["127.0.0.1"]}
]
```

- MQTT 单设备模式要求主题中恰好一个 `{deviceId}` 独立段，每条消息是该设备的单个 JSON 记录；设备 ID 来自主题，不再读取 `deviceIdPath`。集合模式与其他协议沿用 `itemsPath/deviceIdPath`。
- SSE/WS 当前仅接受集合 JSON 消息。平台只在服务端订阅/接收，不提供 MQTT 发布、上游写命令或设备控制。
- 每设备输入按 200ms 合并，发布 SSE 按 250ms 合并；断线指数退避，401/403 至少等待 30 秒。最后访客断开后关闭上游，重启后等待新消息，不把旧值标为实时。

以下命令会自动启动并关闭本机真实 Aedes/SSE/WS fixture，无需安装 Broker 或系统服务：

```bash
NODE_ENV=test node --test tests/streaming.test.mjs tests/streaming-integration.test.mjs
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" NODE_ENV=test node --test tests/streaming.e2e.mjs
```

## P1 发布归档与离线包

发布归档只覆盖不可变发布快照，主工作区继续使用 SQLite；不提供业务设备数据库连接器。PostgreSQL 保存公开清单，S3 保存 GLB，二者需同时配置才启用归档：

```bash
export ARCHIVE_POSTGRES_URL='postgresql://user:password@127.0.0.1:5432/space_workshop'
export ARCHIVE_S3_BUCKET='space-workshop-releases'
export ARCHIVE_S3_REGION='us-east-1'
# 可选 S3 兼容端点与标准 AWS 环境凭证，均不写入仓库
export ARCHIVE_S3_ENDPOINT='http://127.0.0.1:9000'
```

Owner 可请求 `POST /api/manage/releases/:id/offline` 获取 ZIP。包含 Viewer、公开清单、静态读数、GLB、解码器和 SHA-256 校验和，不含数据源地址、密钥、Cookie 或访问令牌。相同 ID 与内容的归档幂等，同 ID 不同内容会拒绝，防止覆盖历史。

```bash
curl -X POST -H 'X-Studio: 1' --cookie 'studio=替换为本地Owner会话' \
  -o .storage/space-workshop-offline.zip http://127.0.0.1:8080/api/manage/releases/替换发布ID/offline
unzip .storage/space-workshop-offline.zip -d .storage/offline-demo
node scripts/offline-server.mjs .storage/offline-demo
# 打开 http://127.0.0.1:8081/?offline=1
```

离线 Viewer 显示“离线快照 · 非实时”，不会建立 EventSource 或访问发布 API，后续上游变化不会更新读数。由于 worker 与浏览器安全限制，请通过静态 HTTP 打开，不承诺 `file://` 直开。可用 `checksums.json` 校验包内文件。

实测命令：`CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" NODE_ENV=test node --test tests/archive.test.mjs tests/offline.test.mjs`。测试使用 PGlite 的真实 PostgreSQL 引擎和本地签名 S3 协议 fixture；外部 PostgreSQL TCP、MinIO/云 S3、TLS 与跨系统原子性未验证。

## P1 模型与性能演示

Draco、Meshopt、KTX2 和原生实例化 fixture 都由仓库内的真实几何/纹理生成，无外部模型或 CDN。可重复生成并运行上传、视觉与性能验收：

```bash
node packages/test-fixtures/compressed.mjs
node scripts/basis-worker.mjs
NODE_ENV=test node --test tests/compressed.test.mjs tests/performance.test.mjs
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" NODE_ENV=test node --test --test-concurrency=1 tests/compressed.e2e.mjs tests/performance.e2e.mjs
```

- 实例化使用资产自带的 `EXT_mesh_gpu_instancing`，整批作为一个业务对象选择和编辑；不会自动合并未知模型的独立场景节点，内部实例不单独绑定设备。
- 场景有至少 12 个模型时才创建距离 LOD。非索引几何先焊接，只有 Float32、非 morph 且减面收益明确的网格在 25 米外切换；其他输入保留原网格。首次处理有 CPU 成本，不等同于真实 GPU 帧率承诺。
- 展示模式超过 24 个状态标签时，选中/异常优先，其余按相机距离补足；对象列表、绑定、SSE 和详情始终保留全部对象。业务热点不由此规则隐藏。
- 解码器全部随应用本地提供。主页面禁止 JavaScript eval，仅官方 KTX2 静态 worker 的独立 CSP 允许 Basis embind 必需的动态代码生成。

## P1 模型版本差异与迁移

模型库中同一资产根有多个版本时，展开资产并点击“版本差异”：

1. 选择来源/目标版本，左右查看两个真实 GLB 的尺寸、三角面、Mesh、材质、纹理和 SHA-256。
2. 勾选当前草稿中使用来源版本的对象，点击“迁移所选对象”。API 只允许同根版本和当前草稿对象，并使用 revision 防止并发覆盖。
3. 返回的 Scene 只更新当前草稿，单次“撤销”可恢复整次迁移。命名版本和已发布快照保持原资产 ID，必须重新发布才会更新访客内容。

对应 API 为 `GET /api/manage/assets/:root/diff?from=...&to=...` 与 `POST /api/manage/assets/:root/migrate`。跨根、空选择、重复/非当前对象及旧 revision 均拒绝。差异是元数据与视觉对照，不是拓扑级语义比较。

实测命令：`CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" NODE_ENV=test node --test tests/asset-diff.test.mjs tests/asset-diff.e2e.mjs`。

## 复测

Linux 上安装 Chrome 和中文字体后，在项目根目录使用 Node 22 运行

```bash
export CHROME_BIN="$(command -v google-chrome)"
npm run ci
NODE_ENV=test node scripts/verify-import.mjs
```

若 Linux 纯 headless 无法创建 WebGL，可在已安装 Xvfb 的环境使用 Chrome 有头模式和显式 SwiftShader，避免把显示上下文故障误判为产品回归：

```bash
export CHROME_HEADED=1 CHROME_SWIFTSHADER=1
xvfb-run -a npm run ci
```

macOS 本机 Chrome 示例：

```bash
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
npm run ci
NODE_ENV=test node scripts/verify-import.mjs
```

`npm run ci` 依次执行类型检查、legacy/studio 生产构建、Node 单元与 HTTP 集成测试、串行 Playwright E2E。补充脚本通过真实 UI 导入含来源的项目包，检查目标场景回读、待配置状态和发布阻断。截图及日志写入 `evidence/`。

P0 的 24 项逐条证据见 [测试报告](docs/测试报告.md)。DCIM 增量最终 `npm run ci` 为 27 项单元/集成和 32 项 E2E 全通过（59/59），见 `evidence/final-ci-dcim.log`；双场景与编辑证据见 [体验审查](docs/DCIM体验审查.md)。P1 最终 `npm run ci` 为 52 项单元/集成和 38 项 E2E 全通过（90/90），见 `evidence/final-ci-p1.log` 与 [P1 验收报告](docs/P1验收报告.md)。PE 接管复核最终 `npm run ci` 为 52 项单元/集成和 40 项 E2E 全通过（92/92），原始日志与 1080p 截图随证据 ZIP 交付，见 [PE 验收报告](docs/PE验收报告.md)。早期 `evidence/final-ci.log` 与 `evidence/import-pending.log` 保留为 P0 基线记录。

## 存储与运行边界

- 默认数据目录为 `.storage/`，包含 SQLite 与私有模型文件。备份和迁移运行数据时保留整个目录；源码 ZIP 不包含该运行目录。
- 单 Fastify 写实例。资产单文件上限 12 MiB、20 万三角面/60 万顶点，模型卷 256 MiB；单场景最多 50 个实例、150 万面。纹理最长边 4096 px，总像素不超过 3200 万。
- 支持自包含静态三角网格、PNG/JPEG/KTX2 纹理及批准的 Draco/Meshopt/量化/原生实例化扩展；拒绝外部 URL、未知扩展、稀疏访问器、骨骼和非三角 primitive。动画只统计，不自动播放。
- 轮询周期 2–60 秒，默认 10 秒；请求超时 5 秒、响应上限 1 MiB，同源串行、全局最多 4 个上游请求。失败退避，401 至少等待 30 秒。
- 分享令牌有效 1–30 天，数据库只存摘要；URL fragment 换取 30 分钟 HttpOnly 会话。会话保存在内存中，重启后可重新打开原始分享链接。
- 这是只读监测工具，提供服务端 MQTT/SSE/WS 只读接入；不提供设备写入、远程控制、数据库连接器或多人实时协作。

## 尚未完成的外部验证

- 本机没有可用 Docker CLI，Dockerfile 的镜像构建、容器启动与容器重启均未验证。
- 没有至少两名非作者完成 30 分钟上手任务，AC-24 未验证。
- Chrome 使用 SwiftShader 软件渲染；真实 GPU、60 秒 P95 帧耗时、100 设备负载和长期内存趋势未验证。

原基线仓库未发现 LICENSE，再分发前请核对 [许可清单](docs/依赖许可.md)。
