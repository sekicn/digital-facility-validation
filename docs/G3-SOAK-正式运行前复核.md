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

## G3-SOAK-LIFETIME（本次定向修复）

基线为 `5cc1fa4cebd8d1a7d1d7cfec136a3e44a6bed14e`。本步只修改长稳脚本、测试夹具、定向测试和本文，没有修改 `apps/server/index.mjs` 或其他生产逻辑。

### 授权寿命与实际 release

- 生产管理登录仍由 `apps/server/index.mjs` 的内存 session `Date.now()+1800000` 和 cookie `maxAge:1800` 实现，即 30 分钟；没有放宽 TTL。真实 `POST /api/login` 已核对 `Set-Cookie` 含 `Max-Age=1800`，刷新后的 Owner cookie 能继续管理请求。未等待自然 30 分钟到期。
- `renewAuthorization()`、`revokeCurrent()`、`expireAnother()` 在管理操作前调用真实 `fixture.login()`；服务重启后的既有 `login()` 保留。这样第 1 小时续期、末尾撤销和再发不依赖早已过期的 Owner cookie。
- `terminalFixture`/`loopFixture` 默认 `releaseDays=1`，只有脚本的 full 模式传 `releaseDays:2`。`pairCurrent()` 和 `expireAnother()` 显式使用 `fixture.release.id`，即本次 `publishLoop()` 返回的实际受测 release，不再使用另一个初始 release。
- 真实 API 定向测试核对该 release 的 `expires` 超过 24 小时，已配对终端续期返回的 `authorizedUntil` 不超过它；请求超过 release 有效期返回 400，撤销返回 403，短授权自然到期返回 410。终端续期的服务端钳制和默认业务规则未改。

### 连续时间与采样完整性

- `continuity.resume(previous)` 只读取 `previous.continuity.lastHeartbeatAt` 的有限数值，直接计算差值；不再读取旧 `updatedAt`，也不对数值调用 `Date.parse()`。缺失、字符串、NaN、其他无效时间和时钟回拨均拒绝。
- full 任何跨进程 `SOAK_RESUME` 都拒绝，不把中断前后的墙钟时间拼成连续 24 小时。pilot 才可恢复，并显式写 `recoveredFromCheckpoint=true`、`recoveryGapMs`。
- full 时间表校验要求每个应有点位恰好存在；`assertNoMissedSamples()` 在运行中检查采样顺序，在完成检查点检查完整采样集合。缺采样、重复/错位采样或超过心跳间隔均明确失败，不追赶补写成合格。
- 本节 full 不可恢复的规则取代准备文档中关于 full 跨进程恢复的旧描述；pilot 恢复仍仅用于诊断。

### 实际验证与资源阻塞

先写失败测试，初始新增定向测试 **0/4 通过**，随后最小修复。Node `v22.24.0`、临时 SQLite、随机端口和合成 REST 下：

| 验证 | 实际结果 |
| --- | --- |
| `node --test tests/soak-preflight.test.mjs tests/soak-lifetime.test.mjs` | **11/11 通过**（原预检 7 项 + 本次 4 项） |
| `node --test tests/terminal-loop.test.mjs` | **2/2 通过**，既有默认发布路径保持 |
| `node --check scripts/soak-plan.mjs`、`node --check scripts/soak-terminal.mjs` | 通过 |
| full 未确认 guard | 退出码 **2**，未启动浏览器或长跑 |
| 真实 Owner 登录、配对续期、release 上限、撤销、短到期 | 全部通过；不是 24 小时结果 |

本次真实 Chrome pilot 使用隔离 stage 和独立证据目录，第一次命令的 `rsync` 源路径错误未进入脚本，随后两次实际运行均在采样前触及资源保护：

- `evidence/g3-soak/lifetime-pilot/progress.json`：约 4.7 秒，`failed`，真实配对和 `streams=1` 成功，`samples=[]`；系统可用内存 **32%**。
- `evidence/g3-soak/lifetime-pilot-2/progress.json`：约 4.2 秒，`failed`，真实配对和 `streams=1` 成功，`samples=[]`；系统可用内存 **31%**。第二次运行前只读检查曾测得 41%，但实际采样仍低于 33% 阈值。
- 两次均有 `cleanup.complete=failed` 的清理记录及 `01-connected.png`；没有关闭其他应用、没有降低阈值、没有修改电源设置。原始运行日志分别为同目录 `soak-log.jsonl`。
- 既有 preflight 的 161 秒 pilot 仍是历史证据，不替代本次完整 pilot；本次没有形成新的完整 pilot 通过结论，也没有运行正式 24 小时。

