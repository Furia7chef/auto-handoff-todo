import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { asAfterReload } from '../hooks/register'
import { cacheHadDied, expandHome, isQuickJob, parseHandoff, slugOf, slugRead, slugsInIndex, updateIndex } from '../hooks/logic'

const START = { cwd: '/tmp', surface: 'terminal', isInteractive: true } as const
const MIN = 60_000
const HOME = '/home/alex'
const DIR = `${HOME}/claude-handoffs`

const ANSWER = [
  'SLUG: shop-menu-page',
  'TITLE: Menu page for the shop site',
  'PROJECT: ~/code/shop',
  'STATUS: home redone; menu page missing',
  '---',
  '# Menu page for the shop site',
  'Updated: 2026-11-10 10:00',
  '',
  '## Next steps',
  '1. Build the menu page with large photos.',
].join('\n')

const usage_ = (cached: number, created: number) => ({
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: cached,
  cache_creation_input_tokens: created,
})

/** On Windows the engine passes `C:\home\alex\...`: back to forward slashes. */
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

/** The world under the mod: clock, in-memory files and a scripted model fork. */
const world = (on: On, cacheAlive = true) => {
  const w = {
    clock: mock.clock(on, { now: Date.UTC(2026, 10, 10, 9, 0) }),
    files: {} as Record<string, string>,
    forks: [] as string[],
    runs: [] as any[],
  }
  mock.env(on, { HOME })
  const store: Record<string, unknown> = {}
  Object.assign(w, { store })
  on('session.id', () => ({ value: 's1' }))
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = e.value

    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    delete store[e.key]

    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as any)
  on('ui.status', () => ({ value: undefined }) as any)
  on('process.run', ($, e) => {
    w.runs.push(e)

    return { value: { exitCode: 0, stdout: '', stderr: '' } } as any
  })
  on('fs.read', ($, e) => {
    const t = w.files[norm(e.path)]
    if (t === undefined) throw new Error('ENOENT')

    return { value: t }
  })
  on('fs.write', ($, e) => {
    w.files[norm(e.path)] = e.text

    return { value: undefined }
  })
  on('model.fork', ($, e) => {
    w.forks.push(e.prompt)
    const isPing = e.prompt.includes('keeps the prompt cache warm')
    const usage = cacheAlive ? usage_(150_000, 200) : usage_(0, 150_000)

    return { value: { isAnswered: true as const, text: isPing ? 'ok' : ANSWER, usage } }
  })

  return w
}

/** One user prompt that works for `minutes` and ends. */
const turn = async ($: any, id: string, minutes: number) => {
  await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'go on', turnId: id })
  await $.turn.complete({ answer: 'Done.', durationMs: minutes * MIN, isAborted: false, turnId: id, reason: 'answer' })
}

describe('logic', () => {
  test('spots a handoff read by Read or the terminal, not the index', () => {
    const slug = (t: string) => slugRead(t, DIR, HOME)
    expect(slug(`${DIR}/demo-3.md`)).toBe('demo-3')
    expect(slug('cat ~/claude-handoffs/INDEX.md; cat ~/claude-handoffs/demo-3.md')).toBe('demo-3')
    expect(slug('cat ~/claude-handoffs/INDEX.md')).toBeUndefined()
    expect(slug('ls ~/claude-handoffs/')).toBeUndefined()
  })

  test('spots a Windows path with backslashes', () => {
    const home = 'C:\\Users\\alex'
    const dir = expandHome('~/claude-handoffs', home)
    expect(slugRead('C:\\Users\\alex\\claude-handoffs\\demo-3.md', dir, home)).toBe('demo-3')
  })

  test('a job can never overwrite the index', () => {
    expect(slugOf('Index')).toBe('index-notes')
    expect(slugOf('../../etc/passwd')).toBe('etc-passwd')
  })

  test('quick job: few prompts and little time', () => {
    expect(isQuickJob(2, 5 * MIN)).toBe(true)
    expect(isQuickJob(6, 5 * MIN)).toBe(false)
    expect(isQuickJob(2, 20 * MIN)).toBe(false)
  })

  test('the cache is dead only if the check had to rewrite it', () => {
    expect(cacheHadDied(usage_(150_000, 300))).toBe(false)
    expect(cacheHadDied(usage_(2_000, 150_000))).toBe(true)
  })

  test('parses the answer and drops NOTHING', () => {
    expect(parseHandoff('NOTHING')).toBeUndefined()
    const h = parseHandoff(ANSWER)
    expect(h?.slug).toBe('shop-menu-page')
    expect(h?.body.startsWith('# Menu page')).toBe(true)
  })

  test('an empty PROJECT does not swallow the STATUS line', () => {
    const h = parseHandoff(ANSWER.replace('PROJECT: ~/code/shop', 'PROJECT:'))!
    expect(h.project).toBe('')
    expect(h.status).toBe('home redone; menu page missing')
  })

  test('the index keeps one line per job, newest first', () => {
    const h = parseHandoff(ANSWER)!
    const one = updateIndex('', { ...h, slug: 'other', title: 'Other' }, '2026-11-09')
    const two = updateIndex(one, h, '2026-11-10')
    const three = updateIndex(two, { ...h, status: 'menu done; nothing else' }, '2026-11-11')
    expect(slugsInIndex(three)).toEqual(['shop-menu-page', 'other'])
    expect(three).toContain('menu done')
  })
})

