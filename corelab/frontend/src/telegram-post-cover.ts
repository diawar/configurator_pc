const themes = {
  warm: { base: '#0b0d12', accent: '#ff7916', glow: '#ad3a08' },
  graphite: { base: '#101217', accent: '#fb7602', glow: '#575e6e' },
  blue: { base: '#101827', accent: '#5cdcff', glow: '#264366' },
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
    if (/^https?:/i.test(url)) image.crossOrigin = 'anonymous'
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
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/webp', 0.94)
  } finally {
    URL.revokeObjectURL(url)
  }
}

type Ctx = CanvasRenderingContext2D
type Paint = string | CanvasGradient
export const postLayouts = [
  {value:'auto', title:'Авто · текущий шаблон'},
  {value:'studio', title:'Витрина · крупное фото'},
  {value:'arena', title:'Арена · игровая сборка'},
  {value:'specs', title:'Спецификация · таблица'},
] as const
export type PostLayout = typeof postLayouts[number]['value']

type Cover = {
  layout?: PostLayout
  festive?: boolean
  title: string; brand: string; hardware: string[]; photo: string; theme: PostTheme
  format?: 'png' | 'jpeg'; price?: string; city?: string; logo?: string
  clubPrice?: string; clubDiscount?: number
  details?: { rows: {label: string; value: string}[]; vram?: string }
  cutout?: boolean; benchmark?: { fps: string; resolution: string; cpu: string; source: string; preset: string }
}

const fonts = '"Manrope", "DejaVu Sans", "Segoe UI", Arial, sans-serif'
function text(c:Ctx, value:string, x:number, y:number, size:number, max:number, paint:Paint, weight=700, italic=false){
  const style = (italic ? 'italic ' : '') + (weight >= 650 ? 800 : 500) + ' '
  c.font = style + size + 'px ' + fonts
  const measured = c.measureText(value).width
  if (measured > max) c.font = style + Math.floor(size * max / measured) + 'px ' + fonts
  c.fillStyle = paint
  c.fillText(value,x,y)
}
function polygon(c:Ctx,fill:Paint,...points:number[]){
  c.beginPath()
  for(let i=0;i<points.length;i+=2)c.lineTo(points[i],points[i+1])
  c.closePath()
  c.fillStyle=fill
  c.fill()
}
function glow(c:Ctx,x:number,y:number,w:number,h:number,colour:string){
  c.save()
  c.translate(x,y)
  c.scale(w,h)
  const light=c.createRadialGradient(0,0,0,0,0,1)
  light.addColorStop(0,colour)
  light.addColorStop(1,colour.slice(0,7)+'00')
  c.fillStyle=light
  c.fillRect(-1,-1,2,2)
  c.restore()
}

// Only remove a neutral light background connected to the outer edge.
// Preserve enclosed highlights and the white centres of RGB fans.
function studioPhoto(image:HTMLImageElement, cutout:boolean){
  const canvas=document.createElement('canvas')
  const w=canvas.width=image.naturalWidth, h=canvas.height=image.naturalHeight
  const ctx=canvas.getContext('2d')!
  ctx.drawImage(image,0,0)
  const pixels=ctx.getImageData(0,0,w,h), rgba=pixels.data
  const seen=new Uint8Array(w*h), queue=new Int32Array(w*h)
  let count=0,white=0
  function add(p:number){
    if(seen[p])return
    seen[p]=1
    const i=p*4
    const min=Math.min(rgba[i],rgba[i+1],rgba[i+2])
    if(rgba[i+3]<20 || (cutout && min>=234 && Math.max(rgba[i],rgba[i+1],rgba[i+2])-min<16)){
      if(rgba[i+3]>=20)white++
      queue[count++]=p
    }
  }
  for(let x=0;x<w;x++){add(x);add((h-1)*w+x)}
  for(let y=0;y<h;y++){add(y*w);add(y*w+w-1)}
  if(count<1.35*(w+h))return {canvas,isolated:false}
  for(let n=0;n<count;n++){
    const p=queue[n]
    rgba[p*4+3]=0
    if(p%w)add(p-1)
    if(p%w<w-1)add(p+1)
    if(p>=w)add(p-w)
    if(p<w*(h-1))add(p+w)
  }
  if(count>w*h*.92 || (white && count<w*h*.035))return {canvas,isolated:false}
  ctx.putImageData(pixels,0,0)
  let left=w,top=h,right=0,bottom=0
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    if(rgba[(y*w+x)*4+3]<20)continue
    left=Math.min(x,left);right=Math.max(x,right)
    top=Math.min(y,top);bottom=Math.max(y,bottom)
  }
  const cropped=document.createElement('canvas')
  cropped.width=right-left+1;cropped.height=bottom-top+1
  cropped.getContext('2d')!.drawImage(canvas,-left,-top)
  return {canvas:cropped,isolated:true}
}

