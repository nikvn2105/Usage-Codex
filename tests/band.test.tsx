import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'codex-usage',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const

const acc = (account: string, weeklyPct: number) => ({
  account, primaryPct: 5, primaryReset: 1, weeklyPct, weeklyReset: 1, plan: 'team', reached: null, updatedAt: 1,
})

test('the band shows each account, and a press opens one account\'s details, on every surface', async ($, on) => {
  on('state.get', (_, e, next) => {
    if (e.key === 'usage') return { value: { value: { shape: 'usage-1', value: [acc('1', 37), acc('2', 95)] }, version: 1 } }
    if (e.key === 'jobs')
      return { value: { value: { shape: 'jobs-1', value: [{ id: 'j1', account: '2', status: 'running', prompt: 'sửa lỗi A' }] }, version: 1 } }
    return next(e)
  })
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /acc2 95%/ }))?.text).toBe('▸ acc2 95%')
    expect(await ui.find({ type: 'Text', text: /reset/ })).toBeUndefined()

    await ui.press({ key: 'acc-2' })
    expect((await ui.find({ type: 'Text', text: /tuần 95%/ }))?.text).toContain('acc2 (team): 5h 5%')
    expect((await ui.find({ type: 'Text', text: /j1/ }))?.text).toBe('▶ j1: sửa lỗi A')

    await ui.press({ key: 'acc-2' }) // a second press closes it
    expect(await ui.find({ type: 'Text', text: /tuần 95%/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('agy shows beside the accounts, and a press opens its groups', async ($, on) => {
  const agy = {
    limits: [
      { group: 'Gemini', window: '5h', usedPct: 20, left: null, resetAt: null },
      { group: 'Gemini', window: 'tuần', usedPct: 37, left: null, resetAt: null },
    ],
    updatedAt: 1,
  }
  on('state.get', (_, e, next) => {
    if (e.key === 'usage') return { value: { value: { shape: 'usage-1', value: [acc('1', 10)] }, version: 1 } }
    if (e.key === 'agy') return { value: { value: { shape: 'agy-1', value: agy }, version: 1 } }
    return next(e)
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'mobile' })
  expect((await ui.find({ type: 'Text', text: /agy 37%/ }))?.text).toBe('▸ agy 37%')
  await ui.press({ key: 'agy' })
  expect((await ui.find({ type: 'Text', text: /Gemini:/ }))?.text).toBe('agy Gemini: 5h 20% · tuần 37%')
  await ui.unmount()
})
