import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { cabinetAssets } from '../data/assets'
import type { SceneLayer } from '../types'
import { CabinetModel } from './CabinetModel'
import { EnvironmentLayers } from './EnvironmentLayers'

export interface SceneHoverTarget {
  cabinetId: string
  deviceId?: string
  x: number
  y: number
}

interface CameraTransition {
  startedAt: number
  duration: number
  fromPosition: THREE.Vector3
  toPosition: THREE.Vector3
  fromTarget: THREE.Vector3
  toTarget: THREE.Vector3
}

interface PickResult {
  cabinetId: string
  deviceId?: string
}

const initialCameraPosition = new THREE.Vector3(9.8, 9.6, 13.2)
const initialCameraTarget = new THREE.Vector3(0, 1, 0)

export class RoomRenderer {
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100)
  private readonly controls: OrbitControls
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private readonly models = new Map<string, CabinetModel>()
  private readonly pickTargets: THREE.Mesh[] = []
  private readonly resizeObserver: ResizeObserver
  private readonly layers: EnvironmentLayers
  private readonly motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
  private cameraTransition: CameraTransition | null = null
  private pendingDeviceFocus: {
    model: CabinetModel
    deviceId: string
    target: THREE.Vector3
    position: THREE.Vector3
  } | null = null
  private pointerStart = { x: 0, y: 0 }
  private selectedCabinetId = ''
  private frameId = 0
  private lastFrameTime = 0
  private viewActive = true
  private playing = false
  private disposed = false

  constructor(
    private readonly container: HTMLElement,
    private readonly onSelect: (cabinetId: string, deviceId?: string) => void,
    private readonly onHover: (target: SceneHoverTarget | null) => void,
    private readonly onModelAction: () => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.08
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.domElement.setAttribute('aria-label', '三维机房场景，可选择机柜、设备或切换模型图层')
    this.renderer.domElement.setAttribute('role', 'img')
    this.container.appendChild(this.renderer.domElement)

    this.scene.background = new THREE.Color(0x08121b)
    this.scene.fog = new THREE.Fog(0x08121b, 25, 46)
    this.camera.position.copy(initialCameraPosition)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.target.copy(initialCameraTarget)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.07
    this.controls.minDistance = 2.8
    this.controls.maxDistance = 32
    this.controls.minPolarAngle = 0.2
    this.controls.maxPolarAngle = Math.PI / 2.12
    this.controls.addEventListener('start', this.handleControlStart)

    this.buildLighting()
    this.buildRoom()
    cabinetAssets.forEach((asset) => {
      const model = new CabinetModel(asset)
      this.models.set(asset.id, model)
      this.scene.add(model.root)
      this.pickTargets.push(...model.pickTargets)
    })
    this.layers = new EnvironmentLayers(this.scene, this.models)

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown)
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp)
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove)
    this.renderer.domElement.addEventListener('pointerleave', this.handlePointerLeave)
    this.renderer.domElement.addEventListener('dblclick', this.handleDoubleClick)
    document.addEventListener('visibilitychange', this.handleVisibilityChange)
    this.resizeObserver = new ResizeObserver(this.handleResize)
    this.resizeObserver.observe(this.container)
    this.handleResize()
    this.updatePlayback()
  }

  setActive(active: boolean) {
    this.viewActive = active
    this.updatePlayback()
  }

  setSelectedCabinet(cabinetId: string) {
    if (this.selectedCabinetId === cabinetId) return
    this.pendingDeviceFocus = null
    this.layers.setDetailFocus(false)
    this.showAllCabinets()
    this.models.get(this.selectedCabinetId)?.setSelected(false)
    this.models.get(cabinetId)?.setSelected(true)
    this.layers.setSelectedCabinet(cabinetId)
    this.selectedCabinetId = cabinetId
  }

  focusCabinet(cabinetId: string) {
    this.pendingDeviceFocus = null
    this.layers.setDetailFocus(false)
    this.showAllCabinets()
    const model = this.models.get(cabinetId)
    if (!model) return
    const target = model.root.position.clone().add(new THREE.Vector3(0, 1.25, 0))
    const position = target.clone().add(new THREE.Vector3(4.7, 4.1, 5.8))
    this.moveCamera(position, target)
  }

  focusDevice(cabinetId: string, deviceId: string) {
    const model = this.models.get(cabinetId)
    const target = model?.getDeviceWorldPosition(deviceId, true)
    if (!model || !target) return
    this.cameraTransition = null
    this.layers.setDetailFocus(true)
    this.models.forEach((item, id) => { item.root.visible = id === cabinetId })
    model.setDoorOpen(true)
    model.setExtractedDevice(null)
    this.pendingDeviceFocus = {
      model,
      deviceId,
      target,
      position: target.clone().add(new THREE.Vector3(0, 0.04, 4.25)),
    }
  }

  toggleCabinetDoor(cabinetId: string) {
    return this.models.get(cabinetId)?.toggleDoor() ?? false
  }

  isCabinetDoorOpen(cabinetId: string) {
    return this.models.get(cabinetId)?.isDoorOpen() ?? false
  }

  toggleDeviceExtraction(cabinetId: string, deviceId: string) {
    const model = this.models.get(cabinetId)
    if (!model) return false
    const extracted = model.toggleDevice(deviceId)
    if (extracted) model.setDoorOpen(true)
    return extracted
  }

  isDeviceExtracted(cabinetId: string, deviceId: string) {
    return this.models.get(cabinetId)?.isDeviceExtracted(deviceId) ?? false
  }

  setLayer(layer: SceneLayer, visible: boolean) {
    this.layers.setLayer(layer, visible)
  }

  resetModelState() {
    this.pendingDeviceFocus = null
    this.models.forEach((model) => model.reset())
    this.layers.resetLayers()
  }

  resetView() {
    this.pendingDeviceFocus = null
    this.layers.setDetailFocus(false)
    this.showAllCabinets()
    this.moveCamera(initialCameraPosition, initialCameraTarget)
  }

  private showAllCabinets() {
    this.models.forEach((model) => { model.root.visible = true })
  }

  dispose() {
    this.disposed = true
    this.playing = false
    cancelAnimationFrame(this.frameId)
    this.resizeObserver.disconnect()
    document.removeEventListener('visibilitychange', this.handleVisibilityChange)
    this.controls.removeEventListener('start', this.handleControlStart)
    this.controls.dispose()
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown)
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp)
    this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMove)
    this.renderer.domElement.removeEventListener('pointerleave', this.handlePointerLeave)
    this.renderer.domElement.removeEventListener('dblclick', this.handleDoubleClick)

    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    const textures = new Set<THREE.Texture>()
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Sprite)) return
      if ('geometry' in object && object.geometry instanceof THREE.BufferGeometry) geometries.add(object.geometry)
      const objectMaterials = Array.isArray(object.material) ? object.material : [object.material]
      objectMaterials.forEach((material) => {
        materials.add(material)
        Object.values(material).forEach((value) => {
          if (value instanceof THREE.Texture) textures.add(value)
        })
      })
    })
    textures.forEach((texture) => texture.dispose())
    materials.forEach((material) => material.dispose())
    geometries.forEach((geometry) => geometry.dispose())
    this.scene.clear()
    this.models.clear()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  private buildLighting() {
    this.scene.add(new THREE.HemisphereLight(0xaedcec, 0x13202a, 2.1))
    const keyLight = new THREE.DirectionalLight(0xe6f6ff, 3.2)
    keyLight.position.set(5, 13, 8)
    keyLight.castShadow = true
    keyLight.shadow.mapSize.set(2048, 2048)
    keyLight.shadow.camera.left = -10
    keyLight.shadow.camera.right = 10
    keyLight.shadow.camera.top = 10
    keyLight.shadow.camera.bottom = -10
    keyLight.shadow.bias = -0.0003
    this.scene.add(keyLight)
    const aisleLight = new THREE.PointLight(0x43cbbb, 22, 18, 2)
    aisleLight.position.set(0, 4, 0)
    this.scene.add(aisleLight)
  }

  private buildRoom() {
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(16, 0.18, 11),
      new THREE.MeshStandardMaterial({ color: 0x101e28, roughness: 0.92, metalness: 0.08 }),
    )
    floor.position.y = -0.12
    floor.receiveShadow = true
    this.scene.add(floor)
    const grid = new THREE.GridHelper(16, 32, 0x2a5660, 0x1a333e)
    grid.position.y = -0.015
    const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material]
    gridMaterials.forEach((material) => {
      material.transparent = true
      material.opacity = 0.52
    })
    this.scene.add(grid)
    const aisle = new THREE.Mesh(
      new THREE.PlaneGeometry(13.4, 2.3),
      new THREE.MeshStandardMaterial({ color: 0x142b33, roughness: 0.8, metalness: 0.12 }),
    )
    aisle.rotation.x = -Math.PI / 2
    aisle.position.y = 0.002
    this.scene.add(aisle)
    const laneMaterial = new THREE.LineBasicMaterial({ color: 0x4ab9ac, transparent: true, opacity: 0.65 })
    ;[-1.12, 1.12].forEach((z) => {
      const geometry = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-6.7, 0.018, z),
        new THREE.Vector3(6.7, 0.018, z),
      ])
      this.scene.add(new THREE.Line(geometry, laneMaterial))
    })

    const wallMaterial = new THREE.MeshStandardMaterial({ color: 0x14232d, roughness: 0.9 })
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(16, 2.4, 0.16), wallMaterial)
    backWall.position.set(0, 1.1, -5.45)
    this.scene.add(backWall)
    const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.4, 11), wallMaterial)
    sideWall.position.set(-7.92, 1.1, 0)
    this.scene.add(sideWall)
    const wallStrip = new THREE.Mesh(new THREE.BoxGeometry(15.8, 0.05, 0.03), new THREE.MeshBasicMaterial({ color: 0x3db5aa }))
    wallStrip.position.set(0, 1.85, -5.35)
    this.scene.add(wallStrip)

    ;[-6.65, 6.65].forEach((x) => {
      const cooling = new THREE.Mesh(
        new THREE.BoxGeometry(0.85, 2.1, 1.05),
        new THREE.MeshStandardMaterial({ color: 0x24414c, metalness: 0.55, roughness: 0.48 }),
      )
      cooling.position.set(x, 1.05, 0)
      this.scene.add(cooling)
      for (let index = 0; index < 6; index += 1) {
        const vent = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.09, 0.7), new THREE.MeshBasicMaterial({ color: 0x55b9c6 }))
        vent.position.set(x + (x < 0 ? 0.44 : -0.44), 0.48 + index * 0.23, 0)
        this.scene.add(vent)
      }
    })
  }

  private updatePlayback() {
    const shouldPlay = this.viewActive && !document.hidden && !this.disposed
    if (shouldPlay === this.playing) return
    this.playing = shouldPlay
    if (shouldPlay) {
      this.lastFrameTime = 0
      this.frameId = requestAnimationFrame(this.animate)
    } else {
      cancelAnimationFrame(this.frameId)
      this.frameId = 0
    }
  }

  private moveCamera(position: THREE.Vector3, target: THREE.Vector3) {
    if (this.motionPreference.matches) {
      this.camera.position.copy(position)
      this.controls.target.copy(target)
      this.cameraTransition = null
      return
    }
    this.cameraTransition = {
      startedAt: performance.now(),
      duration: 900,
      fromPosition: this.camera.position.clone(),
      toPosition: position.clone(),
      fromTarget: this.controls.target.clone(),
      toTarget: target.clone(),
    }
  }

  private updateCamera(time: number) {
    if (!this.cameraTransition) return
    const transition = this.cameraTransition
    const progress = Math.min((time - transition.startedAt) / transition.duration, 1)
    const eased = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2
    this.camera.position.lerpVectors(transition.fromPosition, transition.toPosition, eased)
    this.controls.target.lerpVectors(transition.fromTarget, transition.toTarget, eased)
    if (progress === 1) this.cameraTransition = null
  }

  private pick(event: MouseEvent): PickResult | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const hit = this.raycaster.intersectObjects(this.pickTargets, false)[0]
    if (!hit) return null
    return {
      cabinetId: hit.object.userData.cabinetId,
      deviceId: hit.object.userData.deviceId,
    }
  }

  private readonly handleResize = () => {
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    if (!width || !height) return
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(width, height, false)
  }

  private readonly handleControlStart = () => {
    this.pendingDeviceFocus = null
    this.cameraTransition = null
  }

  private readonly handlePointerDown = (event: PointerEvent) => {
    this.pointerStart = { x: event.clientX, y: event.clientY }
  }

  private readonly handlePointerUp = (event: PointerEvent) => {
    const distance = Math.hypot(event.clientX - this.pointerStart.x, event.clientY - this.pointerStart.y)
    if (distance > 5) return
    const result = this.pick(event)
    if (result) this.onSelect(result.cabinetId, result.deviceId)
  }

  private readonly handleDoubleClick = (event: MouseEvent) => {
    const result = this.pick(event)
    if (result?.deviceId) return
    if (result) {
      this.onSelect(result.cabinetId)
      this.toggleCabinetDoor(result.cabinetId)
      this.focusCabinet(result.cabinetId)
    } else {
      this.resetView()
    }
    this.onModelAction()
  }

  private readonly handlePointerMove = (event: PointerEvent) => {
    const result = this.pick(event)
    this.renderer.domElement.style.cursor = result ? 'pointer' : 'grab'
    if (!result) {
      this.onHover(null)
      return
    }
    const rect = this.container.getBoundingClientRect()
    this.onHover({ ...result, x: event.clientX - rect.left, y: event.clientY - rect.top })
  }

  private readonly handlePointerLeave = () => {
    this.onHover(null)
  }

  private readonly handleVisibilityChange = () => {
    this.updatePlayback()
  }

  private readonly animate = (time: number) => {
    if (this.disposed || !this.playing) {
      this.frameId = 0
      return
    }
    this.frameId = requestAnimationFrame(this.animate)
    const delta = this.lastFrameTime ? Math.min((time - this.lastFrameTime) / 1000, 0.05) : 0
    this.lastFrameTime = time
    this.updateCamera(time)
    this.models.forEach((model) => model.update(delta, this.motionPreference.matches))
    if (this.pendingDeviceFocus?.model.isDoorSettled()) {
      const pending = this.pendingDeviceFocus
      this.pendingDeviceFocus = null
      pending.model.setExtractedDevice(pending.deviceId)
      this.moveCamera(pending.position, pending.target)
    }
    this.layers.update(time, delta, this.motionPreference.matches)
    this.controls.update()
    this.renderer.render(this.scene, this.camera)
  }
}