let previous: {src:string;cutout:boolean;value:Promise<ReturnType<typeof studioPhoto>>}|undefined
function productPhoto(src:string,cutout:boolean){
  if(!previous||previous.src!==src||previous.cutout!==cutout)
    previous={src,cutout,value:imageElement(src).then(image=>studioPhoto(image,cutout))}
  return previous.value
}

function stage(c:Ctx,theme:PostTheme){
  const {accent,base,glow:halo}=themes[theme]
  c.fillStyle=base
  c.fillRect(0,0,1080,1080)
  glow(c,816,310,710,820,halo)
  const beam=c.createLinearGradient(550,0,963,182)
  beam.addColorStop(0,accent+'33')
  beam.addColorStop(.48,accent)
  beam.addColorStop(1,accent+'22')
  polygon(c,beam,736,0,1080,0,1080,665,437,665)
  polygon(c,'#ffffffad',736,0,739,0,440,665,437,665)
  for (const offset of [16,31,92]){
    const x=736-offset
    polygon(c,accent+'66',x,0,x+2,0,x-297,665,x-299,665)
  }
  const fade=c.createLinearGradient(0,405,0,704)
  fade.addColorStop(0,base+'00')
  fade.addColorStop(.8,base+'eb')
  fade.addColorStop(1,base)
  c.fillStyle=fade
  c.fillRect(0,405,1080,299)
  glow(c,809,627,411,80,accent+'8a')
  glow(c,824,293,390,430,'#ffffff51')
  const shade=c.createLinearGradient(305,0,623,0)
  shade.addColorStop(0,base+'b0')
  shade.addColorStop(1,base+'00')
  c.fillStyle=shade
  c.fillRect(0,0,623,700)
  c.fillStyle=base
  c.fillRect(0,700,1080,380)
}