describe('idle timers', () => {
  test('quick job: no cache check and no handoff', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 2)
    await w.clock.advance(200 * MIN)
    expect(w.forks).toHaveLength(0)
  })

  test('long job: check at 55 minutes, handoff 55 minutes later', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 20)
    await w.clock.advance(54 * MIN)
    expect(w.forks).toHaveLength(0)
    await w.clock.advance(1 * MIN)
    expect(w.forks).toHaveLength(1)
    expect(w.forks[0]).toContain('keeps the prompt cache warm')
    await w.clock.advance(55 * MIN)
    expect(w.forks).toHaveLength(2)
    expect(w.files[`${DIR}/shop-menu-page.md`]).toContain('## Next steps')
    expect(w.files[`${DIR}/INDEX.md`]).toContain('](shop-menu-page.md)')
    // Nothing more is spent after the handoff.
    await w.clock.advance(300 * MIN)
    expect(w.forks).toHaveLength(2)
  })

  test('if the user comes back earlier, the timers start over', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 20)
    await w.clock.advance(55 * MIN)
    expect(w.forks).toHaveLength(1)
    await w.clock.advance(30 * MIN)
    await turn($, 't2', 1)
    // Coming back after 30+ minutes triggers the periodic save, then the timer restarts.
    await w.clock.advance(54 * MIN)
    expect(w.forks).toHaveLength(2)
    expect(w.forks[1]).toContain('Periodic save')
  })

  test('short cache (5 minutes): the handoff is written right after the check', async ($, on) => {
    const w = world(on, false)
    await $.session.start(START)
    await turn($, 't1', 20)
    await w.clock.advance(55 * MIN)
    expect(w.forks).toHaveLength(2)
    expect(w.files[`${DIR}/INDEX.md`]).toBeDefined()
  })

  test('/clear cancels everything', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 20)
    await $.session.end({ reason: 'clear', sessionId: 's1', resume: { sessionId: 's1' } } as any)
    await w.clock.advance(200 * MIN)
    expect(w.forks).toHaveLength(0)
  })

  test('Claude Code restart (auto-update): counters survive and the timers start again', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    for (let i = 1; i <= 6; i += 1) await turn($, `t${i}`, 1)
    await $.session.end({ reason: 'other', sessionId: 's1', resume: { sessionId: 's1' } } as any)
    await $.session.start(START)
    // No turn after the restart: the long break must still bring the check and the handoff.
    await w.clock.advance(110 * MIN)
    expect(w.forks).toHaveLength(2)
    expect(w.files[`${DIR}/INDEX.md`]).toBeDefined()
  })

  test('fresh session with no counters: no timers', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await w.clock.advance(200 * MIN)
    expect(w.forks).toHaveLength(0)
  })

  test('/reload-plugins keeps the counters: 6 prompts stay a long session', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    for (let i = 1; i <= 6; i += 1) await turn($, `t${i}`, 1)
    asAfterReload()
    await turn($, 't7', 1)
    await w.clock.advance(55 * MIN)
    expect(w.forks).toHaveLength(1)
    expect(w.forks[0]).toContain('keeps the prompt cache warm')
  })

  test('entries of sessions dead for more than 3 days are dropped', async ($, on) => {
    const w = world(on)
    const store = (w as any).store
    store['session:old'] = { prompts: 9, activeMs: 0, at: Date.UTC(2026, 10, 1) }
    store['session:other'] = { prompts: 2, activeMs: 0, at: Date.UTC(2026, 10, 10, 8, 0) }
    await $.session.start(START)
    asAfterReload()
    await turn($, 't1', 1)
    expect(store['session:old']).toBeUndefined()
    expect(store['session:other']).toBeDefined()
    expect(store['session:s1'].prompts).toBe(1)
  })

  test('handoff read from the terminal (cat): the next one reuses its slug', async ($, on) => {
    const w = world(on)
    on('tool.call', () => ({ result: 'ok' }) as any)
    await $.session.start(START)
    await $.tool.call({ tool: 'Bash', command: 'cat ~/claude-handoffs/old-job.md', description: 'read' } as any)
    await turn($, 't1', 20)
    await w.clock.advance(110 * MIN)
    expect(w.forks[1]).toContain('slug "old-job"')
  })

  test('/auto-handoff with an argument focuses on the next session', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 1)
    await $.command.run({ command: 'auto-handoff', args: 'the menu page tomorrow', origin: { kind: 'composer' } } as any)
    await w.clock.advance(1000)
    expect(w.forks[0]).toContain('«the menu page tomorrow»')
    expect(w.forks[0]).toContain('give the path or link')
  })

  test('every 30 minutes of work it saves quietly', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 20)
    await w.clock.advance(15 * MIN)
    await turn($, 't2', 1)
    await w.clock.advance(1000)
    expect(w.forks).toHaveLength(1)
    expect(w.forks[0]).toContain('Periodic save')
    expect(w.files[`${DIR}/shop-menu-page.md`]).toBeDefined()
    // No /clear hint on the next prompt, and no new save for another 30 minutes.
    await w.clock.advance(10 * MIN)
    await turn($, 't3', 1)
    await w.clock.advance(1000)
    expect(w.forks).toHaveLength(1)
    await w.clock.advance(25 * MIN)
    await turn($, 't4', 1)
    await w.clock.advance(1000)
    expect(w.forks).toHaveLength(2)
    expect(w.forks[1]).toContain('slug "shop-menu-page"')
  })

  test('quick job: no periodic save even if it lasts long', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 1)
    await w.clock.advance(40 * MIN)
    await turn($, 't2', 1)
    await w.clock.advance(1000)
    expect(w.forks).toHaveLength(0)
  })

  test('/auto-handoff writes it right away', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 1)
    await $.command.run({ command: 'auto-handoff', args: '', origin: { kind: 'composer' } } as any)
    await w.clock.advance(1000)
    expect(w.files[`${DIR}/shop-menu-page.md`]).toBeDefined()
  })
})

