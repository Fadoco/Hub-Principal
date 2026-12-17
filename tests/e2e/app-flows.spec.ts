import { expect, test } from '@playwright/test'

const weatherResponse = {
  current: {
    temperature_2m: 21,
    relative_humidity_2m: 67,
    apparent_temperature: 22,
    is_day: 1,
    precipitation: 0,
    rain: 0,
    weather_code: 1,
    surface_pressure: 1013,
    wind_speed_10m: 8,
    wind_direction_10m: 120,
    wind_gusts_10m: 12,
    visibility: 10000,
    cloud_cover: 10,
    uv_index: 3,
    time: '2026-10-30T09:00',
  },
  hourly: {
    time: Array.from({ length: 48 }, (_, index) => {
      const time = new Date(Date.UTC(2026, 9, 30, index))
      return `${time.toISOString().slice(0, 10)}T${time.toISOString().slice(11, 16)}`
    }),
    temperature_2m: Array(48).fill(21),
    precipitation: Array(48).fill(0),
    precipitation_probability: Array(48).fill(10),
    weather_code: Array(48).fill(1),
  },
  daily: {
    time: ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'],
    weather_code: Array(6).fill(1),
    precipitation_probability_max: Array(6).fill(10),
    temperature_2m_max: Array(6).fill(28),
    temperature_2m_min: Array(6).fill(17),
    sunrise: Array(6).fill('2026-10-30T06:00'),
    sunset: Array(6).fill('2026-10-30T18:00'),
  },
}

test.beforeEach(async ({ page }) => {
  await page.route('https://api.open-meteo.com/**', (route) => route.fulfill({ json: weatherResponse }))
  await page.route('https://nominatim.openstreetmap.org/search**', (route) => route.fulfill({
    json: [{
      place_id: 1,
      lat: '-23.1896',
      lon: '-46.8978',
      name: 'Jundiaí',
      address: { city: 'Jundiaí', state: 'São Paulo', country: 'Brasil' },
    }],
  }))
  await page.route('https://economia.awesomeapi.com.br/**', (route) => route.fulfill({
    json: {
      USDBRL: { code: 'USD', name: 'Dólar', bid: '5.00', ask: '5.01', pctChange: '0.20', create_date: new Date().toISOString() },
      EURBRL: { code: 'EUR', name: 'Euro', bid: '5.50', ask: '5.51', pctChange: '0.10', create_date: new Date().toISOString() },
    },
  }))
  await page.route('https://hub-principal-news-api.hub-principal-fadoco.workers.dev/news**', (route) => route.fulfill({
    contentType: 'application/rss+xml',
    body: `<rss><channel>${Array.from({ length: 7 }, (_, index) => `
      <item><title>Manchete de teste ${index + 1}</title><link>https://news.example/${index + 1}</link>
      <pubDate>${new Date(Date.now() - index * 60_000).toUTCString()}</pubDate><source>Fonte de teste</source></item>
    `).join('')}</channel></rss>`,
  }))
  await page.goto('/?androidPreview=1')
})

test('starts with the weather panel and lazily loads the news tab', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Clima agora' })).toBeVisible()
  await expect(page.getByText('21°C')).toBeVisible()
  await expect(page.locator('.weather-updated')).toContainText('Open-Meteo · dado de 09:00')
  await expect(page.locator('.weather-source-note')).toContainText('Os dados podem não refletir exatamente as condições locais.')
  await expect(page.locator('.day-rain-time').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Notícias', exact: true })).toHaveCount(0)

  await page.getByRole('button', { name: 'Notícias' }).click()
  await expect(page.getByRole('heading', { name: 'Notícias', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Portal de notícias de jogos' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource')
    .some((resource) => resource.name.includes('/src/NewsPanel.tsx')))).toBe(true)
})

