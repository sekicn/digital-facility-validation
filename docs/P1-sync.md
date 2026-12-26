# P1 源码迁移记录

原机房基线：925fc1eaf9e5f274c82e58412f2c3903f9c8e1aa。
经本地验收的 P1 源码提交：954a3d9e32a1602233d6bac0b19d590a860ed286（独立工作历史，不直接发布历史）。

本分支从原仓库基线导入该 P1 版本的完整可构建源码、锁定依赖、Schema、迁移、测试、程序化模型资产及项目文档。仅排除过时的私人交接说明、原始截图和分项测试日志等非运行产物；全量 CI 日志附在 evidence/final-ci-p1.log。完整原始验收资料由项目所有者另行保存。个人本地路径已替换。第三方解码器来源见 public 对应目录 README 与 licenses，三个 Draco 文件匹配 Three.js 0.182.0 的 glTF decoder 原始文件，Basis 两文件匹配同版本 Three.js 自带文件，ktx2-worker.js 是 scripts/basis-worker.mjs 由 Three.js MIT 代码与 Basis Apache 2.0 代码生成的组合体。未改变运行逻辑；项目本身未新增整体开源许可。

本地全量 CI 52 单元/集成 + 38 浏览器 E2E 通过；云端须独立验证，并如实报告目标 GPU、外部服务、生产负载和长期运行的未验证边界。
