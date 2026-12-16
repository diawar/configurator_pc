import { useEffect, useState, type FormEvent } from 'react'
import { useOutletContext } from 'react-router-dom'
import { adminFetch } from './admin-fetch'
import { AppIcon } from './icons'
import { postThemes, preparePostPhoto, renderPostCover, type PostTheme } from './telegram-post-cover'
import { TelegramPostPublisher } from './telegram-post-publisher'
import './catalog.css'
import './telegram-posts.css'
import cs2 from './post-cs2.json'

type Part = { name: string; quantity: number; sku: string; category?: string | null }
type Calculation = {
  id: number; city: string; cities: string[]; parts: Part[]
  club_price: string | null; available: boolean; checked_at: string
  purpose: 'gaming' | 'office' | 'creative' | null
}
type Summary = { id: number; city: string | null; created_at: string }
type Benchmark = { game: string; fps: string; settings: string; source: string; id: number }
type Draft = { orderId: number | null; city: string; title: string; intro: string; theme: PostTheme; photo: string; benchmarks: Benchmark[]; shortParts?: boolean }
type Workspace = { username?: string; organization?: { id: number; short_name?: string | null; name: string } }

const emptyDraft: Draft = { orderId: null, city: '', title: '', intro: '', theme: 'warm', photo: '', benchmarks: [] }
const formatMoney = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const overAppUrl = 'https://t.me/over_pc_configurator_bot'
const postTitle = { gaming: 'Игровой ПК', office: 'ПК для офиса', creative: 'ПК для работы и творчества' }

function loadDraft(key: string): Draft {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    return value && postThemes.some(theme => theme.value === value.theme) && Array.isArray(value.benchmarks) ? value : emptyDraft
  } catch { return emptyDraft }
}

async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await adminFetch(`${import.meta.env.VITE_API_URL ?? ''}/api/v1/admin/telegram-posts/${path}`, {
    credentials: 'include', signal,
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || body === null) throw new Error(typeof body?.detail === 'string' ? body.detail : 'Не удалось получить данные расчёта.')
  return body
}

function hardwareLabel(part: Part, kind: 'cpu' | 'gpu') {
  const model = kind === 'cpu'
    ? part.name.match(/(?:Ryzen\s+\d\s+\d{4,5}[A-Z0-9]*|Core\s+i[3579][\s-]+\d{4,5}[A-Z]*|Core\s+Ultra\s+[3579]\s+\d{3}[A-Z]*)/i)
    : part.name.match(/(?:GeForce\s+)?(?:RTX|GTX)\s*\d{4}(?:\s*Ti)?(?:\s*SUPER)?|(?:Radeon\s+)?RX\s*\d{3,4}(?:\s*(?:XTX|XT|GRE))?|Arc\s+[AB]\d{3}/i)
  return model?.[0] ?? part.name.replace(/^(?:Процессор|Видеокарта)\s+/i, '').slice(0, 46)
}

