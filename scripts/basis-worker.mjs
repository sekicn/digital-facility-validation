import { readFileSync, writeFileSync } from 'node:fs'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

const fn = KTX2Loader.BasisWorker.toString()
const body = [
  '/* constants */',
  'let _EngineFormat = ' + JSON.stringify(KTX2Loader.EngineFormat),
  'let _EngineType = ' + JSON.stringify(KTX2Loader.EngineType),
  'let _TranscoderFormat = ' + JSON.stringify(KTX2Loader.TranscoderFormat),
  'let _BasisFormat = ' + JSON.stringify(KTX2Loader.BasisFormat),
  '/* basis_transcoder.js */',
  readFileSync('apps/studio/public/basis/basis_transcoder.js', 'utf8'),
  '/* worker */',
  fn.substring(fn.indexOf('{') + 1, fn.lastIndexOf('}')),
].join('\n')
writeFileSync('apps/studio/public/basis/ktx2-worker.js', body.trimEnd() + '\n')