// Generic illustration, deliberately distinct from a product photograph.
function illustration(c:Ctx,accent:string){
  c.save()
  c.translate(785,447)
  const metal=c.createLinearGradient(-220,-260,210,240)
  metal.addColorStop(0,'#49505e');metal.addColorStop(.35,'#171c27');metal.addColorStop(.8,'#090c13');metal.addColorStop(1,'#303845')
  polygon(c,metal,-219,-222,24,-291,224,-243,-16,-163)
  polygon(c,'#090b14',-219,-222,-16,-163,-16,331,-219,239)
  polygon(c,metal,-16,-163,224,-243,224,241,-16,331)
  polygon(c,'#060911',-1,-152,209,-222,209,226,-1,306)
  function fan(x:number,y:number,r:number,side=false){
    c.save();c.translate(x,y);c.transform(1,side ? .33 : -.34,0,1,0,0);c.scale(1,.88)
    glow(c,0,0,r*1.24,r*1.24,accent+'99')
    for(let n=0;n<9;n++){
      c.rotate(Math.PI*2/9)
      c.beginPath();c.moveTo(0,0);c.quadraticCurveTo(0,-r*.75,r*.32,-r*.85)
      c.quadraticCurveTo(r,-r*.55,0,0);c.fillStyle=accent+'ad';c.fill()
    }
    for(const radius of [r,r*.86,r*.25]){
      c.beginPath();c.arc(0,0,radius,0,Math.PI*2)
      c.shadowColor=accent;c.shadowBlur=15;c.strokeStyle=radius===r?'#fffbec':accent
      c.lineWidth=radius===r?4:2;c.stroke()
    }
    c.restore()
  }
  for(let k=0;k<3;k++)fan(103,-101+157*k,80)
  fan(-158,-117,43,true)
  for(let x=-95;x<-39;x+=15)polygon(c,accent,x,-113,x+5,-111,x+5,-1,x,-3)
  polygon(c,metal,-201,14,-36,73,-36,135,-201,67)
  polygon(c,accent,-201,20,-36,79,-36,83,-201,24)
  polygon(c,metal,-215,147,-23,227,-23,318,-215,233)
  polygon(c,'#afdaff1a',-212,-207,-23,-151,-23,-59,-212,113)
  polygon(c,'#ffffff70',-219,-222,-16,-163,224,-243,-16,-159)
  polygon(c,accent,-16,-159,-13,-160,-13,321,-16,323)
  c.restore()
}
function heading(c:Ctx,title:string,accent:string){
  const words=title.trim().split(/\s+/)
  let lines:string[]=[]
  for(let size=118;size>=42;size-=4){
    c.font='800 '+size+'px '+fonts
    lines=['']
    for(const word of words){
      const test=(lines.at(-1)+' '+word).trim()
      if(lines.at(-1)&&c.measureText(test).width>503)lines.push(word)
      else lines[lines.length-1]=test
    }
    if(lines.length<=3 && lines.length*size<=238 || size===42){
      if(lines.length>3)lines=[lines[0],lines[1],lines.slice(2).join(' ')]
      lines.forEach((line,i)=>{
        const y=251+size*.34+(i-(lines.length-1)/2)*size*.97
        text(c,line,49,y,size,475,i===0?'#ffffff':accent,900)
      })
      break
    }
  }
}

function glyph(c:Ctx,label:string,x:number,y:number,accent:string){
  label=label.toUpperCase()
  c.save()
  c.translate(x,y)
  c.lineWidth=3
  c.lineCap='round'
  c.lineJoin='round'
  c.strokeStyle=accent
  const box=(w:number,h:number)=>{
    c.beginPath();c.roundRect(-w/2,-h/2,w,h,4);c.stroke()
  }
  const path=(d:string)=>c.stroke(new Path2D(d))
  if(label==='ПРОЦЕССОР'){
    box(38,38);box(20,20)
    for(let i=0;i<4;i++){
      path('M-10 -20v-6 M0 -20v-6 M10 -20v-6')
      c.rotate(Math.PI/2)
    }
  }else if(label.startsWith('ВИДЕО')){
    box(52,34)
    for(const dx of [-11,11]){
      c.beginPath();c.arc(dx,0,8,0,2*Math.PI);c.stroke()
    }
    path('M-26 -23v46 M-16 18v4h18v-4')
  }else if(label==='ОЗУ'){
    box(52,27)
    path('M-17 -6v10 M-6 -6v10 M6 -6v10 M17 -6v10 M-21 14v5h17v-5 M3 14v5h18v-5')
  }else if(label==='БЛОК ПИТАНИЯ'){
    path('M5 -24L-16 3H-2L-6 24L17 -4H3Z')
  }else{
    box(40,46)
    path('M-13 12h11 M10 12h1 M-13 -12h26')
  }
  c.restore()
}

function spec(c:Ctx,kind:string,model:string,y:number,accent:string){
  glyph(c,kind,84,y+19,accent)
  text(c,kind,138,y,26,383,'#cbd0db',600)
  text(c,model,136,y+53,47,389,'#ffffff',700)
}

