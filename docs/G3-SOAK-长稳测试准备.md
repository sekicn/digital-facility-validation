# G3-SOAK 长稳测试准备

## 范围与结论

基线为 `558b65b7f44e0c4ba79961888d41a742248a5fed`。本步只准备可复现、低资源、可恢复的无人值守长稳测试脚本，并完成短时真实墙钟 pilot。**没有运行 24 小时正式长跑，没有宣称 G3 长稳关闭，没有实机 4K 性能证据，G5 未启动。**

交付物：

- `scripts/soak-terminal.mjs`：真实 Chrome、临时 SQLite、合成 REST、受管终端、资源采样和可恢复检查点。
- `tests/terminal-fixture.mjs`、`tests/terminal-loop-fixture.mjs`：增加可选临时目录、确定性测试密钥和任务拥有的 `restart()`，供隔离重启使用，既有短测试接口保持兼容。
- 本文件及 `evidence/g3-soak/` 的真实日志、进度 JSON 和截图。

没有修改终端产品实现、真实数据库、现有 8080/8787、主工作区 `dist`、操作系统电源/安全设置或生产发布。

## 隔离与资源安全停止条件

脚本默认使用单一 headless Chrome、单终端、390×844 轻量视口，3D 默认关闭，仅在每个采样窗口开启约 2 秒；不使用高并发或持续全分辨率软件渲染。应用和 REST 均监听 `127.0.0.1` 随机端口，数据库和进度只写任务拥有的临时目录。

| 条件 | 停止阈值 | 实测与动作 |
| --- | --- | --- |
| 任务进程 RSS | > 2048 MiB | 本次最高约 763 MiB，未触发；超限即停止并清理。 |
| 任务子进程 CPU 合计 | > 150% | 本次样本约 7–19%，未触发。只统计本进程及后代进程。 |
| 渲染帧时 P95 | > 250 ms | 本次约 16.7–16.8 ms，未触发；只评价采样环境，不推广到实机 GPU。 |
| 证据目录 | > 64 MiB | 本次约 1–2 MiB，未触发。 |
| 可用磁盘 | < 1024 MiB | 实测约 68 GiB 可用，未触发。 |
| `STOP` 文件 / SIGINT / SIGTERM | 用户请求 | 写入 `stopped`，只关闭本任务拥有的应用、Chrome 和 REST 子进程，不结束其他应用。 |
| 资源/隔离不足 | 任一断言失败 | 写入 `failed` 和实际错误，保留进度供恢复，不包装成通过。 |

进度使用 `.part` 文件写入、`fsync` 后原子重命名。`running/paused/completed/failed/stopped` 分开记录；所有进度含 `g3Closed:false`。不会自动启动正式 24 小时模式：未设置 `SOAK_CONFIRM_24H=1` 时直接以退出码 2 拒绝，见 `evidence/g3-soak/full-guard.log`。

## 可恢复的 24 小时执行流程

`SOAK_MODE=full` 使用真实墙钟和以下时间表，禁止用虚拟时钟代替：

1. **0 秒**：创建隔离应用和受管终端，配对并建立唯一 SSE；采集首次真实 rAF 和渲染资源。
2. **每 30 秒**：用受控 REST PUT 改变温度，确认可见读数沿 SSE 更新，检查无提示停更。
3. **每 15 分钟**：记录内存、真实帧时、活动 SSE、累计流请求、几何/纹理和证据磁盘；采样后关闭 3D，检查资源回落。
4. **第 1 小时**：通过真实 `PUT /api/manage/terminals/:id/authorization` 延长授权，验证新 session 与单一 SSE。
5. **第 90 分钟**：真实离线，确认清屏和 SSE=0；30 秒后恢复网络，确认重新连上。
6. **第 2 小时**：只关闭本任务拥有的应用并原地重启临时应用，导航到新随机端口，验证授权与 SSE 恢复。
7. **23 小时 59 分 45 秒**：撤销终端，验证清屏和 403；另发短授权终端，验证到期提示、SSE=0 和 410。
8. **结束**：写最终检查点和错误状态（若有），只清理本任务拥有的进程。中断后可从同一 `runId`、`startedAt`、已完成事件和 `workdir` 恢复。

恢复要求：

- `SOAK_RESUME` 指向实际检查点；`SOAK_DURATION_MS` 不得小于该检查点总目标时长。
- 已完成事件不重复执行；新进程仍重新完成必要的终端配对，不把旧浏览器 cookie 当作恢复依据。
- 进度只包含阶段、采样、路径和合成 runId，不写真实凭据、分享令牌或私有字段。

## 实际 pilot 证据

### 完整基础流程与恢复

- `evidence/g3-soak/pilot-a/progress.json`：首段真实运行 **63.627 秒**，`status=paused`，完成续期、断网恢复、服务重启和两个采样点后暂停，保留恢复依据。
- `evidence/g3-soak/pilot-f/progress.json`：后续独立进程恢复到 `completed`，完成撤销、到期与恢复后的新配对；从最初 `run.start` 到最后 `run.complete` 的真实墙钟为 **547.352 秒（约 9 分 07 秒）**，含故障诊断，不把这段过程写成精确 150 秒。
- 有效基础流程覆盖：授权续期、真实离线/恢复、应用重启、三个采样点、手动撤销、到期、STOP 安全停止及独立恢复。

