import * as THREE from 'three'

function colorStyle(color: number) {
  return `#${color.toString(16).padStart(6, '0')}`
}

export function createLabelSprite(
  title: string,
  subtitle: string,
  accent: number,
  scaleX = 1.55,
  scaleY = 0.49,
) {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 180
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法创建三维标签画布')
  context.fillStyle = 'rgba(7, 18, 27, 0.94)'
  context.fillRect(4, 4, 504, 172)
  context.strokeStyle = colorStyle(accent)
  context.lineWidth = 6
  context.strokeRect(5, 5, 502, 170)
  context.fillStyle = '#eefcff'
  context.font = '700 64px ui-monospace, monospace'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(title, 256, subtitle ? 67 : 90)
  if (subtitle) {
    context.fillStyle = colorStyle(accent)
    context.font = '600 27px "PingFang SC", sans-serif'
    context.fillText(subtitle, 256, 132)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.LinearFilter
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false }))
  sprite.scale.set(scaleX, scaleY, 1)
  return sprite
}