test('resets the Android app scroll when switching tabs', async ({ page }) => {
  const app = page.locator('main.android-app')
  await app.evaluate((element) => { element.scrollTop = 500 })
  await expect.poll(() => app.evaluate((element) => element.scrollTop)).toBe(500)

  await page.getByRole('button', { name: 'Mais' }).click()

  await expect(page.getByRole('heading', { name: 'Mais' })).toBeVisible()
  await expect.poll(() => app.evaluate((element) => element.scrollTop)).toBe(0)
})

test('keeps native weather notifications out of the web preview', async ({ page }) => {
  await page.getByRole('button', { name: 'Mais' }).click()
  await page.getByRole('button', { name: 'Personalização' }).click()
  await expect(page.getByText('Resumo do clima')).toHaveCount(0)
  await expect(page.getByText('Enviar resumo do clima')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Notificações do clima/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Testar notificação' })).toHaveCount(0)
})

test('does not request INMET station data for the weather panel', async ({ page }) => {
  let stationRequests = 0
  await page.route('https://hub-principal-news-api.hub-principal-fadoco.workers.dev/weather**', (route) => {
    stationRequests += 1
    return route.fulfill({ status: 404 })
  })
  await page.reload()
  await expect(page.locator('.temperature')).toContainText('21')
  expect(stationRequests).toBe(0)
})

test.describe('forecast times in a different device timezone', () => {
  test.use({ timezoneId: 'Asia/Tokyo' })

  test('shows upcoming hours using the forecast city time', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-10-30T16:30:00Z') })
    await page.evaluate(() => localStorage.removeItem('hub-weather-v4:-23.550:-46.630'))
    await page.route('https://api.open-meteo.com/**', (route) => route.fulfill({
      json: { ...weatherResponse, current: { ...weatherResponse.current, time: '2026-10-30T09:30' } },
    }))
    await page.reload()

    await expect(page.locator('.hour-item span').first()).toHaveText('10:00')
  })
})

test('labels daily rain risk at the configured thresholds', async ({ page }) => {
  const probabilities = [0, 50, 51, 70, 71, 100]
  await expect(page.locator('.temperature')).toContainText('21')
  const thresholdWeather = {
      ...weatherResponse,
      daily: { ...weatherResponse.daily, precipitation_probability_max: probabilities },
  }
  await page.evaluate((weather) => localStorage.setItem('hub-weather-v4:-23.550:-46.630', JSON.stringify({
    timestamp: Date.now(),
    value: { weather },
  })), thresholdWeather)
  await page.reload()

  const expectedLabels = ['baixa', 'baixa', 'atenção', 'atenção', 'alta']
  for (const [index, label] of expectedLabels.entries()) {
    const day = page.locator('.day-item').nth(index)
    await expect(day.locator('.rain-risk-label')).toHaveText(`Chance ${label}`)
    await expect(day.locator('.rain-probability')).toHaveClass(new RegExp(`rain-risk-${index < 2 ? 'low' : index < 4 ? 'medium' : 'high'}`))
  }
})

test('keeps low rain probabilities readable in the Android light theme', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('hub-mobile-preferences', JSON.stringify({ theme: 'light' })))
  await page.reload()

  await expect(page.locator('.hour-item small.rain-risk-low').first()).toHaveCSS('color', 'rgb(52, 64, 84)')
  await expect(page.locator('.day-weather .rain-probability.rain-risk-low').first()).toHaveCSS('color', 'rgb(52, 64, 84)')
})

test('shows saved weather immediately while fetching a fresh forecast', async ({ page }) => {
  const cachedWeather = {
    ...weatherResponse,
    current: { ...weatherResponse.current, temperature_2m: 17 },
  }
  await page.evaluate((weather) => localStorage.setItem('hub-weather-v4:-23.550:-46.630', JSON.stringify({
    timestamp: Date.now() - 10 * 60_000,
    value: { weather },
  })), cachedWeather)
  let releaseForecast!: () => void
  const forecastGate = new Promise<void>((resolve) => { releaseForecast = resolve })
  await page.route('https://api.open-meteo.com/**', async (route) => {
    await forecastGate
    await route.fulfill({ json: weatherResponse })
  })
  await page.reload()

  try {
    await expect(page.locator('.temperature')).toContainText('17')
  } finally {
    releaseForecast()
  }
  await expect(page.locator('.temperature')).toContainText('21', { timeout: 5000 })
})

