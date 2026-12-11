import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'codex-usage',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const

const acc = (account: string, weeklyPct: number) => ({
  account, primaryPct: 5, primaryReset: 1, weeklyPct, weeklyReset: 1, plan: 'team', reached: null, updatedAt: 1,
})

test('the band shows each account and the running jobs, on every surface', async ($, on) => {
  on('state.get', (_, e) => {
    if (e.key === 'usage') return { value: { value: { shape: 'usage-1', value: [acc('1', 37), acc('2', 95)] }, version: 1 } }
    if (e.key === 'jobs') return { value: { value: { shape: 'jobs-1', value: [{ id: 'j', account: '1', status: 'running' }] }, version: 1 } }
    return { value: { value: undefined, version: 0 } }
  })
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /acc2/ }))?.text).toBe('acc2 95%')
    expect((await ui.find({ type: 'Text', text: /đang chạy/ }))?.text).toBe('▶ 1 đang chạy')
    expect(await ui.find({ key: 'pane' })).toBeDefined()
    await ui.unmount()
  }
})