function footer(c:Ctx,opts:Cover,accent:string){
  const {price,benchmark}=opts
  if(!benchmark){
    text(c,price?'Цена в рассрочку':'Сборка',54,974,42,410,'#f4f5fa',600)
    c.save()
    c.textAlign='right'
    text(c,price?.replace(/\s/g,' ')||'На заказ',1026,993,104,535,accent,900)
    c.restore()
    return
  }
  text(c,price?'Цена в рассрочку':'Сборка',54,913,36,480,'#f4f5fa',600)
  text(c,price?.replace(/\s/g,' ')||'На заказ',49,1020,108,490,accent,900)
  if(benchmark){
    text(c,'COUNTER-STRIKE 2  /  '+benchmark.resolution,601,898,28,424,'#f9f9fc')
    text(c,benchmark.fps+' FPS',599,968,66,425,'#ffffff',900)
    text(c,'Тест GPU · '+benchmark.cpu,601,1005,24,423,'#d0d3db',500)
    text(c,benchmark.source+' · '+benchmark.preset,601,1036,23,423,'#b9bfca',500)
  }
}

// A product-led layout for builds with a dedicated GPU and a supplied photo.
async function productPoster(c:Ctx,opts:Cover){
  const {accent,base}=themes[opts.theme]
  const [cpu,gpu]=opts.hardware
  const {canvas:src,isolated}=await productPhoto(opts.photo,opts.cutout!==false)
  const ink='#13151a'
  const white='#faf9f5'
  const paper=opts.theme==='blue'?'#e7f2fa':opts.theme==='graphite'?'#d7d9dd':'#f1ede6'
  c.fillStyle=paper
  c.fillRect(0,0,1080,1080)
  c.save()
  c.fillStyle='#17191e24'
  for(let x=12;x<530;x+=19)for(let y=144;y<1030;y+=19)c.fillRect(x,y,2,2)
  const disc=c.createLinearGradient(0,200,410,866)
  disc.addColorStop(0,accent)
  disc.addColorStop(1,opts.theme==='blue'?'#197edb':'#f0450b')
  c.fillStyle=disc
  c.beginPath();c.arc(192,502,362,0,Math.PI*2);c.fill()
  c.strokeStyle='#19191940';c.lineWidth=2
  c.beginPath();c.arc(192,502,380,0,Math.PI*2);c.stroke()
  c.restore()

  const icon=opts.logo?await imageElement(opts.logo).catch(()=>null):null
  if(icon)c.drawImage(icon,41,39,63,63)
  text(c,opts.brand,icon?114:42,95,56,280,ink,900,true)
  if(opts.city)text(c,opts.city,425,80,35,237,ink,600)
  c.fillStyle=ink;c.fillRect(42,117,996,3)
  c.fillStyle=base
  c.beginPath();c.roundRect(503,151,548,895,38);c.fill()
  const scale=Math.min((opts.benchmark?493:510)/src.width,(opts.benchmark?689:824)/src.height)
  const w=src.width*scale,h=src.height*scale,x=272-w/2,y=(opts.benchmark?526:592)-h/2
  c.save()
  if(isolated){
    glow(c,273,y+h-6,w*.62,54,'#000000a8')
    c.shadowBlur=32;c.shadowOffsetY=18;c.shadowColor='#10101270'
  }else{
    c.beginPath();c.roundRect(x,y,w,h,24);c.clip()
  }
  c.drawImage(src,x,y,w,h)
  c.restore()

  c.textAlign='right'
  text(c,opts.title,1036,82,44,347,ink,750)
  c.textAlign='left'
  const family=gpu.match(/^(?:GeForce|Radeon|Intel)\s+/i)?.[0]??''
  text(c,family.trim()||'Видеокарта',571,228,34,252,accent,650)
  if(opts.details?.vram){
    c.strokeStyle=accent;c.lineWidth=2
    c.beginPath();c.roundRect(853,190,144,58,29);c.stroke()
    c.textAlign='center'
    text(c,opts.details.vram+' ГБ',925,231,32,121,accent)
    c.textAlign='left'
  }
  text(c,gpu.slice(family.length),566,325,82,438,white,800)
  const list=[...(cpu?[{label:'Процессор',value:cpu}]:[]),...(opts.details?.rows??[])]
  const spacing=442/Math.max(4,list.length)
  list.forEach(({label,value},i)=>{
    const y=359+i*spacing
    c.fillStyle='#ffffff29';c.fillRect(569,y,426,2)
    glyph(c,label,599,y+spacing/2,accent)
    text(c,label,661,y+39,29,330,'#bdc3ce',500)
    text(c,value,659,y+87,43,339,white,700)
  })
  if(!opts.clubPrice){
    c.fillStyle=accent
    c.beginPath();c.roundRect(527,815,500,206,25);c.fill()
    text(c,opts.price?'Цена в рассрочку':'Сборка',562,881,36,428,ink,600)
    text(c,opts.price?.replace(/\s/g,' ')||'На заказ',556,980,87,435,ink,800)
  }
  const test=opts.benchmark
  if(test){
    c.fillStyle=paper;c.fillRect(0,917,488,163)
    text(c,'CS2 · '+test.resolution+'  /  '+test.fps+' FPS',40,964,39,433,ink,900)
    text(c,'Тест видеокарты с '+test.cpu,40,1004,25,427,ink,600)
    text(c,test.source+' · '+test.preset,40,1040,24,427,ink,500)
  }
}

