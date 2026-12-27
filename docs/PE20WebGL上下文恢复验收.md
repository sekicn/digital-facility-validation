# PE20 WebGL 上下文丢失与恢复验收

2026-12-27 · 分支 `feat/pe-product-polish` · 第 19 项基线 `cfe4837372e28ca6c114ddc3ae8de8e467f5c964`

## 实际改动

沿用现有 Three.js 引擎和监听器生命周期：

- `webglcontextlost` 调用 `preventDefault()`，停止 RAF、禁用控制并停巡航；Canvas 明确提示三维上下文中断，列表、读数和告警继续可用。
- 新增真实 `webglcontextrestored` 监听，在原引擎内恢复控件和绘制，不重建场景、相机、模型、选中状态或遥测连接。
- “恢复 3D 显示”使用初始化时保存的 `WEBGL_lose_context` 扩展引用。Chrome 在上下文丢失后再 `getExtension()` 会返回 `null`，实测定位后改为复用原引用。
- 不支持主动恢复时明确提示，不显示假成功；只有真实 restored 事件才清除故障状态。
- 初始化异常提供“刷新并重试 3D”，只响应用户点击，不自动循环重载。
- 丢失状态隐藏失效 Canvas 的白色区域，保留同一 DOM 供恢复；设备列表和恢复按钮保留。

没有新增引擎、依赖、行业分支或权限路径。

## 真实 Chrome 实测

环境为 macOS 27.3、Apple M1、Node.js 22.24.0、Google Chrome 159.0.8154.113，有头模式，使用 Studio 生产构建。

| 用例 | 实际结果 |
| --- | --- |
| 真实丢失 | 通过 Chrome 的 `WEBGL_lose_context.loseContext()` 触发；显示明确告警和恢复操作，巡航停止、画布工具 inert、失效画布不再呈现白屏。 |
| 丢失期间数据 | 真实 PUT 将读数改为 39.5 °C，详情和异常事件更新，质量保持 live；合法列表、选中和原 SSE 保持。 |
| 手动恢复 | 点击“恢复 3D 显示”后真实 restored 事件触发，浏览器 `isContextLost=false`；原模型、选中和数据保留，工具恢复可用。 |
| 无叠加运行 | 恢复前后只有一个 Canvas 和一条活动 SSE，遥测打开计数不增加，没有管理写请求或自动重载。 |
| 相机/草稿 | 编辑器在保存失败的未提交草稿下执行真实丢失/恢复；恢复后草稿名称不变，同一 Canvas 前后像素完全一致，直接证明相机、模型和选中状态保留。 |
| 初始化异常 | 通过页面初始化脚本拒绝 WebGL getContext，保留真实 24.1 °C 和列表；首次只有 1 次导航。用户允许后点击一次手动重试，恢复模型 1/1，导航总数为 2，之后不继续刷新。 |
| 390 与正常场景 | 恢复后 390 无横向溢出，模型和读数正常；正常初始加载包含在所有用例前置路径。 |
| 既有降级/离线 | AC-21 初始化禁用和资产失败用例通过；离线静态读数、模型、搜索、非实时标记及无 API 连接回归通过。 |

PE20 用例 **3/3** 通过；与 AC-21 联合定向回归 **7/7** 通过；离线 **1/1** 通过。均零失败、零跳过，浏览器未处理异常和意外 404 为 0。`typecheck` 与 Studio build 通过。

## 真实截图

本地 `evidence/`，按仓库规则不入 Git：

- `pe20-context-lost-1440.png`：真实上下文丢失后的数据保留和恢复操作。
- `pe20-context-restored-390.png`：390 下恢复后的模型和实时读数。
- `pe20-webgl-init-fallback-1440.png`：初始化失败的列表降级与手动重试。

## 未验证项

- 已验证 Chrome 159 的测试扩展丢失/恢复，不声称不支持该扩展的浏览器也可主动恢复。
- 未覆盖真实 GPU 驱动崩溃、显卡重置、实体手机 GPU、系统休眠或长时间运行稳定性。
- 初始化恢复使用确定性 WebGL 拒绝脚本和一次手动重载；未覆盖所有显卡/浏览器组合的初始化错误。
- 未重复全量 CI、制作交付包或部署。

## 复现

```bash
npm run typecheck
npx vite build apps/studio
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test --test-concurrency=1 --test-name-pattern='PE20|AC-21' tests/render.e2e.mjs
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" CHROME_HEADED=1 NODE_ENV=test node --test tests/offline.test.mjs
```
