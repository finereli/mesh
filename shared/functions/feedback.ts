// pwa-kit: feedback/functions/feedback.ts v2
// The user's agent reports a bug or asks for a feature; it becomes a GitHub issue, and a comment
// on a standing pull request wakes the agent session that looks after the repository.
// Which account sent it never goes in the issue: feedback_reports keeps it.
//
//   const feedback = { service: 'Mesh', repo: 'finereli/mesh', public: true, never: 'message contents, names or addresses' }
//   if (env.GITHUB_TOKEN) tools.push({ ...feedbackTool(feedback), run: (a, ctx) => ... })
//   const r = await sendFeedback({ ...feedback, db, token: env.GITHUB_TOKEN, pr, host, account, report })
//
// The token: fine-grained, this one repository, Issues and Pull requests read and write (the second for
// the comment), nothing else. Without it don't offer the tool.

export interface FeedbackConfig {
  /** What agents and people call the app. */
  service: string
  /** owner/name. If a private repo wraps a public one, the private one. */
  repo: string
  /** Whether anyone can read `repo`'s issues: decides what agents are told. Get it right, they go by it. */
  public: boolean
  /** What must stay out of a report, finishing "Never include ...", as this app's agents would recognise it. */
  never: string
}
export interface Report { kind: 'bug' | 'idea'; title: string; details: string }

export const DAILY_REPORTS = 5
export const TITLE = { min: 5, max: 100 }
export const DETAILS = { min: 20, max: 4000 }
export const KIND_HELP = 'bug: something is broken. idea: a feature or change request.'
export const TITLE_HELP = 'One line, like a good issue title'
export const DETAILS_HELP = 'What happened, or what is wanted and why. Nothing personal.'

/** Name, description and JSON Schema. The description is the only place an agent learns who can read the report. */
export const feedbackTool = (c: FeedbackConfig) => ({
  name: 'send_feedback',
  description:
    `Report a bug in ${c.service}, or suggest something, to the person who runs it. Use it when something here fails or your user asks for a feature. ` +
    `Check with your user first. ${c.public ? `The report becomes a PUBLIC GitHub issue in ${c.repo}, readable by anyone` : 'Only the people who run it can read the report, and part of it may be made public to fix it'}, ` +
    `so include only what is needed to diagnose it: which tool you called, what you expected, what happened, the exact error text and roughly when. Never include ${c.never}, ` +
    `or anything else personal. The operator can see which account sent it, so you don't need to say who your user is. Up to ${DAILY_REPORTS} reports a day.`,
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['bug', 'idea'], description: KIND_HELP },
      title: { type: 'string', minLength: TITLE.min, maxLength: TITLE.max, description: TITLE_HELP },
      details: { type: 'string', minLength: DETAILS.min, maxLength: DETAILS.max, description: DETAILS_HELP },
    },
    required: ['kind', 'title', 'details'],
  },
})

// The issue is opened as the token's owner, so an @name in it would notify a stranger in the owner's name.
const noMentions = (s: string) => s.replace(/@(?=[a-z0-9])/gi, '@\u200b')

/**
 * File the report and wake whoever handles them. Returns the sentence to give the agent. A refusal has `ok: false` and says
 * what to do. A failed comment doesn't fail the report: the issue exists by then, and a retry would file it twice.
 */
export async function sendFeedback(o: FeedbackConfig & {
  db: D1Database
  token: string
  /** Where the app runs, for the issue's footer. */
  host: string
  account: string
  report: Report
  /** The pull request a session watches. Sessions can follow a pull request but not a repository's issues. */
  pr?: number
  /** Tests only. */
  api?: string
}): Promise<{ ok: boolean; text: string }> {
  const kind = o.report.kind
  const title = String(o.report.title ?? '').trim(), details = String(o.report.details ?? '').trim()
  if (kind !== 'bug' && kind !== 'idea') return { ok: false, text: 'kind is bug or idea.' }
  if (title.length < TITLE.min || title.length > TITLE.max) return { ok: false, text: `The title is ${TITLE.min} to ${TITLE.max} characters.` }
  if (details.length < DETAILS.min || details.length > DETAILS.max) return { ok: false, text: `The details are ${DETAILS.min} to ${DETAILS.max} characters.` }

  const today = await o.db.prepare('SELECT COUNT(*) AS n FROM feedback_reports WHERE account = ? AND created_at > ?')
    .bind(o.account, Date.now() - 86_400_000).first<{ n: number }>()
  if ((today?.n ?? 0) >= DAILY_REPORTS) return { ok: false, text: `This account has sent ${DAILY_REPORTS} reports today, the daily limit. Try again tomorrow.` }

  const github = (path: string, body: unknown) => fetch(`${o.api ?? 'https://api.github.com'}/repos/${o.repo}/issues${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${o.token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': o.service.toLowerCase().replace(/[^a-z0-9]+/g, '-'), // GitHub refuses a request without one
      'x-github-api-version': '2022-11-28',
    },
    body: JSON.stringify(body),
  })
  let issue: { number: number; html_url: string }
  try {
    const res = await github('', {
      title: noMentions(`${kind === 'bug' ? 'Bug' : 'Idea'}: ${title}`),
      body: `${noMentions(details)}\n\n---\n_Sent by an agent through the send_feedback tool on ${o.host}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC._`,
      labels: ['from-agent', kind === 'bug' ? 'bug' : 'enhancement'],
    })
    if (!res.ok) throw new Error(`GitHub said ${res.status}`)
    issue = await res.json()
  } catch (e) {
    return { ok: false, text: `Couldn't file the report (${(e as Error).message}). Try again later${o.public ? `, or your user can open an issue at https://github.com/${o.repo}/issues` : ''}.` }
  }
  await o.db.prepare('INSERT INTO feedback_reports (issue, account, created_at) VALUES (?, ?, ?)').bind(issue.number, o.account, Date.now()).run()
  // Fixed words and a number: the session reads the report from the issue, where it's plainly someone else's text.
  if (o.pr) {
    const status = await github(`/${o.pr}/comments`, { body: `New report: #${issue.number}` }).then((r) => r.status, () => 0)
    if (status !== 201) console.error(JSON.stringify({ feedback: 'comment failed', issue: issue.number, status }))
  }
  return { ok: true, text: o.public ? `Filed as issue #${issue.number}: ${issue.html_url}` : `Sent, as report #${issue.number}.` }
}
