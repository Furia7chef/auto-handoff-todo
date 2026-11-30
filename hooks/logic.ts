// Pure logic, no `$`, so it can be tested on its own.

/** Silence after a reply before the first idle action (the prompt cache lasts 1 hour). */
export const PING_MS = 55 * 60_000
/** More silence after the cache check before the handoff is written. */
export const HANDOFF_MS = 55 * 60_000

/** Below both thresholds the session is a quick job: no cache check, no handoff. */
export const MIN_PROMPTS = 5
export const MIN_ACTIVE_MS = 15 * 60_000

export const DEFAULT_DIR = '~/claude-handoffs'

export const isQuickJob = (prompts: number, activeMs: number) => prompts < MIN_PROMPTS && activeMs < MIN_ACTIVE_MS

export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/** The cache had already expired: the check had to write most of it again. */
export const cacheHadDied = (u: Usage) =>
  u.cache_creation_input_tokens > 20_000 && u.cache_creation_input_tokens > u.cache_read_input_tokens

/** Windows paths use backslashes: compare everything with forward slashes. */
const slashes = (p: string) => p.replace(/\\+/g, '/')

export const expandHome = (dir: string, home: string) =>
  slashes(dir.trim() || DEFAULT_DIR)
    .replace(/^~(?=\/|$)/, slashes(home))
    .replace(/\/+$/, '')

export const slugOf = (text: string) => {
  const s = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

  // On Windows and macOS `index.md` would overwrite INDEX.md.
  return s === 'index' ? 'index-notes' : s
}

export type Handoff = { slug: string; title: string; project: string; status: string; body: string }

/**
 * Reads the model's answer: `KEY: value` lines up to `---`, then the body.
 * `undefined` when there is nothing to resume or the body is missing.
 */
export const parseHandoff = (text: string): Handoff | undefined => {
  const t = text.trim()
  if (/^NOTHING\b/i.test(t)) return undefined
  const cut = t.indexOf('\n---')
  if (cut < 0) return undefined
  const head = t.slice(0, cut)
  const body = t.slice(cut + 4).trim()
  // `[ \t]*`, not `\s*`: an empty field must not swallow the next line.
  const field = (k: string) => head.match(new RegExp(`^${k}:[ \\t]*(.*)$`, 'mi'))?.[1]?.trim() ?? ''
  const title = field('TITLE')
  const slug = slugOf(field('SLUG') || title)
  if (!slug || !title || body.length < 40) return undefined

  return { slug, title, project: field('PROJECT'), status: field('STATUS'), body }
}

export const INDEX_HEADER =
  '# Handoff index\n\n' +
  'One line per job, newest first. To resume: "continue job X" → read only that file.\n\n'

/** Adds the job's line (or moves it to the top); the other lines stay as they were. */
export const updateIndex = (index: string, h: Handoff, date: string) => {
  const lines = index
    .split('\n')
    .map(l => l.replace(/\r$/, ''))
    .filter(l => l.startsWith('- ['))
    .filter(l => !l.includes(`](${h.slug}.md)`))
  const where = h.project ? ` · ${h.project}` : ''
  const added = `- [${h.title}](${h.slug}.md) — ${date}${where} — ${h.status || 'no summary'}`

  return INDEX_HEADER + [added, ...lines].join('\n') + '\n'
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The slug of a handoff named in a path (Read) or in a command (Bash, e.g. `cat`).
 * The last one wins; INDEX.md is uppercase, so it does not count.
 */
export const slugRead = (text: string, dir: string, home: string) => {
  // Inside the home folder, `~/x`, `$HOME/x` and the full path all end the same way.
  const h = slashes(home).replace(/\/+$/, '')
  const tail = h && dir.startsWith(`${h}/`) ? dir.slice(h.length + 1) : dir
  const found = [...slashes(text).matchAll(new RegExp(`${escape(tail)}/([a-z0-9-]+)\\.md\\b`, 'g'))]

  return found.at(-1)?.[1]
}

export const slugsInIndex = (index: string) => [...index.matchAll(/\]\(([a-z0-9-]+)\.md\)/g)].map(m => m[1])

export const handoffPrompt = (
  index: string,
  loadedSlug: string | undefined,
  date: string,
  focus = '',
  periodic = false,
) =>
  [
    periodic
      ? 'AUTOMATIC MESSAGE FROM THE HANDOFF MOD. Periodic save: the user is still working, but the session could close at any moment.'
      : 'AUTOMATIC MESSAGE FROM THE HANDOFF MOD. Time to write the handoff for this session.',
    'You have no tools: answer right away with only the requested text, without long reasoning.',
    '',
    'Write the handoff of this session: what a new session, which has seen nothing, needs',
    'to resume the work without rereading the conversation. Plain, concrete, short (60 lines at most).',
    'Write the text in the language the user used in this session. Keep the SLUG, TITLE, PROJECT and STATUS keys in English.',
    'Only facts verified in the session; mark anything unverified as an assumption.',
    'No passwords, tokens or secret values. No personal data that is not needed to resume the work.',
    'Do not copy what is already written in a file or elsewhere (plans, CLAUDE.md, commits, issues):',
    'give the path or link and write only what is not there.',
    ...(focus.trim() ? [`The user said what the next session is for: «${focus.trim()}». Focus the handoff on that.`] : []),
    '',
    'If there is no job to resume in this session (only quick questions, already closed), answer only: NOTHING',
    '',
    loadedSlug
      ? `This session resumed the job with slug "${loadedSlug}": if it is still the same job, reuse that slug.`
      : 'If the job is already in the index below, reuse its slug; otherwise make up a new one.',
    '',
    'Current index:',
    index.trim() || '(empty)',
    '',
    'Exact format of the answer:',
    'SLUG: short-job-name',
    'TITLE: readable title',
    'PROJECT: main folder (e.g. ~/code/my-app), or empty',
    'STATUS: one line, "what is done; what is left" (one semicolon between the two). If nothing is left, put exactly: nothing open',
    '---',
    '# <title>',
    `Updated: ${date}`,
    '',
    '## Goal',
    '## Done so far',
    '## Where we are (exact state, what is half done)',
    '## Next steps (numbered, the first one doable right away)',
    '## Files, commands, links',
    '## Decisions made (do not reopen)',
  ].join('\n')

export const PING_PROMPT =
  'AUTOMATIC MESSAGE FROM THE HANDOFF MOD: it only keeps the prompt cache warm, nobody is there. ' +
  'You have no tools. Answer right away with the single word: ok'

export const dateOf = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')

  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
