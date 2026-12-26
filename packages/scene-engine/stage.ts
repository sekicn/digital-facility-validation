import * as T from 'three'

// One transparent floor decal shared by the whole scene, drawn once per viewer.
export function createStage() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1024
  const context = canvas.getContext('2d')!
  context.translate(512, 512)
  const glow = context.createRadialGradient(0, 0, 0, 0, 0, 510)
  glow.addColorStop(0, '#2382ac65')
  glow.addColorStop(0.63, '#2382ac35')
  glow.addColorStop(0.72, '#17d2ee44')
  glow.addColorStop(1, '#1680af00')
  context.fillStyle = glow
  context.fillRect(-512, -512, 1024, 1024)
  function arc(radius: number, width: number, color: string, start = 0, end = 2 * Math.PI) {
    context.beginPath()
    context.strokeStyle = color
    context.lineWidth = width
    context.arc(0, 0, radius, start, end)
    context.stroke()
  }
  arc(356, 2, '#8edff994')
  arc(365, 10, '#23d1ff25')
  arc(411, 1.5, '#88d0ff63')
  for (let i = 0; i < 120; i++) {
    context.fillStyle = i % 10 === 0 ? '#a0faffca' : '#95e4ff70'
    context.fillRect(-1, 375, 2, i % 10 === 0 ? 17 : 6)
    if (i % 30 === 0) arc(411, 4, '#50f3ffdc', -0.16, 0.16)
    context.rotate(Math.PI / 60)
  }
  const map = new T.CanvasTexture(canvas)
  map.colorSpace = T.SRGBColorSpace
  const stage = new T.Mesh(
    new T.PlaneGeometry(1, 1),
    new T.MeshBasicMaterial({
      map,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      blending: T.AdditiveBlending,
    }),
  )
  stage.rotation.x = -Math.PI / 2
  return stage
}
