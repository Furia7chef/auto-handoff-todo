import type { EngineInterface, Register, Timer } from 'claude-code'

import {
  HANDOFF_MS,
  PING_MS,
  PING_PROMPT,
  cacheHadDied,
  dateOf,
  expandHome,
  handoffPrompt,
  isQuickJob,
  parseHandoff,
  slugRead,
  updateIndex,
} from './logic'

type D = EngineInterface

// Options from the manifest's userConfig, set by register.
let folder = ''
let keepWarm = true
let periodicMs = 30 * 60_000
let afterSaveScript = ''

// State of the running session. /clear starts it over. /reload-plugins reloads the code and
// drops the timers, but the counters come back from the store (keyed by session id): the
// first turn that ends afterwards sets the timers again.
let prompts = 0
let activeMs = 0
let timer: Timer | undefined
let loadedSlug: string | undefined
let lastHandoff: string | undefined
/** Start of the periodic-save interval (last handoff or first turn). */
let since: number | undefined
let busy = false
let restored: Promise<void> | undefined

// One store for all open sessions: one entry each, dropped after 3 days. Entries survive
// session.end, so a restart (Claude Code auto-update, --resume) picks the same session up again.
type Saved = { prompts: number; activeMs: number; loadedSlug?: string; lastHandoff?: string; since?: number; at: number }
const PREFIX = 'session:'
const EXPIRY_MS = 3 * 24 * 60 * 60_000
const storeKey = async ($: D) => PREFIX + (await $.session.id())

const reset = () => {
  timer?.cancel()
  timer = undefined
  prompts = 0
  activeMs = 0
  loadedSlug = undefined
  lastHandoff = undefined
  since = undefined
}

/** Once per code load: picks the counters up again if the session is the same. */
const restore = ($: D) =>
  (restored ??= (async () => {
    try {
      const mine = await storeKey($)
      const now = await $.clock.now()
      for (const k of await $.store.keys()) {
        if (!k.startsWith(PREFIX) || k === mine) continue
        const v = (await $.store.get(k)) as Saved | undefined
        if (!v || now - (v.at ?? 0) > EXPIRY_MS) await $.store.delete(k)
      }
      const s = (await $.store.get(mine)) as Saved | undefined
      if (!s) return
      prompts = s.prompts
      activeMs = s.activeMs
      loadedSlug = s.loadedSlug
      lastHandoff = s.lastHandoff
      since = s.since
    } catch {
      // Without the store the counters just start from zero.
    }
  })())

const persist = async ($: D) => {
  try {
    const saved: Saved = { prompts, activeMs, loadedSlug, lastHandoff, since, at: await $.clock.now() }
    await $.store.set(await storeKey($), saved)
  } catch {
    // Not serious: at worst a reload starts from zero.
  }
}

/** Only for tests: forget everything, like freshly reloaded code. */
export const asAfterReload = () => {
  reset()
  restored = undefined
}

const homeDir = async ($: D) =>
  (await $.env.get('HOME').catch(() => undefined)) ?? (await $.env.get('USERPROFILE').catch(() => undefined)) ?? ''

const readOr = async ($: D, path: string) => {
  try {
    return await $.fs.read(path)
  } catch {
    return ''
  }
}

/** A handoff from the folder was read (Read or terminal): the next one updates that file. */
const noteSlug = async ($: D, text: string) => {
  const home = await homeDir($)
  const slug = slugRead(text, expandHome(folder, home), home)
  // Only the slug is kept: the path or command itself is never stored or sent.
  if (!slug) return
  await restore($)
  loadedSlug = slug
  await persist($)
}

/** Asks the session itself (from its cache) for the handoff and saves it. */
const writeHandoff = async ($: D, why: string, focus = '', periodic = false): Promise<string> => {
  if (busy) return 'A handoff is already being written.'
  busy = true
  try {
    const dir = expandHome(folder, await homeDir($))
    const now = await $.clock.now()
    since = now
    const index = await readOr($, `${dir}/INDEX.md`)
    const r = await $.model.fork({ prompt: handoffPrompt(index, loadedSlug, dateOf(now), focus, periodic) })
    if (!r.isAnswered) {
      $.ui.log(`handoff: no answer (${r.reason})`)

      return `Handoff not written: ${r.reason}.`
    }
    const h = parseHandoff(r.text)
    if (!h) {
      $.ui.log('handoff: nothing to resume in this session')

      return 'Nothing to resume: no handoff written.'
    }
    await $.fs.write(`${dir}/${h.slug}.md`, h.body + '\n')
    // Read the index again: another session may have written it while the model was answering.
    const fresh = await readOr($, `${dir}/INDEX.md`)
    await $.fs.write(`${dir}/INDEX.md`, updateIndex(fresh, h, dateOf(now).slice(0, 10)))
    loadedSlug = h.slug
    // A periodic save stays quiet: no /clear hint, the user is working.
    if (!periodic) lastHandoff = h.title
    await persist($)
    const read = r.usage.cache_read_input_tokens
    $.ui.log(`handoff (${why}): ${h.slug}.md, cache read ${Math.round(read / 1000)}k, written ${Math.round(r.usage.cache_creation_input_tokens / 1000)}k`)
    if (!periodic) {
      $.ui.status(`📒 handoff "${h.title}" saved: /clear, then "continue job ${h.slug}"`)
      void $.ui.notify(`Handoff saved: ${h.title}`, { title: 'Handoff' }).catch(() => undefined)
    }
    // Off unless the user set it: e.g. a script that backs the folder up.
    if (afterSaveScript) {
      const script = expandHome(afterSaveScript, await homeDir($))
      void $.process.run(['bash', script, dir], { timeoutMs: 60_000 }).catch(() => undefined)
    }

    return `Handoff saved to ${dir}/${h.slug}.md`
  } finally {
    busy = false
  }
}