test('ignores malformed cached weather and fetches a valid forecast', async ({ page }) => {
  await expect(page.locator('.temperature')).toContainText('21')
  await page.evaluate(() => localStorage.setItem('hub-weather-v4:-23.550:-46.630', JSON.stringify({
    timestamp: Date.now(),
    value: null,
  })))
  await page.reload()

  await expect(page.locator('.temperature')).toContainText('21')
  await expect(page.locator('.weather-error-notice')).toHaveCount(0)
})

test('does not overlap currency requests when the provider is slow', async ({ page }) => {
  await expect(page.locator('.currency-updated')).toBeVisible()
  await page.evaluate(() => sessionStorage.removeItem('hub-currency'))
  let requests = 0
  let releaseQuotes!: () => void
  const quoteGate = new Promise<void>((resolve) => { releaseQuotes = resolve })
  await page.route('https://economia.awesomeapi.com.br/**', async (route) => {
    requests += 1
    await quoteGate
    await route.fulfill({ json: {
      USDBRL: { code: 'USD', name: 'Dólar', bid: '5.00', ask: '5.01', pctChange: '0.20', create_date: new Date().toISOString() },
      EURBRL: { code: 'EUR', name: 'Euro', bid: '5.50', ask: '5.51', pctChange: '0.10', create_date: new Date().toISOString() },
    } })
  })
  await page.clock.install({ time: new Date() })
  await page.reload()
  await expect.poll(() => requests).toBe(1)
  await page.clock.fastForward(120000)
  expect(requests).toBe(1)
  releaseQuotes()
  await expect(page.locator('.currency-updated')).toBeVisible()
})

test('pauses currency polling while the page is hidden', async ({ page }) => {
  await page.evaluate(() => sessionStorage.removeItem('hub-currency'))
  await page.goto('about:blank')
  let requests = 0
  await page.route('https://economia.awesomeapi.com.br/**', (route) => {
    requests += 1
    return route.fulfill({ json: {
      USDBRL: { code: 'USD', name: 'Dólar', bid: '5.00', ask: '5.01', pctChange: '0.20', create_date: new Date().toISOString() },
      EURBRL: { code: 'EUR', name: 'Euro', bid: '5.50', ask: '5.51', pctChange: '0.10', create_date: new Date().toISOString() },
    } })
  })
  await page.clock.install({ time: new Date() })
  await page.addInitScript(() => {
    let visibility: DocumentVisibilityState = 'hidden'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    Object.defineProperty(window, 'setTestVisibility', {
      value: (next: DocumentVisibilityState) => {
        visibility = next
        document.dispatchEvent(new Event('visibilitychange'))
      },
    })
  })
  await page.goto('/?androidPreview=1')
  await page.getByRole('heading', { name: 'Clima agora' }).waitFor()
  await page.clock.fastForward(120000)
  expect(requests).toBe(0)

  await page.evaluate(() => (window as unknown as { setTestVisibility: (state: DocumentVisibilityState) => void }).setTestVisibility('visible'))
  await expect.poll(() => requests).toBe(1)
  await expect(page.locator('.currency-updated')).toBeVisible()
})

test('shows unavailable currency state when the provider returns malformed data', async ({ page }) => {
  await expect(page.locator('.currency-updated')).toBeVisible()
  await page.evaluate(() => sessionStorage.removeItem('hub-currency'))
  await page.route('https://economia.awesomeapi.com.br/**', (route) => route.fulfill({
    json: { USDBRL: { code: 'USD', bid: 'invalid' }, EURBRL: null },
  }))
  await page.reload()

  await expect(page.locator('.currency-error')).toBeVisible()
  await expect(page.locator('.currency-row')).toHaveCount(0)
})

