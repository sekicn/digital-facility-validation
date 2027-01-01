# G3-SOAK 正式运行前复核

## 范围与结论

基线为 `f0481e47a37b33d6c582e94214fee0efe3acec3a`。本次修复独立审查发现的两个确定性时间冲突，并补强连续性、资源安全和清理记录。**未运行正式 24 小时任务，未宣称 G3 长稳关闭，未启动 G5。**

本步只修改测试准备脚本、夹具、纯测试和本文。真实服务、数据库、主工作区 `dist`、生产发布、系统电源/安全设置均未改变。

## 两个时间冲突的修复

新增 `scripts/soak-plan.mjs`，把可测试的时间表生成与验证独立出来：

- full 的离线窗口固定为 `5400000–5430000ms`。只在该窗口外生成 `reading-*` 和 `sample-*`；`offline-start` 先断流，`offline-end` 恢复后才有后续真实读值。
- `revokedAt = durationMs - 15000`。所有采样严格早于该时刻，之后只允许 `revoke` 和最后的 `expire`。
- full 最后有效样本在 `85500000ms`（23 小时 45 分），随后才在 `86385000ms` 撤销；不再在撤销后打开 3D 或读值。
- `validateSoakSchedule()` 会拒绝离线采样、撤销后采样、撤销后其他工作及乱序事件，同时允许 `offline-start/end`、`revoke` 和最终 `expire`。
- `validateSoakSchedule()` 不再误把 `revoke` 自身视为非法操作；pilot 与 full 使用同一套边界判断。

`tests/soak-preflight.test.mjs` 实际 **7/7 通过**，覆盖上述时间表、阈值、连续性、电源/内存及清理行为，见 `evidence/g3-soak-preflight.log`。这些测试没有模拟 24 小时成功，也没有启动正式长跑。

## 连续活跃时间与恢复

新增 `createContinuityTracker()`：

- 使用 `Date.now()` 的真实心跳，记录 `activeMs`、实际 `lastGapMs`、`lastHeartbeatAt`、间隔列表和 `interrupted`。
- full 超过 15 秒未出现心跳即判失败，不把睡眠、断电或长中断的空档累计成连续运行。
- full 恢复若超过允许间隔，明确拒绝以连续运行名义继续；不追赶错过采样宣称 24 小时完成。
- pilot 的 `SOAK_RESUME` 保留检查点并显式记录 `recoveredFromCheckpoint` 和 `recoveryGapMs`，允许诊断恢复，不把它解释为连续 24 小时合格。
- 快照还包含采样/心跳的真实时间，便于判断实际间隔，而不是只看 `startedAt` 的总墙钟。

最终 pilot 快照：`activeMs=158568`、`lastGapMs=11320`、`interrupted=false`、`recoveredFromCheckpoint=false`、`g3Closed=false`，见 `evidence/g3-soak/preflight/progress.json`。

## 资源安全检查

- `positiveLimit()` 拒绝 NaN、Infinity、0、负值、空字符串和非数值输入，并限制阈值上限。
- `duTargets()` 同时检查临时工作目录和真实 `evidence` 目录，`sumDiskUsage()` 对两处实际用量求和，不再只测 `workdir`。
- `pmset -g batt` 必须明确显示 `Now drawing from 'AC Power'`；拔电或状态未知均安全停止。
- `memory_pressure -Q` 必须能解析真实可用内存百分比，且至少 33%；压力不足或不可确认均安全停止。
- `cleanupActions()` 收集清理错误并继续执行后续动作；主脚本将 `cleanup.failed` 写为最终 `failed`，不会静默记录为 completed。
- 只清理本任务拥有的应用、Chrome 和 REST 子进程，不结束其他应用或系统进程。

本次实测电源为 AC attached，内存压力采样约 35–40% 可用，满足阈值。样本进程 RSS 约 518–767 MiB，任务 CPU 约 5–14%，证据目录约 1–2 MiB，无资源停止。

## 实际 pilot 与 STOP

最终完整 pilot 使用真实 Chrome、临时 SQLite、随机端口和合成 REST，历时约 **161 秒**。已验证：

- 多次真实 session 续期及单 SSE；授权续期后 `streams=1`。
- 真实离线清屏和恢复，恢复后重新连上。
- 服务重启后重新登录 Owner，恢复管理权限和 SSE。
- 真实温度序列更新、rAF 帧时、`renderer.info` 几何/纹理、采样后 canvas=0。
- 手动撤销返回 403，短授权到期返回 410，最终状态 `completed`，`g3Closed=false`。

STOP 文件验证另一次真实停止：`status=stopped`、`elapsedMs=17841`、`cleanup.complete=stopped`，见 `evidence/g3-soak/preflight-stop/progress.json`。只结束本任务拥有的进程。

准备过程中的失败均保留：读值映射曾误把字符串事件 ID 当毫秒、服务重启使 Owner session 失效、到期对象曾被覆盖、诊断请求曾缺少同源请求头。均按实际原因修正，未降低权限、数值或连续性断言。

## 复核命令与证据

```bash
export PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH"
export NODE_ENV=test
node --test tests/soak-preflight.test.mjs
node --check scripts/soak-terminal.mjs
node --check scripts/soak-plan.mjs

# 真实短程 pilot，使用隔离构建。
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export SOAK_MODE=pilot SOAK_DURATION_MS=150000
export SOAK_EVIDENCE="$PWD/evidence/g3-soak/preflight"
export SOAK_STATE="$SOAK_EVIDENCE/progress.json"
export SOAK_LOG="$SOAK_EVIDENCE/soak-log.jsonl"
export SOAK_STOP_FILE="$SOAK_EVIDENCE/STOP"
cd /private/tmp/space-g4-4b-stage-k9kjKk && node scripts/soak-terminal.mjs

# 正式 guard：未确认时必须以退出码 2 拒绝启动。
export SOAK_MODE=full SOAK_EVIDENCE="$PWD/evidence/g3-soak/preflight-guard"
node /private/tmp/space-g4-4b-stage-k9kjKk/scripts/soak-terminal.mjs
```

实际证据：

- `evidence/g3-soak-preflight.log`：纯测试 7/7。
- `evidence/g3-soak/preflight/progress.json`：completed 的 pilot、采样和连续性快照。
- `evidence/g3-soak/preflight/soak-log.jsonl`：带真实时间戳的续期、断流/恢复、重启、撤销/到期、读值和资源记录。
- `evidence/g3-soak/preflight-stop/progress.json`：stopped 的安全停止记录。
- `evidence/g3-soak/preflight-guard.log`：未确认正式模式的拒绝启动。
- `evidence/g3-soak/preflight/01-connected.png`、`03-service-restarted.png`、`05-expired.png`：真实 Chrome 截图。

隔离构建目录 `/private/tmp/space-g4-4b-stage-k9kjKk`，未使用主工作区 `dist`。未重复全量测试或既有短 E2E。

## 尚未满足的现场门槛

- 真实 24 小时无人值守、跨多次会话到期/续期、断网恢复、服务重启和撤销/到期拒绝。
- 实机 4K GPU 的性能、显存与驱动恢复，以及实体设备、现场网络、温升降频。
- G5 的真实客户温度坐标、链路来源、授权、误差/路径报告和明确维护方，仍不具备，暂不启动。
