import { Type as T, type Static } from '@sinclair/typebox'
const exact = { additionalProperties: false }
const uuid = T.String({
  pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$',
})
const text = T.String({
  minLength: 1,
  maxLength: 80,
  pattern: '^[^<>\\x00-\\x1f]*\\S[^<>\\x00-\\x1f]*$',
})
const pointer = T.String({ maxLength: 200, pattern: '^(?:/(?:[^~/\\x00-\\x1f]|~[01])*)*$' })
const number = T.Number({ minimum: -10000, maximum: 10000 })
const vec = T.Tuple([number, number, number])
const positive = T.Number({ minimum: 0.001, maximum: 10000 })
export const model = T.Object(
  {
    id: uuid,
    name: text,
    assetVersionId:T.Union([uuid,T.Null()]),
    kind:T.Optional(T.Union([T.Literal('model'),T.Literal('group'),T.Literal('hotspot')])),
    parentId:T.Optional(T.Union([uuid,T.Null()])),
    hidden:T.Optional(T.Boolean()),locked:T.Optional(T.Boolean()),
    icon:T.Optional(T.Union([T.Literal('dot'),T.Literal('diamond')])),
    inherit:T.Optional(T.Boolean()),
    position: vec,
    rotationRadiansXYZ: vec,
    scale: T.Tuple([positive, positive, positive]),
    bindingId: T.Union([uuid, T.Null()]),
  },
  exact,
)
const valueType=T.Union([T.Literal('number'),T.Literal('boolean'),T.Literal('string')])
const unit=T.String({maxLength:18,pattern:'^[^<>]*$'})
const precision=T.Integer({minimum:0,maximum:8})
const field=T.Object({label:text,fieldPath:pointer,unit,valueType,precision:T.Optional(precision)},exact)
const rule=T.Object({
 op:T.Union([T.Literal('eq'),T.Literal('gt'),T.Literal('gte'),T.Literal('lt'),T.Literal('lte')]),
 operand:T.Union([T.Number(),T.Boolean(),text]),
 status:T.Union([T.Literal('warning'),T.Literal('critical')]),
},exact)
export const binding = T.Object(
  {
    id: uuid,
    deviceInstanceId: uuid,
    externalDeviceId:T.Union([text,T.Literal('')]),
    sourceVersion:T.Union([uuid,T.Null()]),
    itemsPath: pointer,
    deviceIdPath: pointer,
    sourceTimestampPath: pointer,
    fieldPath: pointer,
    title: text,
    label: text,
    unit,valueType,
    precision:T.Optional(precision),
    note:T.Optional(text),
    links:T.Optional(T.Array(T.Object({label:text,url:T.String({minLength:8,maxLength:300,pattern:'^https?://[^<>\\x00-\\x1f]+$'})},exact),{maxItems:8})),
    fields:T.Optional(T.Array(field,{maxItems:12})),
    rules:T.Optional(T.Array(rule,{maxItems:8})),
    threshold: T.Number(),
    maxAgeSeconds: T.Integer({ minimum: 2, maximum: 86400 }),
  },
  exact,
)
const camera = T.Object({ eye: vec, target: vec }, exact)
const cameraBookmark = T.Object({
 id: uuid,
 name: text,
 eye: vec,
 target: vec,
 description: T.Optional(T.String({ maxLength: 240, pattern: '^[^<>\\x00-\\x1f]*$' })),
 dwellSeconds: T.Optional(T.Integer({ minimum: 2, maximum: 60 })),
}, exact)
export const schema = T.Object(
  {
    schemaVersion: T.Literal(1),
    revision: T.Integer({ minimum: 0 }),
    sceneId: uuid,
    name: text,
    unit: T.Literal('m'),
    defaultCamera: camera,
    cameraBookmarks: T.Optional(T.Array(cameraBookmark, { maxItems: 8 })),
    environment:T.Optional(T.Object({grid:T.Boolean(),background:T.String({pattern:'^#[0-9a-fA-F]{6}$'}),light:T.Number({minimum:0,maximum:5})},exact)),
    nodes: T.Array(model, { maxItems: 300 }),
    bindings: T.Array(binding, { maxItems: 300 }),
  },
  { ...exact, $id: 'urn:scene:v1' },
)
export type Scene = Static<typeof schema>
const sceneMigrations = new Map<number, (document: unknown) => Scene>([
  [1, (document) => document as Scene],
])
export function migrateScene(document: unknown): Scene {
  const version = (document as { schemaVersion?: unknown } | null)?.schemaVersion
  if (typeof version === 'number' && version > 1) throw Error('Scene 版本较新，请升级平台')
  const migrate = sceneMigrations.get(version as number)
  if (!migrate) throw Error('不支持的 Scene 版本；当前仅注册 v1，无旧版来源')
  return migrate(document)
}
export type Model = Static<typeof model>
export type Binding = Static<typeof binding>
export type Manifest = Pick<Scene, 'name' | 'sceneId' | 'environment' | 'defaultCamera' | 'cameraBookmarks' | 'nodes' | 'revision'> & {
  metricSources?: Record<string, (number | null)[]>
  cards:Record<string,Pick<Binding,'title'|'label'|'unit'|'note'|'precision'|'links'>&{displayAlias:string;valueType?:Binding['valueType'];fields?:Pick<NonNullable<Binding['fields']>[number],'label'|'unit'|'precision'|'valueType'>[]}>
  sceneVersionId: string|null
  test: boolean
}
export interface Asset {
  id: string
  name: string
  hash: string
  bytes: number
  tags?:string
  references?:number
  uploaded_at?:number
  original_hash?:string
  asset_root_id?:string
  version?:number
  textures?:number
  maxTexture?:number
  animations?:number
  bounds?:number[]
  triangles: number
  meshes: number
  materials: number
  size: number[]
}
export function initialScene(): Scene {
  return {
    schemaVersion: 1,
    revision: 0,
    sceneId: crypto.randomUUID(),
    name: '我的场景',
    unit: 'm',
    nodes: [],
    bindings: [],
    defaultCamera: { eye: [6, 5, 8], target: [0, 1, 0] },
  }
}
