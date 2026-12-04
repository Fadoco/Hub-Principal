import { useEffect, useRef, useState } from 'react'

type ExchangeQuote = { code: string; name: string; bid: string; ask: string; pctChange: string; create_date: string }
type ExchangeData = { USDBRL: ExchangeQuote; EURBRL: ExchangeQuote }
const CURRENCY_CACHE_TTL = 60000
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))
const isNumericString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
const isExchangeQuote = (value: unknown): value is ExchangeQuote =>
  isRecord(value) && typeof value.code === 'string' && typeof value.name === 'string' &&
  isNumericString(value.bid) && isNumericString(value.ask) && isNumericString(value.pctChange) &&
  typeof value.create_date === 'string' && Number.isFinite(Date.parse(value.create_date))
const isExchangeData = (value: unknown): value is ExchangeData =>
  isRecord(value) && isExchangeQuote(value.USDBRL) && isExchangeQuote(value.EURBRL)

export default function CurrencyPanel() {
  const [quotes, setQuotes] = useState<ExchangeData | null>(null)
  const [error, setError] = useState(false)
  const activeRequest = useRef<AbortController | null>(null)

  const loadQuotes = async (forceRefresh = false) => {
    if (activeRequest.current || document.visibilityState !== 'visible') return
    if (!forceRefresh) {
      try {
        const cached = sessionStorage.getItem('hub-currency')
        const saved: unknown = cached ? JSON.parse(cached) : null
        if (isRecord(saved) && typeof saved.timestamp === 'number' && Number.isFinite(saved.timestamp) &&
            Date.now() >= saved.timestamp && Date.now() - saved.timestamp < CURRENCY_CACHE_TTL &&
            isExchangeData(saved.quotes)) {
          setQuotes(saved.quotes)
          setError(false)
          return
        }
        if (cached) sessionStorage.removeItem('hub-currency')
      } catch {
        try {
          sessionStorage.removeItem('hub-currency')
        } catch {
          console.warn('Não foi possível limpar as cotações inválidas do cache local.')
        }
      }
    }

    const controller = new AbortController()
    activeRequest.current = controller
    try {
      const response = await fetch('https://economia.awesomeapi.com.br/json/last/USD-BRL,EUR-BRL', { signal: controller.signal })
      if (!response.ok) throw new Error('exchange')
      const payload: unknown = await response.json()
      if (!isExchangeData(payload)) throw new Error('exchange payload is invalid')
      const nextQuotes = payload
      try {
        sessionStorage.setItem('hub-currency', JSON.stringify({ timestamp: Date.now(), quotes: nextQuotes }))
      } catch {
        console.warn('Não foi possível salvar as cotações no cache local.')
      }
      setQuotes(nextQuotes)
      setError(false)
    } catch (requestError) {
      if ((requestError as Error).name !== 'AbortError') setError(true)
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null
    }
  }

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void loadQuotes(), 0)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadQuotes()
    }, CURRENCY_CACHE_TTL)
    const refreshQuotes = () => void loadQuotes(true)
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void loadQuotes()
      else activeRequest.current?.abort()
    }
    window.addEventListener('hub:data-refresh', refreshQuotes)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.clearTimeout(initialLoad)
      window.clearInterval(timer)
      window.removeEventListener('hub:data-refresh', refreshQuotes)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      activeRequest.current?.abort()
    }
  }, [])

  const money = (value: string) => Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  const quoteRows = quotes ? [
    { code: 'BRL', label: 'Real brasileiro', value: 'R$ 1,00', change: '0,00%' },
    { code: 'USD', label: 'Dólar americano', value: money(quotes.USDBRL.bid), change: `${Number(quotes.USDBRL.pctChange).toFixed(2).replace('.', ',')}%` },
    { code: 'EUR', label: 'Euro', value: money(quotes.EURBRL.bid), change: `${Number(quotes.EURBRL.pctChange).toFixed(2).replace('.', ',')}%` },
  ] : []

  return (
    <section className="currency-panel">
      <div className="currency-heading">
        <div><span className="section-kicker">MERCADO EM TEMPO REAL</span><h3>Cotações</h3></div>
        <span className="currency-live"><span className="live-dot" /> Atualização a cada minuto</span>
      </div>
      {error && !quotes ? (
        <div className="currency-error">Cotações temporariamente indisponíveis. Tentaremos novamente.</div>
      ) : (
        <div className="currency-table">
          <div className="currency-table-head"><span>Ativo</span><span>Valor em BRL</span><span>Variação</span></div>
          {quoteRows.map((row) => (
            <div className="currency-row" key={row.code}>
              <span className="currency-name"><b>{row.code}</b><small>{row.label}</small></span>
              <strong>{row.value}</strong>
              <span className={row.change.startsWith('-') ? 'negative' : 'positive'}>{row.change}</span>
            </div>
          ))}
        </div>
      )}
      {error && quotes && <small className="currency-stale-error" role="status">Cotações indisponíveis; mostrando os valores da última coleta.</small>}
      {quotes && <small className="currency-updated">Compra de referência · última coleta: {new Date(quotes.USDBRL.create_date).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</small>}
    </section>
  )
}