test('uses the Worker forecast fallback when Open-Meteo cannot be reached', async ({ page }) => {
  let forecastRequests = 0
  await page.route('https://api.open-meteo.com/**', (route) => route.fulfill({ status: 503 }))
  await page.route('https://hub-principal-news-api.hub-principal-fadoco.workers.dev/forecast**', (route) => {
    forecastRequests += 1
    return route.fulfill({ json: weatherResponse })
  })
  await page.evaluate(() => localStorage.removeItem('hub-weather-v4:-23.550:-46.630'))
  await page.reload()

  await expect(page.locator('.temperature')).toContainText('21')
  await expect(page.locator('.weather-error-notice')).toHaveCount(0)
  expect(forecastRequests).toBeGreaterThan(0)
})

test('uses the Worker fallback when Open-Meteo returns an incomplete forecast', async ({ page }) => {
  let forecastRequests = 0
  await expect(page.locator('.temperature')).toContainText('21')
  await page.route('https://api.open-meteo.com/**', (route) => route.fulfill({
    json: { current: { temperature_2m: 24, time: '2026-10-30T09:00' }, hourly: { time: [] }, daily: { time: [] } },
  }))
  await page.route('https://hub-principal-news-api.hub-principal-fadoco.workers.dev/forecast**', (route) => {
    forecastRequests += 1
    return route.fulfill({ json: weatherResponse })
  })
  await page.evaluate(() => localStorage.removeItem('hub-weather-v4:-23.550:-46.630'))
  await page.reload()

  await expect(page.locator('.temperature')).toContainText('21')
  expect(forecastRequests).toBeGreaterThan(0)
})

test('keeps the accuracy note visible and offers a retry if both forecast requests fail', async ({ page }) => {
  let allowForecast = false
  let retryRequests = 0
  await page.route('https://api.open-meteo.com/**', (route) => route.fulfill({ status: 503 }))
  await page.route('https://hub-principal-news-api.hub-principal-fadoco.workers.dev/forecast**', (route) => {
    if (!allowForecast) return route.fulfill({ status: 502, json: { error: 'Forecast temporarily unavailable.' } })
    retryRequests += 1
    return route.fulfill({ json: weatherResponse })
  })
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await expect(page.locator('.weather-error-notice')).toBeVisible()
  await expect(page.locator('.weather-source-note')).toContainText('Os dados podem não refletir exatamente as condições locais.')
  allowForecast = true
  await page.getByRole('button', { name: 'Tentar novamente' }).click()
  await expect(page.locator('.temperature')).toContainText('21')
  await expect(page.locator('.weather-error-notice')).toHaveCount(0)
  expect(retryRequests).toBeGreaterThan(0)
})

test('explains that satellite HTTP 503 errors come from the INMET service', async ({ page }) => {
  await page.route('https://apisat.inmet.gov.br/datas/**', (route) => route.fulfill({ status: 503 }))
  await page.getByRole('button', { name: 'Satélite' }).click()

  await expect(page.getByRole('alert')).toContainText('O problema está na fonte do satélite, não no app')
  await expect(page.getByRole('alert')).toContainText('erro 503')
})

test.describe('satellite image timeline', () => {
  test.use({ timezoneId: 'America/Sao_Paulo' })

  test('plays recent images from oldest to newest and shows their local time', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.route('https://apisat.inmet.gov.br/datas/**', (route) => route.fulfill({
      json: [{ sigla: '2026-12-17T03:00:00.000Z', nome: '17/12/2026' }],
    }))
    await page.route('https://apisat.inmet.gov.br/horas/**', (route) => route.fulfill({
      json: [{ sigla: '12:40' }, { sigla: '12:30' }, { sigla: '12:20' }],
    }))
    await page.route('https://apisat.inmet.gov.br/GOES/**', (route) => {
      const hour = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '')
      return route.fulfill({
        json: { hora: hour, base64: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=' },
      })
    })

    await page.getByRole('button', { name: 'Satélite' }).click()

    const timeline = page.getByRole('slider', { name: 'Escolher horário da imagem de satélite' })
    await expect(timeline).toHaveValue('0')
    await expect(page.locator('.satellite-current-time')).toHaveText('Imagem exibida: 09:20 (horário local)')

    await timeline.focus()
    await timeline.press('End')
    await expect(timeline).toHaveValue('2')
    await expect(page.locator('.satellite-current-time')).toHaveText('Imagem exibida: 09:40 (horário local)')
  })
})

