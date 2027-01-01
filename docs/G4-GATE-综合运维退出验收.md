# G4-GATE 综合运维退出验收

## 结论与范围

基线为 `a1fd7011bb6cd72bed48355126db26fc7a0f3ba4`。本步只补验并闭合 G4-4b 的 390×844 交互和同一多场景发布同时启用活动告警、历史趋势与巡检 CSV 的组合缺口。

**本验收范围内的 G4 软件切片退出条件已通过。** 这不等于解除 G3 的真实 24 小时无人值守、实机硬件门槛，也不等于满足 G5 的真实客户数据与维护责任要求。G5 未启动。

## 已验收小步证据引用

以下成果只引用原实际记录，不在本步重复整套测试：

| 小步 | 已确认的核心结果与证据 |
| --- | --- |
| G4-1 跨场景定位 | A08 取消、迟到、失败重试、返回筛选/滚动/选中/投影及撤销清屏；见 `docs/G4-1-跨场景定位验收.md`。 |
| G4-2a/2b 当前异常与顺序巡检 | 跨层当前异常、显式顺序巡检、重排/恢复后显式继续、退出恢复；见 `docs/G4-2a-跨层当前异常验收.md`、`docs/G4-2b-跨层顺序巡检验收.md`。 |
| G4-2c1/2c2 巡检导出 | 独立 CSV 许可、公开截面、服务端真实 CSV、跨 release/撤销/到期拒绝；见 `docs/G4-2c1-巡检导出权限与服务验收.md`、`docs/G4-2c2-巡检导出界面验收.md`。 |
| G4-3a/3b 活动告警 | 独立活动事件许可、公开事件键/设备/时间/等级/状态、断源质量、跨层返回和完整卡片；见 `docs/G4-3a-上游活动告警契约与服务验收.md`、`docs/G4-3b-活动告警界面验收.md`。 |
| G4-4a/4b 历史测点与趋势 | 独立历史源和许可、真实样本聚合、空桶不插值、有界请求、撤销/迟到保护及趋势交互；见 `docs/G4-4a-历史趋势契约与服务验收.md`、`docs/G4-4b-历史趋势界面验收.md`。 |

其中 G4-4a 相关回归为 78/78，G4-4b 新增趋势 Chrome 为 2/2、告警回归为 2/2、相关回归为 81/81；本步不把这些独立结果重复计为新的阶段测试。

## 本步新增组合验收

### 数据与发布

同一 Owner 发布同时开启：

- `alertEvents:true`：4 个公开活动事件、3 台设备，包含同一设备的独立事件和未授权私有事件排除。
- `history:true`：真实历史点列 `[15,20,null,40]`，4 个去重样本、完整率 75%。
- `inspectionExport:true`：实际下载当前异常 CSV，UTF-8 BOM，二层 B=66.9 °C 越限，1 个对象/1 个指标。

三类数据均来自同一受控合成 REST 上游的 `/live/devices` 与 `/history`，当前值、活动事件和历史样本分别裁剪。组合发布再次打开时三项仍全部默认关闭；历史源明确不可用时只隐藏历史入口，活动告警和 CSV 继续可用。

### 390×844 与 1080p 集成

两个尺寸打开同一发布并执行趋势、活动告警跨层定位和 CSV 下载：

- 390×844 的页面/场景 `documentWidth=390`，对话框边界 `x=15…375`；1920×1080 的 `documentWidth=1920`，对话框边界 `x=530…1390`。均无横向页面溢出。
- 390 下趋势控件纵向排列，可纵向滚动整个对话框；数据表 `clientWidth=scrollWidth=314`，无内部横向溢出。1080p 数据表为 814/814。
- 表格可聚焦滚动，命名 `role=region`，`tabIndex=0`，表头 `position:sticky`，样本时间、值、单位和空桶均完整可读。
- 活动告警标题保持一行，卡片内容无内部裁切；事件定位进入二层后选中真实公开节点，返回恢复相机、筛选及点击时实际滚动值。
- 下载文件 `390-combined-inspection.csv`、`1080-combined-inspection.csv` 仅含当前授权异常，不含内部 Scene/Device/Binding ID、源地址、JSON Pointer、凭证或分享令牌。

权限矩阵另外逐项验证：仅历史、仅活动告警、仅 CSV、全部关闭。各发布只显示对应控件，没有通过一个授权推导另一个授权。

失效与降级：

- 直接历史查询在无历史源时返回 `status=unavailable`、`points=[]`、`sampleCount=0`，不拿当前值或活动事件补造。
- 打开趋势前重新检查 capability，源被移除时不打开趋势并移除入口；capability 按既有 10 秒周期校正，恢复配置后入口可恢复。
- 延迟请求期间撤销，对话框关闭并进入访问失效页；临时库将另一发布改为过期后，历史请求为 403，页面清屏。预期的 403/502 场景响应不计为未处理异常。

## 实际缺陷与最小修复