async function tower(c:Ctx,opts:Cover,x:number,y:number,width:number,height:number){
  c.save()
  c.translate(x,y)
  if(opts.photo){
    const {canvas:src,isolated}=await productPhoto(opts.photo,opts.cutout!==false)
    const scale=Math.min(width/src.width,height/src.height)
    const w=src.width*scale,h=src.height*scale
    if(isolated){
      glow(c,0,h/2,w*.6,26,'#0304068c')
      c.shadowBlur=24;c.shadowOffsetY=12;c.shadowColor='#00000044'
    }else{
      c.beginPath();c.roundRect(-w/2,-h/2,w,h,18);c.clip()
    }
    c.drawImage(src,-w/2,-h/2,w,h)
  }else{
    const scale=Math.min(width/450,height/630)
    c.scale(scale,scale);c.translate(-785,-467)
    illustration(c,themes[opts.theme].accent)
  }
  c.restore()
}

function componentRows(opts:Cover){
  const [cpu,gpu]=opts.hardware
  return [
    {label:'ПРОЦЕССОР',value:cpu},
    {label:'ВИДЕОКАРТА'+(opts.details?.vram?'  /  '+opts.details.vram+' ГБ':''),value:gpu},
    ...opts.details?.rows??[],
  ].filter(row=>row.value)
}