describe('options', () => {
  const saveNow = async ($: any, w: any) => {
    await $.session.start(START)
    await turn($, 't1', 1)
    await $.command.run({ command: 'auto-handoff', args: '', origin: { kind: 'composer' } } as any)
    await w.clock.advance(1000)
  }

  test('by default no script is ever run', async ($, on) => {
    const w = world(on)
    await saveNow($, w)
    expect(w.files[`${DIR}/shop-menu-page.md`]).toBeDefined()
    expect(w.runs).toHaveLength(0)
  })

  test('a configured script gets the handoff folder', { options: { afterSaveScript: '~/backup.sh' } }, async ($, on) => {
    const w = world(on)
    await saveNow($, w)
    expect(w.runs).toHaveLength(1)
    expect(JSON.stringify(w.runs[0])).toContain(`${HOME}/backup.sh`)
    expect(JSON.stringify(w.runs[0])).toContain(DIR)
  })

  test('custom folder', { options: { handoffDir: '~/notes/jobs' } }, async ($, on) => {
    const w = world(on)
    await saveNow($, w)
    expect(w.files[`${HOME}/notes/jobs/INDEX.md`]).toBeDefined()
  })

  test('cache warming off: handoff at 55 minutes, no check', { options: { keepCacheWarm: false } }, async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 20)
    await w.clock.advance(55 * MIN)
    expect(w.forks).toHaveLength(1)
    expect(w.files[`${DIR}/INDEX.md`]).toBeDefined()
    await w.clock.advance(200 * MIN)
    expect(w.forks).toHaveLength(1)
  })

  test('periodic save off', { options: { periodicSaveMinutes: 0 } }, async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await turn($, 't1', 40)
    await w.clock.advance(1000)
    expect(w.forks).toHaveLength(0)
  })
})