测试日志：`evidence/g3-soak-lifetime-tests.log`、`evidence/g3-soak-lifetime-fixture.log`、`evidence/g3-soak-lifetime-full-guard.log`。本机实测 AC attached、磁盘约 68GiB 可用；资源不足是本次短 pilot 的明确阻塞，不能据此关闭 G3 长稳门槛。

### 复核后才可执行的正式命令（本次未执行）

以下命令仅在隔离环境、资源和停止方式复核通过后使用；`SOAK_CONFIRM_24H=1` 是显式人工确认，不是自动启动授权。full 不设置 `SOAK_RESUME`。

```bash
export SOAK_ROOT="/Users/seki/Documents/code/空间工坊-PE"
export SOAK_STAGE="/private/tmp/space-g4-4b-stage-k9kjKk"
export PATH="/Users/seki/.nvm/versions/node/v22.24.0/bin:$PATH"
export NODE_ENV=test
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export SOAK_MODE=full SOAK_CONFIRM_24H=1 SOAK_DURATION_MS=86400000
export SOAK_EVIDENCE="$SOAK_ROOT/evidence/g3-soak/full"
export SOAK_STATE="$SOAK_EVIDENCE/progress.json"
export SOAK_LOG="$SOAK_EVIDENCE/soak-log.jsonl"
export SOAK_STOP_FILE="$SOAK_EVIDENCE/STOP"
cd "$SOAK_STAGE" && node scripts/soak-terminal.mjs
```

默认资源保护为任务进程 RSS 不超过 2048MiB、子进程 CPU 合计不超过 150%、帧时 P95 不超过 250ms、证据不超过 64MiB、磁盘至少预留 1024MiB，且必须 AC 连接、系统可用内存至少 33%；不足即停止并只清理本任务进程。用户停止路径：

```bash
mkdir -p "/Users/seki/Documents/code/空间工坊-PE/evidence/g3-soak/full"
touch "/Users/seki/Documents/code/空间工坊-PE/evidence/g3-soak/full/STOP"
```

真实 24 小时、跨多次会话到期/续期、实机 4K GPU 和现场设备仍未验证；G5 继续暂停，等待复核。

## G3-SOAK-LINUX（隔离云端适配）

基线为 `faa51baad74c9806881384dff8600b2b9515aeb4`。本步只做 Linux 长稳脚本和资源保护适配、纯测试、文档及 PE 提交；没有在 Mac 再开 Chrome pilot，也没有干扰本地预览、生产服务或真实数据库。

### 平台资源契约

- Darwin 保留原有 `pmset -g batt` 的 AC 检查和 `memory_pressure -Q` 的 33% 可用内存阈值。
- Linux 只有设置 `SOAK_HOST_PROFILE=isolated-linux` 且 `CHROME_BIN` 为实际绝对路径才允许进入长稳脚本。`CHROME_BIN` 不由脚本猜测云端版本或路径，执行命令通过已安装的 Playwright 解析并用 `test -x` 核验。
- Linux 每次资源检查真实读取 `/proc/meminfo` 的 `MemAvailable`、`MemTotal`。缺失、非法单位、负值、总内存为零或可用值超过总量均安全失败；可用内存百分比低于 33% 同样停止。
- 同时读取 `/proc/self/cgroup` 及适用的 cgroup v2 `memory.max`/`memory.current`、v1 `memory.limit_in_bytes`/`memory.usage_in_bytes`。有限约束的剩余量与宿主机可用量取更严格值；`max` 和 v1 的无限制值不伪造为有限余量，非法 cgroup 数据安全失败。
- 实际读取 `/sys/class/power_supply`：空目录仅表示隔离服务器没有电池/电源设备约束；有外部供电设备时必须明确 `online=1`。仅有电池、外电离线或状态未知均停止，不把无电源设备记录成 AC。
- `ps` RSS/CPU、`du`/`df` 真实磁盘、连续性、单 SSE、权限、随机端口、STOP、full 显式 guard 和任务自有清理逻辑保持。没有降低任何阈值，也没有修改系统电源或安全设置。

