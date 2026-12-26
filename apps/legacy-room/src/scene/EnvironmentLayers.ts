import * as THREE from 'three'
import { networkLinks } from '../data/network'
import type { SceneLayer } from '../types'
import type { CabinetModel } from './CabinetModel'
import { createLabelSprite } from './labels'

interface FlowParticle {
  mesh: THREE.Mesh
  axis: 'x' | 'y' | 'z'
  speed: number
  min: number
  max: number
}

interface LinkVisual {
  sourceDeviceId: string
  targetDeviceId: string
  curve: THREE.QuadraticBezierCurve3
  material: THREE.MeshBasicMaterial
  packet: THREE.Mesh
  label: THREE.Sprite
  offset: number
}

export const defaultLayerStates: Record<SceneLayer, boolean> = {
  temperature: false,
  airflow: true,
  power: false,
  noise: false,
  links: true,
}

const linkColors = {
  normal: 0x4fe2b1,
  fault: 0xff6670,
  offline: 0x75404b,
}

export class EnvironmentLayers {
  private readonly groups: Record<SceneLayer, THREE.Group> = {
    temperature: new THREE.Group(),
    airflow: new THREE.Group(),
    power: new THREE.Group(),
    noise: new THREE.Group(),
    links: new THREE.Group(),
  }
  private readonly flowParticles: FlowParticle[] = []
  private readonly linkVisuals: LinkVisual[] = []
  private readonly layerStates = { ...defaultLayerStates }
  private detailFocus = false

  constructor(scene: THREE.Scene, private readonly models: Map<string, CabinetModel>) {
    Object.values(this.groups).forEach((group) => scene.add(group))
    this.buildTemperature()
    this.buildAirflow()
    this.buildPower()
    this.buildNoise()
    scene.updateMatrixWorld(true)
    this.buildLinks()
    this.resetLayers()
  }

  setLayer(layer: SceneLayer, visible: boolean) {
    this.layerStates[layer] = visible
    this.applyVisibility()
  }

  setDetailFocus(focused: boolean) {
    this.detailFocus = focused
    this.applyVisibility()
  }

  resetLayers() {
    Object.assign(this.layerStates, defaultLayerStates)
    this.detailFocus = false
    this.applyVisibility()
  }

  private applyVisibility() {
    Object.entries(this.layerStates).forEach(([layer, visible]) => {
      this.groups[layer as SceneLayer].visible = visible && !this.detailFocus
    })
  }

  setSelectedCabinet(cabinetId: string) {
    this.linkVisuals.forEach((visual) => {
      const selected = visual.sourceDeviceId.startsWith(cabinetId) || visual.targetDeviceId.startsWith(cabinetId)
      visual.material.opacity = selected ? 0.92 : 0.22
      visual.label.visible = selected
    })
  }

  update(time: number, delta: number, reducedMotion: boolean) {
    if (this.groups.airflow.visible && !reducedMotion) {
      this.flowParticles.forEach((particle) => {
        particle.mesh.position[particle.axis] += particle.speed * delta
        if (particle.speed > 0 && particle.mesh.position[particle.axis] > particle.max) {
          particle.mesh.position[particle.axis] = particle.min
        }
        if (particle.speed < 0 && particle.mesh.position[particle.axis] < particle.min) {
          particle.mesh.position[particle.axis] = particle.max
        }
      })
    }
    if (this.groups.links.visible) {
      this.linkVisuals.forEach((visual) => {
        const progress = reducedMotion ? visual.offset : (time * 0.00011 + visual.offset) % 1
        visual.packet.position.copy(visual.curve.getPoint(progress))
      })
    }
  }

