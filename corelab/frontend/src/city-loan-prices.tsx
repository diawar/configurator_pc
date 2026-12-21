const money = new Intl.NumberFormat('ru-RU')

export function CityLoanPrices({ prices }: { prices?: Record<string, number> }) {
  const rows = Object.entries(prices ?? {}).sort(([a], [b]) => a.localeCompare(b, 'ru'))
  return rows.length
    ? <>{rows.map(([city, amount]) => <div key={city}>{city} · {money.format(amount)} ₸</div>)}</>
    : <>Городские цены не указаны</>
}
