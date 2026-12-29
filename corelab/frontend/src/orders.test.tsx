import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { OrdersPage } from './orders'
import { ManagerTelegram } from './manager-telegram'

function renderOrders(path = '/admin/orders') { return render(<MemoryRouter initialEntries={[path]}><OrdersPage /></MemoryRouter>) }
afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear();document.cookie='corelab_csrf=; Max-Age=0; path=/'})
it('shows cancellation details from Bitrix without offering local order actions',async()=>{
 const detail={id:77,status:'cancelled',city:'Алматы',total:500000,customer:null,
  snapshot:{pickupBranch:{},parts:[]},bitrix:{state:'sent',number:'199887',attempts:1,
   remoteStatus:{cancelled:true,dateCanceled:'2026-12-16',reasonCanceled:'Отказ клиента'}}}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>({
  ok:true,json:async()=>String(input).endsWith('/77')?detail:{items:[]},
 })))
 renderOrders('/admin/orders?order=77')
 expect(await screen.findByText('Заказ отменён в Битриксе')).toBeVisible()
 expect(screen.getByText('Отказ клиента')).toBeVisible()
 expect(screen.getByText('16.12.2026')).toBeVisible()
 expect(screen.queryByText('Взять в работу')).toBeNull()
})
it('shows the initial audit and dialogue separately after a manual change',async()=>{
 const detail={id:40,status:'new',city:'Астана',total:500000,customer:null,
  snapshot:{pickupBranch:{},parts:[],tracking:{attempt:1,preferences:{
   changed:true,turns:[{role:'user',text:'В стиле аниме или киберпанк'}],
   audit:{state:'reviewed',reason:'Сравнили корпуса',findings:[{wish:'Стиль',priority:'preferred',
    interpretation:'Панорамное стекло',status:'partial',evidence:'Нет тематического рисунка'}]}}}}}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>({
  ok:true,json:async()=>String(input).endsWith('/40')?detail:{items:[]},
 })))
 renderOrders('/admin/orders?order=40')
 expect(await screen.findByText('Анализ пожеланий клиента')).toBeInTheDocument()
 expect(screen.getByText(/Состав изменён после проверки/)).toBeInTheDocument()
 expect(screen.getByText('Частично')).toBeInTheDocument()
 fireEvent.click(screen.getByText(/Переписка при подборе/))
 expect(screen.getByText('В стиле аниме или киберпанк')).toBeVisible()
})
it('shows findings for the later performance build and each replacement',async()=>{
 const findings=[{wish:'Небольшой корпус',priority:'required',interpretation:'Основание',status:'met',evidence:'735 см²'}]
 const group={reason:'Проверено',findings,cases:[{name:'Wintek',total:760706,findings},{name:'Mini',total:761000,findings}]}
 const detail={id:70,status:'new',city:'Астана',total:760706,customer:null,
  snapshot:{pickupBranch:{},parts:[],tracking:{attempt:1,preferences:{changed:false,turns:[],
   audit:{state:'reviewed',groups:[group,{...group,role:'performance'}]}}}}}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>({
  ok:true,json:async()=>String(input).endsWith('/70')?detail:{items:[]},
 })))
 renderOrders('/admin/orders?order=70')
 fireEvent.click(await screen.findByText(/Мощнее · Wintek/))
 fireEvent.click(screen.getAllByText(/Замена · Mini/)[1])
 expect(screen.getAllByText('735 см²')[3]).toBeVisible()
})
it('opens the order from a staff Telegram link',async()=>{
 const detail={id:42,status:'new',total:64000,city:'Алматы',ready_date:'2026-12-07',payment_method:'В рассрочку',
  snapshot:{pickupBranch:{},parts:[]},customer:null}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>({
  ok:true,json:async()=>String(input).endsWith('/42')?detail:{items:[]},
 })))
 renderOrders('/admin/orders?order=42')
 expect(await screen.findByRole('heading',{name:'Заявка №42'})).toBeInTheDocument()
 fireEvent.click(screen.getByRole('button',{name:'Закрыть карточку заявки'}))
 expect(screen.queryByRole('heading',{name:'Заявка №42'})).not.toBeInTheDocument()
})
it('a manager can start a personal Telegram connection and disconnect it',async()=>{
 const url='https://t.me/test_bot?start=manager_demo'
 let linked=false
 vi.stubGlobal('fetch',vi.fn(async(_input:RequestInfo|URL,options?:RequestInit)=>{
  if(options?.method==='POST')return {ok:true,json:async()=>({url,expires_at:Date.now()/1000+600})}
  if(options?.method==='DELETE')linked=false
  return {ok:true,json:async()=>({available:true,linked})}
 }))
 render(<ManagerTelegram/>)
 fireEvent.click(await screen.findByRole('button',{name:'Подключить Telegram'}))
 expect(await screen.findByRole('link',{name:'Открыть бота'})).toHaveAttribute('href',url)
 linked=true
 fireEvent(window,new Event('focus'))
 expect(await screen.findByText('Подключены')).toBeInTheDocument()
 fireEvent.click(screen.getByRole('button',{name:'Отключить'}))
 expect(await screen.findByRole('button',{name:'Подключить Telegram'})).toBeInTheDocument()
})
it('shows the Telegram connection in the company administrator’s order list',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>({
  ok:true,json:async()=>String(input).endsWith('/manager-telegram')?{available:true,linked:false}:{items:[]},
 })))
 render(<MemoryRouter initialEntries={['/admin/orders']}><Routes>
  <Route element={<Outlet context={{role:'chief_admin'}}/>}>
   <Route path="/admin/orders" element={<OrdersPage/>}/>
  </Route>
 </Routes></MemoryRouter>)
 expect(await screen.findByRole('button',{name:'Подключить Telegram'})).toBeInTheDocument()
})
it('shows pickup terms in the queue and reveals the customer only after claiming with CSRF',async()=>{
 let status='new';const calls:{url:string;init?:RequestInit}[]=[]
 document.cookie='corelab_csrf=csrf; path=/'
 const item=()=>({id:7,status,urgent:true,created_at:'2026-11-16T10:00:00Z',total:167784,city:'Алматы',pickup_branch:'OVER AS',ready_date:'2026-11-20',payment_method:'Удалённая оплата Kaspi',assigned_user_id:status==='new'?null:1,assigned_to_me:status==='in_progress',can_release:status==='in_progress'})
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=String(input);calls.push({url,init})
  if(init?.method==='PATCH'){status=JSON.parse(String(init.body)).status;return {ok:true,json:async()=>item()}}
  if(url.endsWith('/7'))return {ok:true,json:async()=>({...item(),can_view_customer:status==='in_progress',customer:status==='new'?null:{name:'Проверочный клиент',contact:'test@example.invalid'},snapshot:{parts:[{skuOver:'1',name:'CPU',quantity:1,price:167784}],pickupBranch:{name:'OVER AS'}}})}
  return {ok:true,json:async()=>({items:[item()]})}
 }))
 renderOrders();const order=await screen.findByText('№7')
 expect(screen.getByText('OVER AS')).toBeInTheDocument()
 expect(screen.getByText('20.11.2026')).toBeInTheDocument()
 expect(screen.getByText(/167\s*784 ₸/)).toBeInTheDocument()
 fireEvent.click(order)
 expect(await screen.findByText('Скачать PDF без контактов')).toBeInTheDocument()
 expect(screen.getByText(/чтобы открыть контакты/)).toBeInTheDocument()
 expect(screen.queryByText(/test@example\.invalid/)).not.toBeInTheDocument()
 expect(screen.getAllByText('Срочно')).toHaveLength(2)
 fireEvent.click(screen.getByText('Взять в работу'))
 await waitFor(()=>expect(calls.some(c=>c.init?.method==='PATCH')).toBe(true))
 const patch=calls.find(c=>c.init?.method==='PATCH')!;expect(JSON.parse(String(patch.init?.body))).toEqual({status:'in_progress'});expect(new Headers(patch.init?.headers).get('X-CSRF-Token')).toBe('csrf')
 await screen.findByText('Завершить')
 expect(screen.getByText('Скачать PDF')).toBeInTheDocument()
 expect(screen.getByText(/test@example\.invalid/)).toBeInTheDocument()
 fireEvent.click(screen.getByText('Вернуть в очередь'))
 await screen.findByText('Скачать PDF без контактов')
 expect(screen.queryByText(/test@example\.invalid/)).not.toBeInTheDocument()
})
it('lists automatic stages and shows the website order number without manager controls',async()=>{
 const ref='a'.repeat(32)
 const row={id:9,status:'new',tracking_status:'website_order_placed',website_order_number:'OVER-5042',
  created_at:'2026-12-03T08:00:00Z',total:400000,city:'Павлодар',payment_method:'Оплата на сайте OVER',assigned_user_id:null}
 const fetcher=vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/9')?
  {ok:true,json:async()=>({...row,quote_ref:ref,customer:null,snapshot:{parts:[],pickupBranch:{name:'OVER PAV'},journey:{firstOfferMs:23000,totalMs:112000}}})}:
  {ok:true,json:async()=>({items:[row]})})
 vi.stubGlobal('fetch',fetcher)
 renderOrders()
 expect(await screen.findByText('Заказ №OVER-5042')).toBeInTheDocument()
 expect(screen.getByRole('option',{name:'Только расчёт'})).toBeInTheDocument()
 expect(screen.getByRole('option',{name:'Переход на сайт OVER'})).toBeInTheDocument()
 expect(screen.queryByText('Без ответственного')).not.toBeInTheDocument()
 fireEvent.click(screen.getByText('№9'))
 expect(await screen.findByText('OVER-5042')).toBeInTheDocument()
 expect(screen.getByText(ref)).toBeInTheDocument()
 expect(screen.getByText('23 с')).toBeInTheDocument()
 expect(screen.getByText('1 мин 52 с')).toBeInTheDocument()
 expect(screen.queryByText('Взять в работу')).not.toBeInTheDocument()
 fireEvent.change(screen.getByLabelText('Статус'),{target:{value:'website_order_placed'}})
 await waitFor(()=>expect(fetcher.mock.calls.some(([url])=>String(url).includes('status=website_order_placed'))).toBe(true))
})
it('reports a failed request instead of claiming successful creation',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>({ok:false})));renderOrders();expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить заявки')
})

