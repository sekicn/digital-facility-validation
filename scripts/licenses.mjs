import { readFileSync, writeFileSync } from 'node:fs'
const { packages } = JSON.parse(readFileSync('package-lock.json'))
const rows = Object.entries(packages)
  .filter(([path]) => path)
  .map(([path, p]) =>
    [path.split('node_modules/').pop(), p.version, p.license || '待核实', p.dev ? '开发' : '运行'].join(
      ' | ',
    ),
  )
writeFileSync(
  'docs/依赖许可.md',
  [
    '# 依赖和资产清单',
    '',
    '锁文件范围含可选平台包。原仓库未发现 LICENSE，未代作者授权。原机房模型与标签来自仓库程序化生成，图标沿用原仓库。测试几何由本项目程序生成，无外部模型。Chrome 和中文字体仅供测试，不随源码分发。',
    '',
    '包 | 版本 | SPDX 或上游声明 | 用途',
    '---|---|---|---',
    ...rows,
    '',
  ].join('\n'),
)