test('keeps thermal sensation inside the weather card on small Android screens', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.evaluate(() => localStorage.setItem('hub-mobile-preferences', JSON.stringify({
    rainAlerts: true,
    visibleMetrics: ['humidity', 'wind', 'pressure', 'precipitation'],
    metricOrder: ['humidity', 'wind', 'pressure', 'precipitation', 'visibility', 'sunrise', 'sunset', 'uv', 'clouds'],
    newsCategories: [],
    textSize: 'large',
    theme: 'original',
  })))
  await page.reload()

  const card = page.locator('.current-weather')
  const bounds = await card.evaluate((element) => {
    const cardRect = element.getBoundingClientRect()
    const feelsRect = element.querySelector('.feels')!.getBoundingClientRect()
    return { card: cardRect.toJSON(), feels: feelsRect.toJSON() }
  })
  expect(bounds.feels.left).toBeGreaterThanOrEqual(bounds.card.left)
  expect(bounds.feels.right).toBeLessThanOrEqual(bounds.card.right)
  expect(bounds.feels.top).toBeGreaterThan(bounds.card.top)
  expect(bounds.feels.bottom).toBeLessThanOrEqual(bounds.card.bottom)
})

test('does not show the generic useful sites section on the public website', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sites úteis' })).toHaveCount(0)
  await expect(page.getByText('Remover fundo')).toHaveCount(0)
})

test('uses saved favorite cities and metric settings on the public website', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem('hub-favorite-locations', JSON.stringify([
      { city: 'Jundiaí', state: 'São Paulo', country: 'Brasil', latitude: -23.1896, longitude: -46.8978 },
    ]))
  })
  await page.goto('/')

  const favoriteCity = page.getByRole('button', { name: /Jundiaí/ })
  await expect(favoriteCity).toBeVisible()
  await favoriteCity.click()
  await expect(page.locator('.location-line > span').first()).toHaveText('Jundiaí, SP')

  await page.locator('.site-metric-picker > summary').click()
  const visibilityMetric = page.getByRole('checkbox', { name: 'Visibilidade' })
  await expect(visibilityMetric).toBeChecked()
  await visibilityMetric.uncheck()
  await expect(visibilityMetric).not.toBeChecked()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('hub-site-weather-metrics') || '[]')))
    .not.toContain('visibility')

  const metricPicker = page.locator('.site-metric-picker')
  await expect(metricPicker).toHaveJSProperty('open', true)
  await page.locator('.site-brand').click()
  await expect(metricPicker).toHaveJSProperty('open', false)

  const themePicker = page.locator('.site-theme-picker')
  await themePicker.locator('summary').click()
  await page.getByRole('radio', { name: /Claro/ }).check()
  await expect(page.locator('main')).toHaveClass(/site-theme-light/)
  expect(await page.evaluate(() => localStorage.getItem('hub-site-theme'))).toBe('light')
  await page.getByRole('radio', { name: /Escuro/ }).check()
  const darkColors = await page.evaluate(() => ({
    body: getComputedStyle(document.body).backgroundColor,
    page: getComputedStyle(document.querySelector('main')!).backgroundColor,
    panel: getComputedStyle(document.querySelector('.weather-panel')!).backgroundColor,
  }))
  expect(darkColors.body).toBe('rgb(0, 0, 0)')
  expect(darkColors.page).toBe('rgb(0, 0, 0)')
  expect(darkColors.panel).toBe('rgb(8, 8, 8)')
  await page.getByRole('radio', { name: /Claro/ }).check()
  await page.locator('.site-brand').click()
  await expect(themePicker).toHaveJSProperty('open', false)
  await page.reload()
  await expect(page.locator('main')).toHaveClass(/site-theme-light/)

  const appOptions = page.locator('#website-app-options-panel')
  const appOptionsTrigger = page.locator('.website-app-trigger')
  await expect(appOptions).toBeHidden()
  await appOptionsTrigger.click()
  await expect(appOptions).toBeVisible()
  await expect(appOptionsTrigger).toHaveAttribute('aria-expanded', 'true')
  const androidDownload = page.getByRole('link', { name: 'Baixar para Android' })
  await expect(androidDownload).toHaveAttribute('href', 'https://fadoco.github.io/Hub-Principal/updates/Hub-Principal.apk')
  await appOptionsTrigger.click()
  await expect(appOptions).toBeHidden()

  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expect(page.locator('.site-brand h1')).toBeVisible()
})

