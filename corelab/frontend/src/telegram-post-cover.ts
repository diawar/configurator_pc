const themes = {
  warm: { base: '#201410', accent: '#fb7602', glow: '#793415' },
  graphite: { base: '#161719', accent: '#fb7602', glow: '#424347' },
  blue: { base: '#101827', accent: '#91cfff', glow: '#264366' },
}

export type PostTheme = keyof typeof themes
export const postThemes: { value: PostTheme; title: string }[] = [
  { value: 'warm', title: 'Фирменный оранжевый' },
  { value: 'graphite', title: 'Графитовый' },
  { value: 'blue', title: 'Холодный синий' },
]

function imageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Не удалось прочитать изображение.'))
    image.src = url
  })
}

export async function preparePostPhoto(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
    throw new Error('Выберите JPEG, PNG или WebP размером до 20 МБ.')
  }
  const url = URL.createObjectURL(file)
  try {
    const image = await imageElement(url)
    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Ваш браузер не поддерживает подготовку обложки.')
    ctx.fillStyle = '#201410'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.86)
  } finally {
    URL.revokeObjectURL(url)
  }
}

function titleLines(ctx: CanvasRenderingContext2D, title: string, maxWidth: number) {
  let lines: string[] = []
  for (let size = 76; size >= 40; size -= 4) {
    ctx.font = `700 ${size}px Inter, "Segoe UI", sans-serif`
    lines = ['']
    for (const word of title.trim().split(/\s+/)) {
      const last = lines.at(-1)!
      if (last && ctx.measureText(`${last} ${word}`).width > maxWidth) lines.push(word)
      else lines[lines.length - 1] = last ? `${last} ${word}` : word
    }
    if (lines.length <= 3) return { lines, lineHeight: size * 1.14 }
  }
  return { lines: [lines[0], lines[1], lines.slice(2).join(' ')], lineHeight: 46 }
}

export async function renderPostCover({
  title, brand, hardware, photo, theme, format = 'png',
}: { title: string; brand: string; hardware: string[]; photo: string; theme: PostTheme; format?: 'png' | 'jpeg' }) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1080
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Ваш браузер не поддерживает подготовку обложки.')
  const color = themes[theme]
  const background = ctx.createRadialGradient(900, 530, 0, 880, 560, 1050)
  background.addColorStop(0, color.glow)
  background.addColorStop(1, color.base)
  ctx.fillStyle = background
  ctx.fillRect(0, 0, 1080, 1080)
  if (photo) {
    const image = await imageElement(photo)
    const scale = Math.min(510 / image.naturalWidth, 790 / image.naturalHeight)
    const width = image.naturalWidth * scale
    const height = image.naturalHeight * scale
    ctx.drawImage(image, 773 - width / 2, 535 - height / 2, width, height)
    const shade = ctx.createLinearGradient(440, 0, 570, 0)
    shade.addColorStop(0, color.base)
    shade.addColorStop(1, 'transparent')
    ctx.fillStyle = shade
    ctx.fillRect(440, 0, 130, 1080)
  }
  const maxWidth = photo ? 445 : 910
  ctx.fillStyle = color.accent
  ctx.font = '700 43px Inter, "Segoe UI", sans-serif'
  ctx.fillText(brand, 68, 252, maxWidth)
  ctx.fillStyle = '#fff9f3'
  const { lines, lineHeight } = titleLines(ctx, title, maxWidth)
  lines.forEach((line, index) => ctx.fillText(line, 68, 363 + lineHeight * index, maxWidth))
  ctx.fillStyle = '#e9ddd5'
  ctx.font = '400 31px Inter, "Segoe UI", sans-serif'
  hardware.forEach((line, index) => ctx.fillText(line, 68, 406 + lineHeight * lines.length + 50 * index, maxWidth))
  ctx.fillStyle = color.accent
  ctx.fillRect(68, 965, 64, 5)
  return canvas.toDataURL(`image/${format}`, 0.84)
}