export function measuredFps(calc:Calculation, resolution='1080p'):Benchmark|undefined {
  if(calc.purpose!=='gaming')return
  const cards=calc.parts.filter(p=>p.category==='Видеокарты'||p.name.startsWith('Видеокарта '))
  if(cards.length!==1||cards[0].quantity!==1||/laptop|mobile|мобильн/i.test(cards[0].name))return
  const card=cards[0]
  const gb=card.name.match(/(?:^|[\s,/(-])(\d{1,2})\s*(?:GB|ГБ)(?![a-zа-я])/i)?.[1]
  const normalize=(s:string)=>s.toUpperCase().replace(/GEFORCE|RADEON|\s/g,'')
  const model=normalize(hardwareLabel(card,'gpu'))
  const row=cs2.observations.find(([name,size])=>normalize(String(name))===model&&size===Number(gb))
  const sample=row?.[2+cs2.resolutions.indexOf(resolution)]
  if(!Array.isArray(sample)||!sample[0])return
  return {id:1,game:cs2.title,fps:String(sample[0]).replace('.',','),settings:resolution+' · '+cs2.preset,
    source:cs2.source+' · тест видеокарты с '+cs2.testCpu+' · '+cs2.url}
}

function completeBenchmark({ game, fps, settings, source }: Benchmark) {
  return Boolean(game.trim() && /^\d{1,4}(?:[.,]\d)?$/.test(fps.trim())
    && Number(fps.replace(',', '.')) > 0 && settings.trim() && source.trim())
}

function Editor({ storageKey, brand, over }: { storageKey: string; brand: string; over: boolean }) {
  const [draft, setDraft] = useState(() => loadDraft(storageKey))
  const [orderNumber, setOrderNumber] = useState(() => draft.orderId?.toString() ?? '')
  const [selected, setSelected] = useState(() => draft.orderId ? { id: draft.orderId, city: draft.city } : null)
  const [recent, setRecent] = useState<Summary[]>([])
  const [calc, setCalc] = useState<Calculation | null>(null)
  const [loading, setLoading] = useState(Boolean(selected))
  const [listError, setListError] = useState('')
  const [calculationError, setCalculationError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [cover, setCover] = useState('')
  const [coverError, setCoverError] = useState('')
  const [photoLoading, setPhotoLoading] = useState(false)
  const update = (changes: Partial<Draft>) => { setDraft(value => ({ ...value, ...changes })); setNotice('') }

  useEffect(() => {
    const controller = new AbortController()
    request<{ items: Summary[] }>('calculations', controller.signal).then(data => setRecent(data.items))
      .catch(() => { if (!controller.signal.aborted) setListError('Список расчётов недоступен. Можно ввести номер вручную.') })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!selected) return
    const controller = new AbortController()
    const cityParam = selected.city ? `?city=${encodeURIComponent(selected.city)}` : ''
    request<Calculation>(`calculations/${selected.id}${cityParam}`, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setCalc(result)
      setDraft(current => {
        if (current.orderId === result.id) return { ...current, city: result.city }
        const generatedTitle = result.purpose ? postTitle[result.purpose] : 'Готовая сборка ПК'
        const measured=measuredFps(result)
        return { ...emptyDraft, orderId: result.id, city: result.city, title: generatedTitle,
          benchmarks:measured?[measured]:[], shortParts:Boolean(measured) }
      })
    }).catch(reason => {
      if (!controller.signal.aborted) setCalculationError(reason instanceof Error ? reason.message : 'Не удалось получить расчёт.')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [selected])

  const cpu = calc?.parts.find(part => part.category === 'Процессоры' || part.name.startsWith('Процессор '))
  const gpu = calc?.parts.find(part => part.category === 'Видеокарты' || part.name.startsWith('Видеокарта '))
  const cpuLabel = cpu ? hardwareLabel(cpu, 'cpu') : ''
  const gpuLabel = gpu ? hardwareLabel(gpu, 'gpu') : ''
  const hasCalculation = Boolean(calc)
  const { title, photo, theme } = draft
  useEffect(() => {
    if (!hasCalculation || !title.trim()) return
    let active = true
    setCover('')
    setCoverError('')
    renderPostCover({ title, brand, hardware: [cpuLabel, gpuLabel].filter(Boolean), photo, theme })
      .then(image => { if (active) setCover(image) })
      .catch(() => { if (active) setCoverError('Не удалось подготовить обложку.') })
    return () => { active = false }
  }, [hasCalculation, title, brand, cpuLabel, gpuLabel, photo, theme])

  function selectCalculation(id: number, city = '') {
    setSelected({ id, city })
    setLoading(true)
    setCalculationError('')
    setActionError('')
    setNotice('')
  }

  function loadCalculation(event: FormEvent) {
    event.preventDefault()
    if (loading || photoLoading) return
    const id = Number(orderNumber)
    if (!/^[1-9][0-9]{0,9}$/.test(orderNumber) || id > 2147483647) {
      setCalculationError('Введите номер готового расчёта.')
      return
    }
    selectCalculation(id, id === draft.orderId ? draft.city : '')
  }

  async function addPhoto(file?: File) {
    if (!file) return
    setPhotoLoading(true)
    setActionError('')
    try { update({ photo: await preparePostPhoto(file) }) }
    catch (reason) { setActionError(reason instanceof Error ? reason.message : 'Не удалось загрузить фото.') }
    finally { setPhotoLoading(false) }
  }

  function changeBenchmark(id: number, field: keyof Omit<Benchmark, 'id'>, value: string) {
    update({ benchmarks: draft.benchmarks.map(row => row.id === id ? { ...row, [field]: value } : row) })
  }

  function saveDraft() {
    setActionError('')
    try {
      localStorage.setItem(storageKey, JSON.stringify(draft))
      setNotice('Черновик сохранён в этом браузере.')
    } catch { setActionError('Не удалось сохранить черновик. В браузере может не хватать места.') }
  }

  const benchmarks = draft.benchmarks.filter(completeBenchmark)
  const price = calc?.club_price ? formatMoney.format(Number(calc.club_price)) + ' ₸' : ''
  const appUrl = over ? overAppUrl : ''
  const chosenParts = draft.shortParts ? [cpu, gpu].filter((part): part is Part => Boolean(part)) : calc?.parts
  const captionParts = chosenParts?.length ? chosenParts : calc?.parts.slice(0, 3)
  const postCaption = calc && title.trim() ? [
    title.trim(),
    draft.intro.trim(),
    captionParts?.map(p => `• ${p.name}${p.quantity > 1 ? ` × ${p.quantity}` : ''}`).join('\n'),
    price ? `Клубная цена в г. ${calc.city} — ${price}` : '',
    benchmarks.length ? ['FPS в играх', ...benchmarks.map(row =>
      `• ${row.game.trim()} — ${row.fps.trim()} FPS · ${row.settings.trim()} · ${row.source.trim()}`)].join('\n') : '',
  ].filter(Boolean).join('\n\n') : ''

  async function copyCaption() {
    setActionError('')
    const text = appUrl ? `${postCaption}\n\nПодобрать свой ПК\n${appUrl}` : postCaption
    try { await navigator.clipboard.writeText(text); setNotice('Текст скопирован.') }
    catch { setActionError('Не удалось скопировать автоматически. Выделите текст в предпросмотре.') }
  }

  const currentCaption = !loading && !calculationError && Boolean(postCaption)
  return <section className="catalog-page telegram-posts">
    <div className="catalog-heading"><div><h1>Публикации в ТГ</h1><p>Подготовьте пост из готового расчёта.</p></div>
      {over && <a className="catalog-button" href="https://t.me/over_shop_kz" target="_blank" rel="noreferrer"><AppIcon name="arrow-up-right" /> @over_shop_kz</a>}
    </div>
    <div className="telegram-post-layout">
      <div className="catalog-card telegram-post-editor">
        <form className="telegram-post-section" onSubmit={loadCalculation}>
          <h2>Готовый расчёт</h2>
          <div className="telegram-post-load">
            <label>Номер расчёта<input inputMode="numeric" maxLength={10} value={orderNumber} onChange={e => setOrderNumber(e.target.value)} /></label>
            <button className="catalog-button" disabled={loading || photoLoading}>Загрузить</button>
          </div>
          {recent.length > 0 && <label>Последние расчёты<select value={recent.some(row => String(row.id) === orderNumber) ? orderNumber : ''}
            disabled={loading || photoLoading} onChange={e => {
              setOrderNumber(e.target.value)
              if (e.target.value) selectCalculation(Number(e.target.value))
            }}>
            <option value="">Выберите расчёт</option>
            {recent.map(row => <option key={row.id} value={row.id}>№{row.id} · {[row.city, new Date(row.created_at).toLocaleDateString('ru-RU')].filter(Boolean).join(' · ')}</option>)}
          </select></label>}
          {listError && <p className="catalog-muted">{listError}</p>}
          {loading && <p role="status" className="catalog-muted">Проверяем цену и наличие…</p>}
          {calculationError && <p className="telegram-post-error" role="alert">{calculationError}</p>}
        </form>
        {calc && <>
          <section className="telegram-post-section">
            <h2>Цена и наличие</h2>
            <div className="telegram-post-load">
              <label>Город<select value={calc.city} disabled={loading || calc.cities.length === 0}
                onChange={e => selectCalculation(calc.id, e.target.value)}>
                {!calc.cities.length && <option value="">Филиалов нет</option>}
                {calc.cities.map(city => <option key={city}>{city}</option>)}
              </select></label>
              <button className="catalog-button" type="button" disabled={loading} onClick={() => selectCalculation(calc.id, calc.city)}>Проверить снова</button>
            </div>
            {!loading && !calculationError && <p className="telegram-post-stock">
              {price ? <strong>{price} · клубная цена</strong>
                : calc.available ? 'Комплектующие доступны, клубная цена есть не у всех позиций.'
                  : 'По текущему каталогу полный комплект для этого города недоступен.'}
              <br /><small>Проверено {new Date(calc.checked_at).toLocaleString('ru-RU')}</small>
            </p>}
          </section>
          <section className="telegram-post-section">
            <h2>Обложка и текст</h2>
            <label>Заголовок<input maxLength={80} value={title} onChange={e => update({ title: e.target.value })} /></label>
            <label>Вступление<textarea rows={3} maxLength={500} value={draft.intro} onChange={e => update({ intro: e.target.value })} /></label>
            <label className="telegram-post-toggle"><input type="checkbox" checked={Boolean(draft.shortParts)}
              onChange={e => update({ shortParts: e.target.checked })} /> Краткий состав</label>
            <label>Фон<select value={theme} onChange={e => update({ theme: e.target.value as PostTheme })}>
              {postThemes.map(option => <option key={option.value} value={option.value}>{option.title}</option>)}
            </select></label>
            <label>Фото собранного ПК<input type="file" accept="image/jpeg,image/png,image/webp" disabled={loading || photoLoading}
              onChange={e => { void addPhoto(e.target.files?.[0]); e.target.value = '' }} /></label>
            {photoLoading && <p role="status" className="catalog-muted">Готовим фото…</p>}
            {photo && <button type="button" className="catalog-button" disabled={photoLoading} onClick={() => update({ photo: '' })}>Убрать фото</button>}
          </section>
          {gpu && <section className="telegram-post-section">
            <h2>FPS в играх</h2>
            {calc&&measuredFps(calc)&&<>
              <p className="catalog-muted">Counter-Strike 2 · тест видеокарты с {cs2.testCpu}. FPS этой сборки отдельно не измерялся.</p>
              <div className="telegram-post-actions">{cs2.resolutions.map(res=><button type="button" key={res} className="catalog-button" onClick={()=>{
                const sample=measuredFps(calc,res)
                if(sample)update({benchmarks:[sample,...draft.benchmarks.filter(b=>b.id!==1)].slice(0,4)})
              }}>{res}</button>)}</div>
            </>}
            {draft.benchmarks.map((row, index) => <fieldset className="telegram-post-benchmark" key={row.id}>
              <legend>Замер {index + 1}</legend>
              <div className="telegram-post-benchmark-pair">
                <label>Игра<input maxLength={60} value={row.game} onChange={e => changeBenchmark(row.id, 'game', e.target.value)} /></label>
                <label>Средний FPS<input inputMode="decimal" maxLength={6} value={row.fps} onChange={e => changeBenchmark(row.id, 'fps', e.target.value)} /></label>
              </div>
              <label>Разрешение и настройки<input maxLength={90} placeholder="Full HD · высокие · без DLSS" value={row.settings}
                onChange={e => changeBenchmark(row.id, 'settings', e.target.value)} /></label>
              <label>Источник<input maxLength={200} placeholder="Замер OVER или ссылка на тест" value={row.source} onChange={e => changeBenchmark(row.id, 'source', e.target.value)} /></label>
              <button className="catalog-button" type="button" onClick={() => update({ benchmarks: draft.benchmarks.filter(item => item.id !== row.id) })}>Убрать замер</button>
            </fieldset>)}
            {draft.benchmarks.length > benchmarks.length && <p className="catalog-muted">В предпросмотр попадают замеры со всеми заполненными полями.</p>}
            {draft.benchmarks.length < 4 && <button className="catalog-button" type="button" onClick={() => update({
              benchmarks: [...draft.benchmarks, { id: Math.max(0, ...draft.benchmarks.map(item => item.id)) + 1, game: '', fps: '', settings: '', source: '' }],
            })}><AppIcon name="plus" /> Добавить замер</button>}
          </section>}
          <button className="catalog-button telegram-post-primary" disabled={loading || photoLoading || Boolean(calculationError) || !title.trim()} onClick={saveDraft}><AppIcon name="save" /> Сохранить черновик</button>
        </>}
        {notice && <p role="status">{notice}</p>}
        {actionError && <p className="telegram-post-error" role="alert">{actionError}</p>}
      </div>
      <aside className="catalog-card telegram-post-preview" aria-label="Предпросмотр">
        <h2>Предпросмотр</h2>
        {currentCaption ? <>
          {cover ? <img src={cover} width={1080} height={1080} alt="Обложка поста" /> : coverError ? <p role="alert">{coverError}</p> : <p role="status">Готовим обложку…</p>}
          <div className="telegram-post-caption">{postCaption}</div>
          {appUrl && <a className="catalog-button" href={appUrl} target="_blank" rel="noreferrer">Подобрать свой ПК</a>}
          <div className="telegram-post-actions">
            {cover && <a className="catalog-button" href={cover} download={`over-pc-${calc?.id}.png`}>Скачать обложку</a>}
            <button className="catalog-button" onClick={() => void copyCaption()}>Скопировать текст</button>
          </div>
        </> : <p className="catalog-muted">{loading ? 'Загружаем расчёт…' : 'Загрузите готовый расчёт и укажите заголовок.'}</p>}
        {over && <TelegramPostPublisher preview={cover}
          post={currentCaption && calc?.available && calc.club_price
            ? { order_id: calc.id, city: calc.city, club_price: calc.club_price, caption: postCaption } : null}
          renderPhoto={() => renderPostCover({ title, brand, hardware: [cpuLabel, gpuLabel].filter(Boolean), photo, theme, format: 'jpeg' })} />}
      </aside>
    </div>
  </section>
}

export function TelegramPostsPage() {
  const context = useOutletContext<Workspace | null>()
  const org = context?.organization
  const over = org?.id === 1
  const key = `telegram-posts:draft:v1:${org?.id ?? ''}:${context?.username ?? ''}`
  return <Editor key={key} storageKey={key} brand={org?.short_name?.trim() || (over ? 'OVER' : org?.name ?? '')} over={over} />
}