test('keeps weather and satellite visible and hides news in website TV mode', async ({ page }) => {
  await page.goto('/')
  const themePicker = page.locator('.site-theme-picker')
  await expect(themePicker).toBeVisible()
  await page.getByRole('button', { name: 'Modo TV' }).click()

  await expect(themePicker).toBeHidden()
  await expect(page.locator('.weather-panel')).toBeVisible()
  await expect(page.locator('.satellite-panel')).toBeVisible()
  await expect(page.locator('.news-portals')).toBeHidden()

  const weatherHeight = await page.locator('.weather-panel').evaluate((element) => element.getBoundingClientRect().height)
  const satelliteHeight = await page.locator('.satellite-panel').evaluate((element) => element.getBoundingClientRect().height)
  expect(weatherHeight).toBeGreaterThan(200)
  expect(satelliteHeight).toBeGreaterThan(200)

  await page.getByRole('button', { name: 'Sair do modo TV' }).click()
  await expect(themePicker).toBeVisible()
})

test('adapts Android TV mode to a small portrait screen without clipping panels', async ({ page }) => {
  const allMetrics = ['humidity', 'wind', 'pressure', 'precipitation', 'visibility', 'sunrise', 'sunset', 'uv', 'clouds']
  await page.evaluate(() => localStorage.setItem('hub-favorite-locations', JSON.stringify([
    { city: 'Miranorte', state: 'TO', country: 'Brasil', latitude: -8.61, longitude: -48.62 },
    { city: 'São Paulo', state: 'SP', country: 'Brasil', latitude: -23.55, longitude: -46.63 },
  ])))
  await page.evaluate((metricOrder) => localStorage.setItem('hub-mobile-preferences', JSON.stringify({
    rainAlerts: true,
    visibleMetrics: metricOrder,
    metricOrder,
    newsCategories: [],
    textSize: 'large',
    theme: 'original',
  })), allMetrics)
  await page.reload()
  await page.setViewportSize({ width: 320, height: 640 })
  await page.getByRole('button', { name: 'Mais' }).click()
  await page.getByRole('button', { name: /Ativar modo TV/ }).click()

  const app = page.locator('main.android-app.tv-mode')
  const layout = await app.evaluate((element) => ({
    display: getComputedStyle(element).display,
    overflowY: getComputedStyle(element).overflowY,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }))
  expect(layout.display).toBe('flex')
  expect(layout.overflowY).toBe('auto')
  expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight)
  await expect(page.locator('.mobile-bottom-nav')).toBeHidden()
  await expect(page.locator('.weather-panel')).toHaveCSS('overflow-y', 'visible')
  await expect(page.locator('.weather-panel')).toBeVisible()

  await page.locator('.satellite-panel').scrollIntoViewIfNeeded()
  await expect(page.locator('.satellite-panel')).toBeVisible()
  const satelliteViewerHeight = await page.locator('.satellite-viewer').evaluate((element) => element.getBoundingClientRect().height)
  expect(satelliteViewerHeight).toBeGreaterThanOrEqual(180)
  expect(satelliteViewerHeight).toBeLessThanOrEqual(300)

  await app.evaluate((element) => { element.scrollTop = 0 })
  await page.setViewportSize({ width: 844, height: 390 })
  const landscapeLayout = await app.evaluate((element) => {
    const weather = element.querySelector('.weather-panel')!.getBoundingClientRect()
    const satellite = element.querySelector('.satellite-panel')!.getBoundingClientRect()
    const currency = element.querySelector('.currency-panel')!.getBoundingClientRect()
    return {
      display: getComputedStyle(element).display,
      overflowY: getComputedStyle(element).overflowY,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      weather: { left: weather.left, top: weather.top, right: weather.right, bottom: weather.bottom },
      satellite: { left: satellite.left, top: satellite.top },
      currency: { left: currency.left, right: currency.right, top: currency.top, bottom: currency.bottom },
      header: {
        dateRight: element.querySelector('.mobile-date')!.getBoundingClientRect().right,
        clockLeft: element.querySelector('.mobile-header-center .clock')!.getBoundingClientRect().left,
        clockRight: element.querySelector('.mobile-header-center .clock')!.getBoundingClientRect().right,
        exitLeft: element.querySelector('.mobile-tv-exit')!.getBoundingClientRect().left,
      },
      visibleMetricCount: [...element.querySelectorAll('.metric')]
        .filter((metric) => getComputedStyle(metric).display !== 'none').length,
      storedMetricCount: JSON.parse(localStorage.getItem('hub-mobile-preferences') || '{}').visibleMetrics?.length,
      connectivity: getComputedStyle(element.querySelector('.mobile-connectivity')!).display,
      currentWeatherHeight: element.querySelector('.current-weather')!.getBoundingClientRect().height,
    }
  })
  expect(landscapeLayout.display).toBe('grid')
  expect(landscapeLayout.overflowY).toBe('hidden')
  expect(landscapeLayout.scrollHeight).toBeLessThanOrEqual(landscapeLayout.clientHeight)
  expect(landscapeLayout.satellite.left).toBeGreaterThan(landscapeLayout.weather.right)
  expect(Math.abs(landscapeLayout.satellite.top - landscapeLayout.weather.top)).toBeLessThan(2)
  expect(landscapeLayout.currency.left).toBeGreaterThanOrEqual(landscapeLayout.weather.left)
  expect(landscapeLayout.currency.right).toBeLessThanOrEqual(landscapeLayout.weather.right)
  expect(landscapeLayout.currency.top).toBeGreaterThan(landscapeLayout.weather.top)
  expect(landscapeLayout.currency.bottom).toBeLessThanOrEqual(landscapeLayout.weather.bottom)
  expect(landscapeLayout.header.dateRight).toBeLessThan(landscapeLayout.header.clockLeft)
  expect(landscapeLayout.header.clockRight).toBeLessThan(landscapeLayout.header.exitLeft)
  expect(landscapeLayout.visibleMetricCount).toBe(3)
  expect(landscapeLayout.storedMetricCount).toBe(9)
  expect(landscapeLayout.connectivity).toBe('none')
  expect(landscapeLayout.currentWeatherHeight).toBeLessThanOrEqual(64)
  await expect(page.locator('.favorite-city-shortcuts')).toBeHidden()
  await expect(page.locator('.tv-weather-rain')).toContainText(/às \d{2}:\d{2}/)
  await expect(page.locator('.satellite-controls')).toBeHidden()
  await expect(page.locator('.satellite-timeline')).toBeHidden()
  await expect(page.locator('.satellite-attribution')).toBeHidden()
  const compactSatelliteHeight = await page.locator('.satellite-viewer').evaluate((element) => element.getBoundingClientRect().height)
  expect(compactSatelliteHeight).toBeGreaterThan(220)
})