async function layoutPoster(c:Ctx,opts:Cover){
  const {base,accent,glow:light}=themes[opts.theme]
  const paper=opts.theme==='warm'?'#faf6ef':opts.theme==='blue'?'#eef7ff':'#f3f4f6'
  const studio=opts.layout==='studio', arena=opts.layout==='arena'
  const ink=studio?base:'#ffffff'
  const rows=componentRows(opts)
  const rect=(x:number,y:number,w:number,h:number,fill:Paint,r=0)=>{
    c.fillStyle=fill
    c.beginPath();c.roundRect(x,y,w,h,r);c.fill()
  }
  const rule=(x:number,y:number,endX:number,endY:number,color:string,width=2)=>{
    c.beginPath();c.moveTo(x,y);c.lineTo(endX,endY);c.lineWidth=width;c.strokeStyle=color;c.stroke()
  }
  rect(0,0,1080,1080,studio?paper:base)
  const icon=opts.logo?await imageElement(opts.logo).catch(()=>null):null
  if(icon)c.drawImage(icon,52,47,54,54)
  text(c,opts.brand,icon?119:52,91,46,480,studio?base:accent,900,true)
  c.textAlign='right'
  text(c,opts.city||'',1028,87,32,400,ink,600)
  const cityWidth=Math.min(400,c.measureText(opts.city||'').width)
  if(opts.city){
    c.fillStyle=accent;c.beginPath();c.arc(1000-cityWidth,76,9,0,Math.PI*2);c.fill()
  }
  c.textAlign='left'
  if(arena){
    const [cpu,gpu]=opts.hardware
    const hero=gpu||cpu
    glow(c,540,485,730,480,light)
    // Perspective floor and illuminated rails frame the actual case.
    c.save()
    c.beginPath();c.rect(0,299,1080,395);c.clip()
    for(let i=-14;i<=14;i++)rule(540+24*i,584,540+96*i,704,accent+'33')
    for(let i=0;i<7;i++)rule(0,584+3*i*i,1080,584+3*i*i,accent+'33')
    for(const side of [-1,1]){
      c.save();c.translate(540,0);c.scale(side,1)
      for(let i=0;i<8;i++){
        const x=204+i*61
        rule(x,585,x+188,310,accent+'25',2)
      }
      c.shadowBlur=22;c.shadowColor=accent
      rule(264,584,450,311,accent,9)
      rule(299,584,485,311,accent+'99',3)
      rule(264,584,589,584,accent,4)
      c.restore()
    }
    c.restore()
    c.textAlign='center'
    text(c,opts.title.toUpperCase(),540,184,60,948,'#eff5ff',700,true)
    if(hero)text(c,hero+(gpu&&opts.details?.vram?'  /  '+opts.details.vram+' ГБ':''),540,270,77,974,accent,900)
    await tower(c,opts,540,489,427,382)
    const specs=[...(gpu&&cpu?[{label:'ПРОЦЕССОР',value:cpu}]:[]),...opts.details?.rows??[]]
    specs.forEach(({label,value},i)=>{
      const w=1010/specs.length,x=35+i*w
      if(i)rule(x,729,x,804,'#ffffff38')
      text(c,label,x+w/2,747,24,w-22,accent,600)
      text(c,value,x+w/2,798,38,w-22,'#fff',700)
    })
    c.textAlign='left'
  }else{
    const x=studio?579:54, width=studio?451:518
    if(studio){
      const backdrop=c.createLinearGradient(0,180,490,790)
      backdrop.addColorStop(0,accent+'18');backdrop.addColorStop(1,accent+'be')
      rect(48,152,484,653,backdrop,242)
      for(let i=0;i<3;i++){
        c.beginPath();c.arc(290,394,216-i*16,Math.PI,Math.PI*2)
        c.strokeStyle='#ffffffaa';c.lineWidth=2;c.stroke()
      }
      glow(c,287,766,280,36,'#1b161844')
      await tower(c,opts,290,485,422,554)
      text(c,opts.title,x,218,73,width,base,900)
    }else{
      rule(54,126,1026,126,'#ffffff38')
      rect(54,165,12,73,accent)
      text(c,opts.title,94,237,93,922,ink,900)
      rect(608,280,420,526,'#ffffff09',22)
      for(let px=626;px<1020;px+=22)for(let py=298;py<800;py+=22)rect(px,py,3,3,'#ffffff28')
      glow(c,818,538,239,266,light+'a0')
      for(const dx of [1,-1])for(const dy of [1,-1]){
        const a=818-dx*210,b=543-dy*263
        rule(a,b,a+dx*40,b,accent,4);rule(a,b,a,b+dy*40,accent,4)
      }
      await tower(c,opts,818,539,361,458)
    }
    const step=Math.min(150,548/rows.length)
    rows.forEach(({label,value},i)=>{
      const y=267+i*step
      if(studio||i)rule(x,y,x+width,y,studio?'#131c2a28':'#ffffff30')
      if(!studio)glyph(c,label,x+30,y+55,accent)
      const left=studio?0:84
      text(c,label,x+left,y+38,25,width-left,studio?'#596271':'#bdc8d9',600)
      text(c,value,x+left,y+86,43,width-left,ink,750)
    })
  }
  if(opts.clubPrice&&!opts.benchmark)return
  const price=opts.price?.replace(/\s/g,' ')||'На заказ'
  const label=opts.price?'Цена в рассрочку':'Сборка'
  if(opts.benchmark){
    rect(0,837,1080,243,base);rect(0,837,1080,4,accent)
    footer(c,opts,accent)
  }else if(studio){
    rect(47,855,986,176,base,34)
    rect(82,913,7,60,accent,3)
    text(c,label,111,955,37,350,paper,600)
    c.textAlign='right'
    text(c,price,992,978,100,494,'#fff',900)
  }else if(arena){
    rule(53,852,1027,852,accent+'66')
    c.textAlign='center'
    text(c,label,540,911,35,850,'#d7e3ee',600)
    text(c,price,540,1030,128,977,accent,900,true)
  }else{
    rect(0,855,1080,225,accent)
    text(c,label,52,980,41,371,base,650)
    c.textAlign='right'
    text(c,price,1026,1007,116,563,base,900)
  }
  c.textAlign='left'
}

