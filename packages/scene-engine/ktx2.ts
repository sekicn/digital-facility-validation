import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

export class StaticKTX2Loader extends KTX2Loader {
  private initialized = false
  init(): Promise<void> {
    this.initialized = true
    const initialized = super.init()
    this.transcoderPending = initialized.then(() => {
      this.workerSourceURL = './basis/ktx2-worker.js'
      this.workerPool.setWorkerCreator(() => {
        const worker = new Worker(this.workerSourceURL)
        const transcoderBinary = this.transcoderBinary!.slice(0)
        worker.postMessage({ type: 'init', config: this.workerConfig, transcoderBinary }, [transcoderBinary])
        return worker
      })
    })
    return this.transcoderPending
  }
  dispose(): this {
    if (this.initialized) super.dispose()
    return this
  }
}