test('searches and selects a city from suggestions', async ({ page }) => {
  await page.getByRole('button', { name: 'Ver clima em outro local' }).click()
  const cityInput = page.getByRole('textbox', { name: 'Cidade' })
  await cityInput.fill('Jundiaí')
  await page.getByRole('option', { name: /Jundiaí/ }).waitFor({ state: 'visible' })
  await page.getByRole('option', { name: /Jundiaí/ }).click()
  await page.getByRole('button', { name: 'Buscar clima' }).click()

  await expect(page.getByRole('heading', { name: 'Clima agora' })).toBeVisible()
  await expect(page.getByText('Jundiaí, SP')).toBeVisible()
})

test('does not show the previous city weather while a new location is loading', async ({ page }) => {
  await expect(page.getByText('21°C')).toBeVisible()
  await page.route('https://api.open-meteo.com/**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.fulfill({ json: weatherResponse })
  })

  await page.getByRole('button', { name: 'Ver clima em outro local' }).click()
  await page.getByRole('textbox', { name: 'Cidade' }).fill('Jundiaí')
  await page.getByRole('option', { name: /Jundiaí/ }).waitFor({ state: 'visible' })
  await page.getByRole('option', { name: /Jundiaí/ }).click()
  await page.getByRole('button', { name: 'Buscar clima' }).click()

  await expect(page.getByText('Jundiaí, SP')).toBeVisible()
  await expect(page.getByText('21°C')).toHaveCount(0)
  await expect(page.locator('.skeleton-block')).toBeVisible()
})