function garland(c:Ctx){
  c.save()
  const colors=['#ffb532','#ff5843','#39d4a4','#ffd46b']
  const height=(t:number)=>-5+68*t*(1-t)
  c.lineWidth=3
  c.strokeStyle='#22463e'
  for(let i=0;i<3;i++){
    const start=i*360
    c.beginPath()
    c.moveTo(start,-5)
    c.quadraticCurveTo(start+180,29,start+360,-5)
    c.stroke()
    for(let j=0;j<7;j++){
      const t=(j+.5)/7
      const color=colors[(i*7+j)%colors.length]
      c.save()
      c.translate(start+360*t,height(t))
      c.rotate(.36*Math.sin((i*7+j)*2.4))
      glow(c,0,13,25,26,color+'85')
      c.fillStyle='#22463e'
      c.fillRect(-4,-1,8,8)
      const bulb=c.createRadialGradient(-2,11,1,0,14,11)
      bulb.addColorStop(0,'#fffde9')
      bulb.addColorStop(.55,color)
      bulb.addColorStop(1,color)
      c.fillStyle=bulb
      c.beginPath()
      c.ellipse(0,14,7,9,0,0,Math.PI*2)
      c.fill()
      c.restore()
    }
  }
  c.restore()
}

export async function renderPostCover(opts:Cover){
  if (document.fonts) await document.fonts.load('800 40px Manrope')
  const {format='png'}=opts
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=1080
  const c=canvas.getContext('2d')
  if(!c)throw new Error('Ваш браузер не поддерживает подготовку обложки.')
  c.imageSmoothingQuality='high'
  if(opts.layout && opts.layout!=='auto')await layoutPoster(c,opts)
  else if(opts.photo && opts.hardware[1])await productPoster(c,opts)
  else await classicPoster(c,opts)
  if (opts.festive) garland(c)
  if (opts.clubPrice) {
    c.fillStyle = '#10141c'
    c.beginPath()
    c.roundRect(36, 850, 1008, 191, 26)
    c.fill()
    c.fillStyle = '#222b36'
    c.beginPath()
    c.roundRect(51, 866, 589, 159, 18)
    c.fill()
    c.textAlign = 'left'
    text(c, 'Клубная цена при полной оплате', 76, 906, 30, 528, '#e9eff6', 600)
    text(c, opts.clubPrice, 74, 975, 62, 528, opts.festive ? '#93e2bb' : themes[opts.theme].accent, 750)
    if (opts.clubDiscount) text(c, `Новогодняя скидка −${opts.clubDiscount}% уже учтена`, 76, 1008, 25, 528, '#c3d2de', 500)
    text(c, 'Цена в рассрочку', 676, 906, 30, 346, '#c3d2de', 600)
    text(c, opts.price || 'На заказ', 674, 975, 57, 346, '#f4f5fa', 750)
  }
  if(opts.photo){
    const auto=(!opts.layout||opts.layout==='auto')&&opts.hardware[1]
    const light=auto||(opts.layout==='studio'&&!opts.benchmark)
      ||(opts.layout==='specs'&&!opts.benchmark&&!opts.clubPrice)
    c.textAlign='center'
    text(c,'Фото корпуса для примера. Внешний вид собранного ПК может отличаться.',
      540,1069,23,1010,light?'#383939':'#c2c9d2',500)
  }
  return encodePost(c.canvas,format)
}

