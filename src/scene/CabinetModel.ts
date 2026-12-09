import * as THREE from 'three'
import type { CabinetAsset, CabinetDevice, CabinetState, DevicePortState } from '../types'
import { createDetailSprite, createLabelSprite } from './labels'

interface DeviceVisual {
  group: THREE.Group
  selection: THREE.LineSegments
  detail: THREE.Sprite
  extractionTarget: number
}

export const cabinetStateColors: Record<CabinetState, number> = {
  normal: 0x2b9b8e,
  warning: 0xd69a3c,
  fault: 0xe45555,
  offline: 0x9a4f5b,
}

const deviceStateColors = {
  normal: 0x55d8ad,
  fault: 0xff626c,
  offline: 0x67343e,
}

const portStateColors: Record<DevicePortState, number> = {
  connected: 0x58efb5,
  alarm: 0xff5965,
  disconnected: 0x402b32,
}

const deviceHeights: Record<string, number> = {
  SW: 2.15,
  SV: 1.48,
  ST: 0.98,
  PDU: 0.43,
}

export class CabinetModel {
  readonly root = new THREE.Group()
  readonly pickTargets: THREE.Mesh[] = []
  private readonly bodyMaterial: THREE.MeshStandardMaterial
  private readonly doorMaterial: THREE.MeshStandardMaterial
  private readonly doorPivot = new THREE.Group()
  private readonly selection: THREE.LineSegments
  private readonly devices = new Map<string, DeviceVisual>()
  private readonly baseColor: number
  private doorTarget = 0

