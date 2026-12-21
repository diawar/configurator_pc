import { createCanvas, Image, GlobalFonts, Path2D } from '@napi-rs/canvas'
import { renderPostCover } from './telegram-post-cover.ts'

const fontDirectory = process.env.POST_COVER_FONT_DIR || '/app/app/assets'
GlobalFonts.registerFromPath(fontDirectory + '/DejaVuSans.ttf')
GlobalFonts.registerFromPath(fontDirectory + '/DejaVuSans-Bold.ttf')
GlobalFonts.registerFromPath(fontDirectory + '/Manrope-500.ttf')
GlobalFonts.registerFromPath(fontDirectory + '/Manrope-800.ttf')
Object.defineProperty(globalThis, 'Path2D', { value: Path2D })
Object.defineProperty(globalThis, 'document', {
  value: { createElement: () => {
    const canvas = createCanvas(1, 1)
    const encode = canvas.toDataURL.bind(canvas)
    canvas.toDataURL = (mime, quality) => encode(mime, quality === undefined ? undefined : Math.round(quality * 100))
    return canvas
  } },
})
Object.defineProperty(globalThis, 'Image', {
  value: class extends Image {
    get naturalWidth() { return this.width }
    get naturalHeight() { return this.height }
    set src(value) {
      const data = /^data:image\/(?:png|jpeg|webp);base64,([\w+/=]+)$/.exec(value)
      if (!data) throw new Error('Expected an embedded product photo.')
      super.src = Buffer.from(data[1], 'base64')
    }
  },
})

let input = ''
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk
const output = await renderPostCover(JSON.parse(input))
process.stdout.write(Buffer.from(output.split(',', 2)[1], 'base64'))