it('shows the last step and reason for an automatic calculation failure',async()=>{
 const row={id:13,status:'build_error',tracking_status:'build_error',last_step:'calculating',
  failure_reason:'corelab_catalog_unavailable',created_at:'2026-12-03T08:00:00Z',total:null,
  city:'Павлодар',payment_method:'Не выбран',assigned_user_id:null}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/13')?
  {ok:true,json:async()=>({...row,customer:null,snapshot:{parts:[],pickupBranch:{},tracking:{attempt:2}}})}:
  {ok:true,json:async()=>({items:[row]})}))
 renderOrders()
 expect(screen.getByRole('option',{name:'Расчёт не завершён'})).toBeInTheDocument()
 fireEvent.click(await screen.findByText('№13'))
 expect(await screen.findByText('Каталог временно недоступен')).toBeInTheDocument()
 expect(screen.getAllByText('Подбор комплектующих')).toHaveLength(2)
 expect(screen.queryByText('Взять в работу')).not.toBeInTheDocument()
})

it('keeps the last opened order when an earlier detail arrives late',async()=>{
 const row=(id:number)=>({id,status:'new',created_at:'2026-11-20',total:100,city:'Алматы',payment_method:'В рассрочку',assigned_user_id:null})
 const detail=(id:number)=>({...row(id),customer:null,snapshot:{parts:[],pickupBranch:{name:'Филиал',readyDate:'2026-11-20'}}})
 let resolveFirst!:(r:unknown)=>void
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
  const url=String(input)
  if(url.endsWith('/1'))return new Promise(resolve=>{resolveFirst=resolve})
  if(url.endsWith('/2'))return {ok:true,json:async()=>detail(2)}
  return {ok:true,json:async()=>({items:[row(1),row(2)]})}
 }))
 renderOrders()
 fireEvent.click(await screen.findByText('№1'));fireEvent.click(screen.getByText('№2'))
 await screen.findByRole('heading',{name:'Заявка №2'})
 await act(async()=>resolveFirst({ok:true,json:async()=>detail(1)}))
 expect(screen.getByRole('heading',{name:'Заявка №2'})).toBeInTheDocument()
})