const writeLater = ($: D, why: string) => {
  timer = $.clock.after(HANDOFF_MS, () => void writeHandoff($, why).catch(() => undefined))
}

/** After 55 idle minutes: a tiny check that reads the cache and keeps it alive. */
const ping = async ($: D) => {
  timer = undefined
  const r = await $.model.fork({ prompt: PING_PROMPT })
  if (!r.isAnswered) {
    $.ui.log(`handoff: cache check failed (${r.reason})`)
    if (r.reason !== 'nothing-to-fork') writeLater($, 'after the check')

    return
  }
  if (cacheHadDied(r.usage)) {
    // Short cache (5 minutes): keeping it warm is pointless, so write now, while the cache
    // the check has just rewritten is still warm.
    $.ui.log('handoff: the cache had already expired, writing the handoff now')
    await writeHandoff($, 'short cache')

    return
  }
  $.ui.log(`handoff: cache kept warm (${Math.round(r.usage.cache_read_input_tokens / 1000)}k read)`)
  writeLater($, 'long break')
}

const arm = ($: D) => {
  timer?.cancel()
  timer = undefined
  if (isQuickJob(prompts, activeMs)) return
  const first = () => (keepWarm ? ping($) : writeHandoff($, 'long break'))
  timer = $.clock.after(PING_MS, () => void first().catch(() => undefined))
}

export const register: Register = (on, options) => {
  folder = String(options?.handoffDir ?? '')
  keepWarm = options?.keepCacheWarm !== false
  periodicMs = Math.max(0, Number(options?.periodicSaveMinutes ?? 30)) * 60_000
  afterSaveScript = String(options?.afterSaveScript ?? '').trim()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'auto-handoff',
      description: 'Write the handoff of this job right now',
      argumentHint: '[what the next session is for]',
    })
    // After a restart (Claude Code auto-update, --resume) the counters come back from the store:
    // if the session was real work, the long-break timers start again right away.
    await restore($)
    if (since !== undefined) arm($)

    return next(e)
  })

  on('command.run', { command: 'auto-handoff' }, async ($, e) => {
    await restore($)
    const focus = e.args ?? ''
    $.clock.after(10, () => void writeHandoff($, 'manual', focus).catch(() => undefined))

    return { text: 'Writing the handoff: it takes less than a minute.' }
  })

  on('prompt.submit', async ($, e, next) => {
    timer?.cancel()
    timer = undefined
    await restore($)
    if (!e.isMeta && !e.command) {
      prompts += 1
      if (lastHandoff) {
        $.ui.toast(`Handoff "${lastHandoff}" is ready: to spend less, /clear and "continue job ${loadedSlug}"`, { timeoutMs: 8000 })
        lastHandoff = undefined
        $.ui.status(undefined)
      }
      await persist($)
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId) return out
    await restore($)
    activeMs += e.durationMs
    const now = await $.clock.now()
    since ??= now - e.durationMs
    const due = periodicMs > 0 && !isQuickJob(prompts, activeMs) && now - since >= periodicMs
    await persist($)
    arm($)
    // Right after the reply the cache is warm, so the save is cheap.
    if (due) $.clock.after(10, () => void writeHandoff($, 'periodic', '', true).catch(() => undefined))

    return out
  })

  // Resuming a job from the folder: the next handoff updates the same file.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    await noteSlug($, e.file_path)

    return next(e)
  })
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    await noteSlug($, e.command)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    reset()
    // The entry stays in the store: a restart resumes the same session and must not turn it back
    // into a small job (deleting it here stopped all handoffs for a day after an auto-update).
    // If the process goes on with another session (/clear, /resume), read the counters for that one.
    restored = undefined
    $.ui.status(undefined)

    return next(e)
  })
}