  constructor(readonly asset: CabinetAsset) {
    this.baseColor = cabinetStateColors[asset.state]
    this.root.position.set((asset.slot - 3.5) * 1.85, 0, asset.row === 'A' ? -2.25 : 2.25)
    this.bodyMaterial = new THREE.MeshStandardMaterial({
      color: this.baseColor,
      roughness: 0.48,
      metalness: 0.52,
      emissive: this.baseColor,
      emissiveIntensity: 0.07,
    })
    this.doorMaterial = new THREE.MeshStandardMaterial({
      color: asset.state === 'normal' ? 0x172832 : 0x2a252a,
      roughness: 0.54,
      metalness: 0.6,
    })

    this.buildShell()
    this.buildDoor()
    asset.devices.forEach((device) => this.buildDevice(device))
    this.buildIndicators()
    this.selection = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.56, 2.78, 1.47)),
      new THREE.LineBasicMaterial({ color: 0x69ffeb, transparent: true, opacity: 0.95 }),
    )
    this.selection.position.y = 1.39
    this.selection.visible = false
    this.root.add(this.selection)

    const condition = asset.state === 'offline'
      ? '电源断开 · 通信离线'
      : `${asset.temperature.toFixed(1)}°C · ${asset.powerConsumption.toFixed(2)} kW`
    const label = createLabelSprite(asset.id, condition, this.baseColor)
    label.position.set(0, 3.04, 0)
    this.root.add(label)

    this.root.traverse((object) => {
      object.userData.cabinetId = asset.id
      if (object instanceof THREE.Mesh) this.pickTargets.push(object)
    })
    this.devices.forEach((visual, deviceId) => {
      visual.group.traverse((object) => { object.userData.deviceId = deviceId })
    })
  }

  setSelected(selected: boolean) {
    this.selection.visible = selected
    this.bodyMaterial.emissive.setHex(selected ? 0x39d9c6 : this.baseColor)
    this.bodyMaterial.emissiveIntensity = selected ? 0.24 : 0.07
    this.doorMaterial.emissive.setHex(selected ? 0x1b8078 : 0x000000)
    this.doorMaterial.emissiveIntensity = selected ? 0.25 : 0
  }

  setDoorOpen(open: boolean, immediate = false) {
    this.doorTarget = open ? -Math.PI * 0.7 : 0
    if (immediate) this.doorPivot.rotation.y = this.doorTarget
  }

  toggleDoor() {
    this.setDoorOpen(this.doorTarget === 0)
    return this.doorTarget !== 0
  }

  isDoorOpen() {
    return this.doorTarget !== 0
  }

  setExtractedDevice(deviceId: string | null, immediate = false) {
    this.devices.forEach((visual, id) => {
      const extracted = id === deviceId
      visual.extractionTarget = extracted ? 1 : 0
      visual.selection.visible = extracted
      visual.detail.visible = extracted
      if (immediate) visual.group.position.z = extracted ? 1.02 : 0
    })
  }

  toggleDevice(deviceId: string) {
    const visual = this.devices.get(deviceId)
    if (!visual) return false
    const extract = visual.extractionTarget === 0
    this.setExtractedDevice(extract ? deviceId : null)
    return extract
  }

  isDeviceExtracted(deviceId: string) {
    return (this.devices.get(deviceId)?.extractionTarget ?? 0) > 0
  }

  getDeviceWorldPosition(deviceId: string) {
    const visual = this.devices.get(deviceId)
    if (!visual) return null
    this.root.updateWorldMatrix(true, true)
    return visual.group.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.15, 0.55))
  }

  reset() {
    this.setDoorOpen(false, true)
    this.setExtractedDevice(null, true)
  }

  update(delta: number, reducedMotion: boolean) {
    const blend = reducedMotion ? 1 : 1 - Math.exp(-delta * 8)
    this.doorPivot.rotation.y = THREE.MathUtils.lerp(this.doorPivot.rotation.y, this.doorTarget, blend)
    this.devices.forEach((visual) => {
      visual.group.position.z = THREE.MathUtils.lerp(visual.group.position.z, visual.extractionTarget * 1.02, blend)
    })
  }

  private buildShell() {
    const parts = [
      { size: [0.08, 2.55, 1.28], position: [-0.66, 1.35, 0] },
      { size: [0.08, 2.55, 1.28], position: [0.66, 1.35, 0] },
      { size: [1.4, 2.55, 0.07], position: [0, 1.35, -0.61] },
      { size: [1.4, 0.08, 1.28], position: [0, 2.59, 0] },
      { size: [1.4, 0.1, 1.28], position: [0, 0.11, 0] },
    ]
    parts.forEach((part) => {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(part.size[0], part.size[1], part.size[2]),
        this.bodyMaterial,
      )
      mesh.position.set(part.position[0], part.position[1], part.position[2])
      mesh.castShadow = true
      mesh.receiveShadow = true
      this.root.add(mesh)
    })

    const backPanel = new THREE.Mesh(
      new THREE.BoxGeometry(1.15, 2.28, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x101b22, roughness: 0.8, metalness: 0.3 }),
    )
    backPanel.position.set(0, 1.35, -0.55)
    this.root.add(backPanel)

    const railMaterial = new THREE.MeshStandardMaterial({ color: 0x617682, metalness: 0.85, roughness: 0.3 })
    ;[-0.53, 0.53].forEach((x) => {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.045, 2.28, 0.06), railMaterial)
      rail.position.set(x, 1.35, 0.48)
      this.root.add(rail)
    })

    const base = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.12, 1.4),
      new THREE.MeshStandardMaterial({ color: 0x182a34, roughness: 0.8 }),
    )
    base.position.y = 0.03
    this.root.add(base)
  }

  private buildDoor() {
    this.doorPivot.position.set(-0.61, 0, 0.68)
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.22, 2.28, 0.065), this.doorMaterial)
    door.position.set(0.61, 1.36, 0)
    door.castShadow = true
    this.doorPivot.add(door)

    const ventMaterial = new THREE.MeshStandardMaterial({ color: 0x29414d, roughness: 0.42, metalness: 0.7 })
    for (let index = 0; index < 8; index += 1) {
      const vent = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.12, 0.035), ventMaterial)
      vent.position.set(0.58, 0.62 + index * 0.21, 0.05)
      this.doorPivot.add(vent)
    }
    const handle = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.55, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x8ca3ad, metalness: 0.85, roughness: 0.22 }),
    )
    handle.position.set(1.08, 1.35, 0.08)
    this.doorPivot.add(handle)
    this.root.add(this.doorPivot)
  }

  private buildDevice(device: CabinetDevice) {
    const suffix = device.id.split('-').pop() ?? ''
    const group = new THREE.Group()
    group.position.set(0, deviceHeights[suffix], 0)
    const height = suffix === 'SW' || suffix === 'PDU' ? 0.27 : 0.4
    const color = deviceStateColors[device.state]
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color: device.state === 'normal' ? 0x263b46 : 0x3a2930,
      roughness: 0.42,
      metalness: 0.72,
      emissive: color,
      emissiveIntensity: device.state === 'normal' ? 0.05 : 0.28,
    })
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.04, height, 0.9), bodyMaterial)
    chassis.castShadow = true
    group.add(chassis)

    const face = new THREE.Mesh(
      new THREE.BoxGeometry(1.06, height * 0.88, 0.055),
      new THREE.MeshStandardMaterial({ color: 0x13252f, roughness: 0.45, metalness: 0.68 }),
    )
    face.position.z = 0.47
    group.add(face)

    device.ports.forEach((port, index) => {
      const portColor = portStateColors[port.state]
      const socket = new THREE.Mesh(
        new THREE.BoxGeometry(0.125, 0.075, 0.04),
        new THREE.MeshStandardMaterial({
          color: 0x1a2429,
          emissive: portColor,
          emissiveIntensity: port.state === 'disconnected' ? 0.1 : 0.35,
        }),
      )
      socket.position.set(-0.34 + index * 0.17, -0.025, 0.515)
      group.add(socket)
      const led = new THREE.Mesh(
        new THREE.BoxGeometry(0.032, 0.022, 0.022),
        new THREE.MeshBasicMaterial({ color: portColor }),
      )
      led.position.set(-0.34 + index * 0.17, 0.055, 0.545)
      group.add(led)
    })

    const power = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, 0.025, 16),
      new THREE.MeshStandardMaterial({
        color: device.powerConnected ? 0x63f0b6 : 0x592f38,
        emissive: device.powerConnected ? 0x63f0b6 : 0x391820,
        emissiveIntensity: 1.4,
      }),
    )
    power.rotation.x = Math.PI / 2
    power.position.set(0.39, 0, 0.525)
    group.add(power)

    const cable = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0.43, 0, -0.42),
        new THREE.Vector3(0.5, -0.08, -0.53),
        new THREE.Vector3(0.5, -0.25, -0.55),
      ]),
      new THREE.LineBasicMaterial({ color: device.powerConnected ? 0x4ee6a8 : 0x6d3541 }),
    )
    group.add(cable)

    const suffixLabel = createLabelSprite(
      suffix,
      device.powerConnected ? `${device.powerConsumption.toFixed(2)} kW` : '未接通电源',
      color,
      0.46,
      0.17,
    )
    suffixLabel.position.set(0.12, height * 0.42, 0.57)
    group.add(suffixLabel)

    const selection = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.12, height + 0.08, 0.98)),
      new THREE.LineBasicMaterial({ color: 0x78fff0 }),
    )
    selection.visible = false
    group.add(selection)

    const portSummary = device.ports.map((port) => {
      const label = port.state === 'connected' ? '接通' : port.state === 'alarm' ? '告警' : '断开'
      return `${port.label}:${label}`
    })
    const detail = createDetailSprite([
      `${this.asset.id} · ${device.name}`,
      `${device.unit}  |  ${device.powerConnected ? '电源已接通' : '电源未接通'}  |  ${device.state === 'fault' ? '设备故障' : device.state === 'offline' ? '设备离线' : '运行正常'}`,
      `功耗 ${device.powerConsumption.toFixed(2)} kW  |  噪音 ${device.noise} dB`,
      portSummary.slice(0, 2).join('   '),
      portSummary.slice(2).join('   '),
    ], color)
    detail.position.set(0, 1.18, 1.05)
    detail.visible = false
    group.add(detail)

    this.root.add(group)
    this.devices.set(device.id, { group, selection, detail, extractionTarget: 0 })
  }

  private buildIndicators() {
    const statusLight = new THREE.Mesh(
      new THREE.BoxGeometry(0.34, 0.075, 0.075),
      new THREE.MeshStandardMaterial({ color: this.baseColor, emissive: this.baseColor, emissiveIntensity: 1.8 }),
    )
    statusLight.position.set(0, 2.48, 0.61)
    this.root.add(statusLight)

    if (this.asset.state !== 'normal') {
      const beacon = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.12),
        new THREE.MeshBasicMaterial({ color: this.baseColor }),
      )
      beacon.position.set(0.48, 2.83, 0)
      beacon.rotation.z = Math.PI / 4
      this.root.add(beacon)
    }
  }
}