test('collapses the sticky header during scrolling and restores it at the top', async ({ page }) => {
  const app = page.locator('main.android-app')
  const header = page.locator('.mobile-fixed-header')
  await expect(header).toHaveCSS('position', 'sticky')
  await expect(header).toHaveCSS('transition-duration', '0s')

  await app.evaluate((element) => { element.scrollTop = 20 })
  await expect(header).not.toHaveClass(/is-compact/)
  await app.evaluate((element) => { element.scrollTop = 33 })
  await expect(header).toHaveClass(/is-compact/)
  await app.evaluate((element) => { element.scrollTop = 20 })
  await expect(header).toHaveClass(/is-compact/)

  await app.evaluate((element) => { element.scrollTop = 200 })
  await expect(header).toHaveClass(/is-compact/)
  await expect(page.locator('.mobile-date')).toBeHidden()
  await app.evaluate((element) => { element.scrollTop = 8 })
  await expect(header).not.toHaveClass(/is-compact/)
  await expect(page.locator('.mobile-date')).toBeVisible()
})

test('uses saved weather and news when the device is offline', async ({ page, context }) => {
  const cachedNews = Array.from({ length: 7 }, (_, index) => ({
    title: index === 0 ? 'Notícia salva para uso offline' : `Notícia salva ${index + 1}`,
    link: `https://news.example/offline-${index + 1}`,
    pubDate: new Date(Date.now() - (index + 1) * 60_000).toUTCString(),
    author: 'Fonte salva',
  }))
  await page.evaluate(({ weather, news }) => {
    localStorage.setItem('hub-weather-v4:-23.550:-46.630', JSON.stringify({
      timestamp: Date.now() - 10 * 60 * 1000,
      value: { weather },
    }))
    localStorage.setItem('hub-news:jogos games|games lançamentos|notícias jogos', JSON.stringify({
      timestamp: Date.now() - 60_000,
      value: { items: news },
    }))
  }, { weather: weatherResponse, news: cachedNews })
  await page.getByRole('button', { name: 'Notícias' }).click()
  await expect(page.getByText('Notícia salva para uso offline')).toBeVisible()
  await page.getByRole('button', { name: 'Início' }).click()

  await context.setOffline(true)
  await page.evaluate(() => window.dispatchEvent(new Event('hub:data-refresh')))
  await expect(page.getByText('21°C')).toBeVisible()
  await expect(page.getByText(/Dados salvos para uso offline/)).toBeVisible()

  await page.getByRole('button', { name: 'Notícias' }).click()
  await expect(page.getByText('Notícia salva para uso offline')).toBeVisible()
  await expect(page.locator('.news-cache-status').first()).toBeVisible()
})