先保留真实截图、DOM 尺寸和失败行为，再按证据修复：

1. **390 目录高度塌陷**：目录内容高 616px、容器仅 337px，设备按钮被筛选输入和场景覆盖。为窄屏目录增加纵向滚动，并让设备列表保持自身内容高度，避免 `flex` 将列表压为 0 高。桌面布局不变。
2. **历史 capability 陈旧**：同文档内修改历史端点后，旧入口仍显示。打开趋势前重新读取 capability；无源时不打开并移除入口，同时复用 10 秒同步周期校正入口状态。
3. **表格不可聚焦滚动且表头丢失**：表格容器 `tabIndex=-1`、表头非 sticky。新增命名滚动区域和 sticky 表头，保持语义表格及原有数据列。

截图：

- 修复前移动端失败：`evidence/g4-gate/baseline/reader-390-failure.png`。
- 修复后趋势：`evidence/g4-gate/fixed/390-combined-history.png`、`evidence/g4-gate/fixed/390-combined-scrolled.png`。
- 组合授权与下载：`evidence/g4-gate/fixed/390-combined-combined.png`、`evidence/g4-gate/fixed/1080-combined-combined.png`。
- 缺历史源：`evidence/g4-gate/fixed/390-no-history-source.png`。
- 撤销与到期：`evidence/g4-gate/fixed/390-revoked.png`、`evidence/g4-gate/fixed/1080-expired.png`。

测试夹具另修正了活动事件数组接入、失效坐标、公开 ID 读取、布尔/数量比较和异步渲染等待；`site.snapshot()` 的额外 session 曾触发真实 429 限流，改为直接读取发布响应中的 `document.multiScene.locations`，未提高限流或删除断言。

## 实测结果

环境：macOS、Node `v22.24.0`、真实 Google Chrome `159.0.8154.113`（headless）、390×844 和 1920×1080、临时 SQLite、随机应用与 REST 端口。隔离构建和运行目录为 `/private/tmp/space-g4-4b-stage-k9kjKk`。未操作真实数据库、现有 8080/8787、主工作区 `dist`、生产发布或部署。

| 验证 | 实际结果 | 证据 |
| --- | --- | --- |
| G4-GATE 组合 Chrome | **1/1 通过**，未处理异常/意外 404 为 0 | `evidence/g4-gate-browser.log` |
| 共享历史与视图相关测试 | **6/6 通过**，包含组合用例、G4-4b 两例及视图纯测试 3 例 | `evidence/g4-gate-history-regression.log` |
| G4-3b 告警回归 | **2/2 通过**，未处理异常/意外 404 为 0 | `evidence/g4-gate-alert-regression.log` |
| `npm run typecheck` | 通过 | `evidence/g4-gate-build.log` |
| 隔离 `npm run build` | 通过，2176 个 Studio 模块；仅有既有 chunk 大小提示 | `evidence/g4-gate-build.log` |
| `git diff --check` | 通过 | 最终提交前工作树检查 |

复现命令（Node 22 置于 `PATH` 首位）：

```bash
NODE_ENV=test node --test tests/history-ui.e2e.mjs tests/history-view.test.mjs
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
G4_4B_EVIDENCE="$PWD/evidence/g4-gate/fixed" NODE_ENV=test \
node --test --test-name-pattern="G4-GATE" /private/tmp/space-g4-4b-stage-k9kjKk/tests/history-ui.e2e.mjs
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
G4_3B_EVIDENCE="$PWD/evidence/g4-gate/alert" NODE_ENV=test \
node --test /private/tmp/space-g4-4b-stage-k9kjKk/tests/alert-events-ui.e2e.mjs
```

隔离副本中执行 `npm run build`。未执行全量 `npm test` 或全量 E2E。

## 仍未闭合的现场与硬件门槛

### G3 真实无人值守

`docs/G3-3-B08验收.md` 已证明受管终端的布局、键盘/触控、WebGL 丢失恢复、撤销与离线截止，但没有完成真实 24 小时连续运行。以下仍是开放门槛：

- 真实 24 小时无人值守、网络抖动和服务重启。
- 实体手机及现场网络。
- 实机 4K GPU 的性能、显存和驱动恢复；3840×2160 原图仅是布局证据，不是 GPU 性能证据。

### G5 所需真实客户数据与责任

G5 的温度切片、端口链路或更多行业模板必须先具备：

- 客户授权的温度测点坐标、设备位置与映射版本。
- 可核对的链路端点、连接路径和来源配置。
- 数据使用授权、允许采集的范围及脱敏边界。
- 温度误差和链路路径核对报告，以及明确的长期维护方。

这些资料不存在时，不生成温度色面、趋势线或链路连线，不进入 G5，也不以合成数据替代客户验收。

## 回退

回退本阶段独立提交即可移除窄屏目录滚动修复、capability 打开前/周期复核、表格滚动可访问性改进及本验收测试。G4-4a/4b 的服务契约、数据库版本 17 和既有发布行为保持独立。