  private buildTemperature() {
    const canvas = document.createElement('canvas')
    canvas.width = 768
    canvas.height = 512
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建温度云图')
    context.fillStyle = 'rgba(15, 52, 75, 0.32)'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.globalCompositeOperation = 'screen'
    this.models.forEach((model) => {
      const x = ((model.root.position.x + 6.7) / 13.4) * canvas.width
      const y = ((model.root.position.z + 4.3) / 8.6) * canvas.height
      const radius = model.asset.state === 'fault' ? 125 : model.asset.state === 'warning' ? 105 : 78
      const gradient = context.createRadialGradient(x, y, 3, x, y, radius)
      const center = model.asset.state === 'offline'
        ? 'rgba(45, 73, 119, 0.72)'
        : model.asset.temperature >= 35
          ? 'rgba(255, 62, 70, 0.94)'
          : model.asset.temperature >= 32
            ? 'rgba(255, 178, 64, 0.88)'
            : 'rgba(42, 191, 176, 0.55)'
      gradient.addColorStop(0, center)
      gradient.addColorStop(0.45, center.replace(/0\.\d+\)/, '0.34)'))
      gradient.addColorStop(1, 'rgba(10, 45, 68, 0)')
      context.fillStyle = gradient
      context.fillRect(x - radius, y - radius, radius * 2, radius * 2)
    })
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(13.4, 8.6),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide }),
    )
    plane.rotation.x = -Math.PI / 2
    plane.position.y = 0.035
    this.groups.temperature.add(plane)

    this.models.forEach((model) => {
      if (model.asset.state === 'normal') return
      const color = model.asset.state === 'warning' ? 0xf2ad4e : model.asset.state === 'offline' ? 0x496b99 : 0xff4f5d
      const volume = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.78, 2.75, 24, 1, true),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }),
      )
      volume.position.copy(model.root.position).add(new THREE.Vector3(0, 1.4, 0))
      this.groups.temperature.add(volume)
      const label = createLabelSprite(
        model.asset.state === 'offline' ? '无温度数据' : `${model.asset.temperature.toFixed(1)}°C`,
        model.asset.state === 'offline' ? '采集离线' : '机柜热区',
        color,
        1.2,
        0.38,
      )
      label.position.copy(model.root.position).add(new THREE.Vector3(0, 3.55, 0))
      this.groups.temperature.add(label)
    })
  }

  private buildAirflow() {
    const streamMaterial = new THREE.LineBasicMaterial({ color: 0x4bc9dd, transparent: true, opacity: 0.34 })
    const arrowGeometry = new THREE.ConeGeometry(0.075, 0.26, 8)
    const arrowMaterial = new THREE.MeshBasicMaterial({ color: 0x79e9f2, transparent: true, opacity: 0.82 })
    ;[-0.65, 0, 0.65].forEach((z, lane) => {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-6.5, 0.12 + lane * 0.07, z),
          new THREE.Vector3(6.5, 0.12 + lane * 0.07, z),
        ]),
        streamMaterial,
      )
      this.groups.airflow.add(line)
      for (let index = 0; index < 6; index += 1) {
        const arrow = new THREE.Mesh(arrowGeometry, arrowMaterial)
        arrow.rotation.z = -Math.PI / 2
        arrow.position.set(-6 + index * 2.1 + lane * 0.4, 0.17 + lane * 0.07, z)
        this.groups.airflow.add(arrow)
        this.flowParticles.push({ mesh: arrow, axis: 'x', speed: 0.85 + lane * 0.12, min: -6.5, max: 6.5 })
      }
    })

    const exhaustMaterial = new THREE.MeshBasicMaterial({ color: 0xf4a86a, transparent: true, opacity: 0.58 })
    this.models.forEach((model, cabinetId) => {
      if (model.asset.state === 'offline') return
      for (let index = 0; index < 2; index += 1) {
        const arrow = new THREE.Mesh(arrowGeometry, exhaustMaterial)
        arrow.position.copy(model.root.position).add(new THREE.Vector3((index - 0.5) * 0.35, 2.75 + index * 0.45, -0.35))
        this.groups.airflow.add(arrow)
        this.flowParticles.push({ mesh: arrow, axis: 'y', speed: 0.38 + (cabinetId.charCodeAt(1) % 3) * 0.05, min: 2.7, max: 4.5 })
      }
    })
  }

  private buildPower() {
    this.models.forEach((model) => {
      const power = model.asset.powerConsumption
      const height = Math.max(0.08, power * 0.42)
      const color = power > 2.6 ? 0xff6872 : power > 2.1 ? 0xf0b75b : 0x53dbc8
      const bar = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, height, 0.26),
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.5, transparent: true, opacity: 0.85 }),
      )
      bar.position.copy(model.root.position).add(new THREE.Vector3(0.48, 2.66 + height / 2, -0.22))
      this.groups.power.add(bar)
      const label = createLabelSprite(
        `${power.toFixed(2)} kW`,
        model.asset.state === 'offline' ? '电源断开' : `${model.asset.id} 实时功耗`,
        color,
        1.15,
        0.36,
      )
      label.position.copy(model.root.position).add(new THREE.Vector3(0, 3.05 + height, 0))
      this.groups.power.add(label)
    })
  }

  private buildNoise() {
    this.models.forEach((model) => {
      if (model.asset.state === 'offline') return
      for (let index = 0; index < 3; index += 1) {
        const radius = 0.88 + index * 0.27
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(radius, radius + 0.025, 48),
          new THREE.MeshBasicMaterial({ color: 0x72bcec, transparent: true, opacity: 0.36 - index * 0.08, side: THREE.DoubleSide, depthWrite: false }),
        )
        ring.rotation.x = -Math.PI / 2
        ring.position.copy(model.root.position).add(new THREE.Vector3(0, 0.045 + index * 0.004, 0))
        this.groups.noise.add(ring)
      }
      const label = createLabelSprite(`${model.asset.noise} dB`, `${model.asset.id} 噪音`, 0x72bcec, 0.92, 0.3)
      label.position.copy(model.root.position).add(new THREE.Vector3(0, 3.5, 0))
      this.groups.noise.add(label)
    })
  }

  private buildLinks() {
    networkLinks.forEach((link, index) => {
      const sourceCabinetId = link.sourceDeviceId.split('-').slice(0, 2).join('-')
      const targetCabinetId = link.targetDeviceId.split('-').slice(0, 2).join('-')
      const source = this.models.get(sourceCabinetId)?.getDeviceWorldPosition(link.sourceDeviceId)
      const target = this.models.get(targetCabinetId)?.getDeviceWorldPosition(link.targetDeviceId)
      if (!source || !target) return
      const midpoint = source.clone().add(target).multiplyScalar(0.5)
      if (sourceCabinetId === targetCabinetId) {
        midpoint.y += 0.8
        midpoint.z += 1.25
      } else {
        midpoint.y += 1.6 + source.distanceTo(target) * 0.14
      }
      const curve = new THREE.QuadraticBezierCurve3(source, midpoint, target)
      const color = linkColors[link.state]
      const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, depthWrite: false })
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, 0.026, 6, false), material)
      this.groups.links.add(tube)
      const packet = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 10), new THREE.MeshBasicMaterial({ color }))
      packet.visible = link.state !== 'offline'
      packet.position.copy(curve.getPoint(index / networkLinks.length))
      this.groups.links.add(packet)
      const stateLabel = link.state === 'normal' ? '链路正常' : link.state === 'fault' ? '链路告警' : '链路中断'
      const label = createLabelSprite(link.bandwidth, stateLabel, color, 1.05, 0.33)
      label.position.copy(curve.getPoint(0.5)).add(new THREE.Vector3(0, 0.18, 0))
      label.visible = false
      this.groups.links.add(label)
      this.linkVisuals.push({
        sourceDeviceId: link.sourceDeviceId,
        targetDeviceId: link.targetDeviceId,
        curve,
        material,
        packet,
        label,
        offset: index / networkLinks.length,
      })
    })
  }
}