### 本步实际验证

`tests/soak-linux.test.mjs` 先以 **0/5** 失败复现缺口，修复后与原预检、LIFETIME 定向测试合计 **16/16 通过**。覆盖缺失/非法 meminfo、低内存、未知电源、有限 cgroup v1/v2、正常无电源设备服务器和 Linux 主机配置。`node --check scripts/soak-plan.mjs`、`node --check scripts/soak-terminal.mjs` 及 `git diff --check` 通过。测试日志：`evidence/g3-soak-linux-tests.log`。

任务输入提供的云端预检事实为：GitHub 干净克隆 `faa51ba`、约 9.8GiB RAM/9.2GiB available、9 CPU、18GB 磁盘空闲，Node 22.24.0 官方 tar 哈希核验、`npm ci` 成功及官方 Playwright Chromium 141 真实启动。**这些不是本步重新执行的云端 Shell 结果；Linux pilot/full 仍待 Root 在隔离克隆执行，当前没有 Linux pilot 或 24 小时通过结论。**

### Linux 隔离克隆与真实 pilot

以下命令在已确认的 Linux 云端 Root shell 执行，不创建云资源、不产生额外购买。`NODE22_BIN` 必须指向已核验的 Node 22.24.0 `bin` 目录；代码使用本次推送的 PE 分支，构建只写隔离克隆的 `dist`。

```bash
export SOAK_ROOT=/root/space-workshop-g3-soak
git clone --branch feat/pe-product-polish https://github.com/sekicn/digital-facility-validation.git "$SOAK_ROOT"
cd "$SOAK_ROOT"
git rev-parse HEAD
export NODE22_BIN=/path/to/verified-node-22.24.0/bin
export PATH="$NODE22_BIN:$PATH"
node --version
npm ci
npm run build
export CHROME_BIN="$(node --input-type=module -e "import { chromium } from 'playwright-core'; console.log(chromium.executablePath())")"
test -x "$CHROME_BIN"
export NODE_ENV=test SOAK_HOST_PROFILE=isolated-linux
export SOAK_MODE=pilot SOAK_DURATION_MS=150000
unset SOAK_CONFIRM_24H SOAK_RESUME SOAK_PAUSE_AT_END
export SOAK_EVIDENCE="$SOAK_ROOT/evidence/g3-soak/linux-pilot"
export SOAK_STATE="$SOAK_EVIDENCE/progress.json"
export SOAK_LOG="$SOAK_EVIDENCE/soak-log.jsonl"
export SOAK_STOP_FILE="$SOAK_EVIDENCE/STOP"
node scripts/soak-terminal.mjs
```

pilot 成功后，先检查 `progress.json` 的真实墙钟、采样、单 SSE、恢复和资源记录，再决定是否进入 full。

### Linux 正式 24 小时（待 Root 明确执行）

```bash
cd "$SOAK_ROOT"
export SOAK_MODE=full SOAK_CONFIRM_24H=1 SOAK_DURATION_MS=86400000
unset SOAK_RESUME SOAK_PAUSE_AT_END
export SOAK_EVIDENCE="$SOAK_ROOT/evidence/g3-soak/linux-full"
export SOAK_STATE="$SOAK_EVIDENCE/progress.json"
export SOAK_LOG="$SOAK_EVIDENCE/soak-log.jsonl"
export SOAK_STOP_FILE="$SOAK_EVIDENCE/STOP"
node scripts/soak-terminal.mjs
```

full 需要真实连续 24 小时，禁止用虚拟时钟或跨进程恢复替代。资源阈值仍为 RSS ≤2048MiB、子进程 CPU 合计 ≤150%、帧时 P95 ≤250ms、证据 ≤64MiB、磁盘预留 ≥1024MiB、可用内存 ≥33%；任一资源、供电或连续性检查失败即停止并只清理本任务进程。

另一个终端的 STOP 路径（pilot 将目录换成 `linux-pilot`）：

```bash
mkdir -p "$SOAK_ROOT/evidence/g3-soak/linux-full"
touch "$SOAK_ROOT/evidence/g3-soak/linux-full/STOP"
```

本步没有启动 Linux pilot/full、实机 4K 或 G5；云端实际运行结果和 24 小时证据需另次复核。