async function classicPoster(c:Ctx,opts:Cover){
  const {title,brand,hardware,photo,theme,city,logo}=opts
  const {accent}=themes[theme]
  const rows = opts.details?.rows ?? []
  const compact = rows.length > 0
  stage(c,theme)
  if(photo){
    const {canvas:src,isolated}=await productPhoto(photo,opts.cutout!==false)
    const scale=Math.min(506/src.width,(compact ? 640 : 751)/src.height)
    const w=src.width*scale,h=src.height*scale
    const x=802-w/2,y=(compact ? 354 : 421)-h/2
    c.save()
    if(!isolated){
      c.beginPath();c.roundRect(x,y,w,h,28);c.clip()
    }else{
      glow(c,794,y+h-5,w*.59,42,'#030406')
      c.shadowBlur=28;c.shadowOffsetY=14;c.shadowColor='#000000ab'
    }
    c.drawImage(src,x,y,w,h)
    c.restore()
  }else{
    c.save()
    if(compact){c.translate(83,-59);c.scale(.92,.92)}
    illustration(c,accent)
    c.restore()
  }
  const icon=logo?await imageElement(logo).catch(()=>null):null
  if(icon)c.drawImage(icon,51,40,59,59)
  const start=icon?122:54
  text(c,brand,start,88,50,232,accent,900,true)
  if(city){
    const divider=start+Math.min(232,c.measureText(brand).width)+26
    c.fillStyle='#ffffff52';c.fillRect(divider,52,2,40)
    text(c,city,divider+24,84,32,528-divider,'#f2f2f6',600)
  }
  heading(c,title,accent)
  const labels=['ПРОЦЕССОР',opts.details?.vram ? 'ВИДЕОКАРТА  /  '+opts.details.vram+' ГБ' : 'ВИДЕОКАРТА']
  hardware.slice(0,2).forEach((model,i)=>model && spec(c,labels[i],model,compact ? 449+i*127 : 504+i*146,accent))
  if(compact){
    c.fillStyle='#ffffff0d'
    c.beginPath();c.roundRect(38,710,1004,133,25);c.fill()
    const width=1004/rows.length
    rows.forEach(({label,value},i)=>{
      const x=38+i*width
      if(i){c.fillStyle='#ffffff30';c.fillRect(x,740,2,74)}
      glyph(c,label,x+55,775,accent)
      text(c,label,x+104,762,25,width-122,'#cbd0db',600)
      text(c,value,x+103,813,40,width-122,'#ffffff',700)
    })
  }
  if(!opts.clubPrice||opts.benchmark)footer(c,opts,accent)
}

function encodePost(canvas:HTMLCanvasElement,format:'png'|'jpeg'){
  if(format==='png')return canvas.toDataURL('image/png')
  for(const q of [.94,.88,.8,.72,.62]){
    const url=canvas.toDataURL('image/jpeg',q)
    if(url.length<920000)return url
  }
  throw new Error('Обложка получилась слишком большой.')
}
