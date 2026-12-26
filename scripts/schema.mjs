import { schema } from '../packages/scene-contract/index.ts'
import { writeFileSync } from 'node:fs'
writeFileSync('packages/scene-contract/scene.v1.schema.json', JSON.stringify(schema, null, 2) + '\n')
