import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {SalesAnalytics} from './sales-analytics'
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
it('uses ready quotes as conversion denominator and filters by assembly city',async()=>{
 const fetch=vi.fn(async()=>({ok:true,json:async()=>({counts:{calculations:5,ready:4,submitted:1,completed:0,paid:0,unknown_payment:1},cities:['Павлодар'],stops:{proposal:2},reasons:{},errors:{}})}))
 vi.stubGlobal('fetch',fetch)
 render(<SalesAnalytics/>)
 expect(await screen.findByText('25%')).toBeVisible()
 fireEvent.change(screen.getByLabelText('Город сборки'),{target:{value:'Павлодар'}})
 await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining(encodeURIComponent('Павлодар')),expect.anything()))
})