实际样本：

| 采样点 | 活动 SSE / 累计流请求 | 帧时 P95 | 几何/纹理 | RSS MiB / CPU% | 证据 MiB |
| --- | --- | ---: | --- | --- | ---: |
| 0 秒 | 1 / 1 | 16.8 ms | 9 / 4 | 763 / 7.5% | 1.54 |
| 60 秒 | 1 / 4 | 16.7 ms | 9 / 4 | 582.7 / 9.8% | 1.04 |
| 120 秒 | 1 / 1 | 16.8 ms | 9 / 4 | 694.4 / 8.6% | 1.43 |

累计流请求不是并发连接数；每个有效展示阶段的活动 SSE 均为 1，采样后 canvas=0。温度实际沿 `24.1 → 27.6 → 23.8 → 24.1 → 27.6` 更新。

真实帧时来自 `requestAnimationFrame` 时间差，几何和纹理来自 Three.js `renderer.info`；任务进程内存来自 `ps -eo pid,ppid,rss,%cpu,command`，磁盘来自 `du -sk` 和 `df -k`。另记录 `process.memoryUsage().rss` 供后续对照。未预填资源值。

### 安全停止

`evidence/g3-soak/pilot-stop2/progress.json` 在真实 STOP 文件触发后记录 `status=stopped`、`elapsedMs=19048`，并输出 `cleanup.complete`。首版 STOP 曾把状态误记为 `failed`，已修正为 `stopped` 后复测。只有本任务拥有的子进程被清理。

### 诊断过程与边界

准备过程中实际发现并修正了脚本导入缺失、恢复配对跳过、恢复总时长校验、短授权对象被通用配对函数覆盖，以及诊断请求缺少 `X-Studio` 同源头。`pilot-b`、`pilot-c`、`pilot-d`、`pilot-e` 保留相应失败状态，未将其计为通过；最终以 `pilot-f` 的 completed 和 `pilot-stop2` 的 stopped 为准。

## 可复现命令

以下命令均将 Node 22 置于 `PATH` 首位，不执行全量测试。

### 隔离构建

```bash
export PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH"
stage=$(mktemp -d /private/tmp/space-g3-soak-stage-XXXXXX)
git archive HEAD | tar -x -C "$stage"
rsync -R scripts/soak-terminal.mjs tests/terminal-fixture.mjs tests/terminal-loop-fixture.mjs "$stage/"
ln -s "$PWD/node_modules" "$stage/node_modules"
cd "$stage" && npm run build
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export NODE_ENV=test
```

本次实际复用 `/private/tmp/space-g4-4b-stage-k9kjKk` 的隔离构建，未使用主工作区 `dist`。

### 首段与恢复

```bash
export SOAK_MODE=pilot SOAK_DURATION_MS=75000 SOAK_PAUSE_AT_END=1
export SOAK_EVIDENCE="$PWD/evidence/g3-soak/pilot-a"
export SOAK_STATE="$SOAK_EVIDENCE/progress.json"
export SOAK_LOG="$SOAK_EVIDENCE/soak-log.jsonl"
export SOAK_STOP_FILE="$SOAK_EVIDENCE/STOP"
cd "$stage" && node scripts/soak-terminal.mjs

export SOAK_MODE=pilot SOAK_DURATION_MS=150000
export SOAK_RESUME="$PWD/evidence/g3-soak/pilot-a/progress.json"
export SOAK_EVIDENCE="$PWD/evidence/g3-soak/pilot-b"
export SOAK_STATE="$SOAK_EVIDENCE/progress.json"
export SOAK_LOG="$SOAK_EVIDENCE/soak-log.jsonl"
export SOAK_STOP_FILE="$SOAK_EVIDENCE/STOP"
unset SOAK_PAUSE_AT_END
cd "$stage" && node scripts/soak-terminal.mjs
```

### 用户安全停止

```bash
# 在另一个终端写入 STOP；应用只清理自己的进程。
mkdir -p "$PWD/evidence/g3-soak/pilot-stop2"
touch "$PWD/evidence/g3-soak/pilot-stop2/STOP"
```

### 正式长跑仅供复核后执行

```bash
# 复核隔离环境、资源和停止方式后，才可使用：
export SOAK_CONFIRM_24H=1 SOAK_MODE=full
export SOAK_EVIDENCE="$PWD/evidence/g3-soak/full"
export SOAK_STATE="$SOAK_EVIDENCE/progress.json"
export SOAK_LOG="$SOAK_EVIDENCE/soak-log.jsonl"
export SOAK_STOP_FILE="$SOAK_EVIDENCE/STOP"
cd "$stage" && node scripts/soak-terminal.mjs
```

本次没有执行上面的正式命令。`SOAK_MODE=full` 未确认时仅验证拒绝启动，见 `evidence/g3-soak/full-guard.log`。

## 仍需现场验收

- 真实 24 小时无人值守、跨多次会话到期/续期、断网恢复、服务重启和撤销/到期拒绝。
- 实体设备、真实客户网络、温升降频及实际 4K GPU 的性能与驱动恢复；390 轻量采样不能代替这些验证。
- G5 所需客户授权温度坐标、链路来源、误差/路径报告和明确维护方，仍不具备，暂不启动。
