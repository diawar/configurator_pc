import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {MemoryRouter} from 'react-router-dom'
import {SelectionAnalytics} from './selection-analytics'
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
it('separates draft history from confirmed changes and filters by purpose',async()=>{
 const fetch=vi.fn(async()=>({ok:true,json:async()=>({
  counts:{ready:1,opened:1,changed:1,confirmed:0,saved:0,submitted:0,cancelled:0},
  cities:['Астана'],purposes:['Игры'],categories:[],pairs:[],
  entries:[{id:32,city:'Астана',purpose:'Игры',budget:600000,outcome:'Предложение',
   original:{total:590000,parts:[]},events:[{stage:'draft',variant:1,attempt:1,at:123,previous:590000,total:592000,
    changes:[{kind:'add',after:{sku:'F1',category:'Охлаждение',quantity:2,price:2000,name:'Вентилятор'}}]}]}]
 })}))
 vi.stubGlobal('fetch',fetch)
 render(<MemoryRouter><SelectionAnalytics/></MemoryRouter>)
 fireEvent.click(await screen.findByText('№32'))
 expect(screen.getByText('Вентилятор')).toBeVisible()
 expect(screen.getByText(/Нет применённых замен/)).toBeVisible()
 expect(screen.getByText('Открыть заявку №32')).toHaveAttribute('href','/admin/orders?order=32')
 fireEvent.change(screen.getByLabelText('Назначение'),{target:{value:'Игры'}})
 await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('purpose='+encodeURIComponent('Игры')),expect.anything()))
})