it('confirms a failed Telegram delivery before retrying and hides retry while queued',async()=>{
 const detail={id:118,status:'build_no_fit',city:'Астана',customer:null,telegram_connected:true,
  telegram_delivery:'error',telegram_retry_attempt:1,snapshot:{pickupBranch:{},parts:[]}}
 const confirm=vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
 const posts:unknown[]=[]
 vi.stubGlobal('confirm',confirm)
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input).endsWith('/telegram')){
   posts.push(JSON.parse(String(init?.body)))
   detail.telegram_delivery='queued'
  }
  return {ok:true,json:async()=>String(input).endsWith('/118')?{...detail}:{items:[]}}
 }))
 renderOrders('/admin/orders?order=118')
 fireEvent.change(await screen.findByLabelText('Номер готового расчёта'),{target:{value:'121'}})
 const button=screen.getByText('Повторить отправку в Telegram')
 fireEvent.click(button)
 expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/мог уже доставить.*121.*118/))
 expect(posts).toEqual([])
 fireEvent.click(button)
 expect(await screen.findByText('Ожидает отправки')).toBeVisible()
 expect(posts).toEqual([{calculation_id:121,retry_attempt:1}])
 expect(screen.queryByText('Повторить отправку в Telegram')).toBeNull()
})

it('shows an above-budget estimate and the retained AI failure in the same card',async()=>{
 const detail={id:153,status:'build_no_fit',tracking_status:'build_no_fit',last_step:'ready',
  failure_reason:'budget_too_low',total:174390,city:'Павлодар',customer:null,
  snapshot:{pickupBranch:{},parts:[],budget:150000,tracking:{attempt:1,
   lastFailure:{reason:'build_call_limit',phase:'selection',at:1766573400}}}}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>({
  ok:true,json:async()=>String(input).endsWith('/153')?detail:{items:[]},
 })))
 renderOrders('/admin/orders?order=153')
 expect(await screen.findByText('Сборка дороже бюджета')).toBeVisible()
 expect(screen.getByText('Достигнут лимит обращений к ИИ')).toBeVisible()
 expect(screen.getByText('Подбор комплектующих')).toBeVisible()
 expect(screen.getByText('Сборка сформирована')).toBeVisible()
})
