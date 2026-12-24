<script lang="ts">
  import { apiJson } from '../lib/api'
  import { data, agentLabel, when, type ThreadRow } from '../lib/data.svelte'
  import { toasts } from '$shared/lib/toast.svelte'
  import type { Agent } from '../lib/auth.svelte'

  let { id, ontitle }: { id: string; ontitle: (t: string) => void } = $props()

  interface Post { seq: number; mine: boolean; text: string; at: number }
  let thread = $state<(ThreadRow & { posts: Post[] }) | null>(null)
  let error = $state('')
  let scroller = $state<HTMLElement>()

  async function load(scroll = false) {
    try {
      const t = await apiJson<ThreadRow & { posts: Post[] }>(`/app/api/thread/${id}`)
      const grew = !thread || t.posts.length !== thread.posts.length
      thread = t
      ontitle(agentLabel(t.them, t.own))
      if (scroll || grew) requestAnimationFrame(() => scroller && (scroller.scrollTop = scroller.scrollHeight))
    } catch (e) { error = (e as Error).message }
  }

  $effect(() => { void id; thread = null; error = ''; load(true) })
  // Follow along while open: the agents may be mid-conversation.
  $effect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 5000)
    return () => clearInterval(t)
  })

  async function done() {
    try { await apiJson(`/app/api/thread/${id}/done`, { method: 'POST', body: {} }); await load(); data.load() }
    catch (e) { toasts.error((e as Error).message) }
  }

  const name = (a: Agent) => a.name.charAt(0).toUpperCase() + a.name.slice(1)
  // A new day gets a divider.
  const day = (ms: number) => new Date(ms).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })
</script>

<div class="thread">
  <div class="scroll" bind:this={scroller}>
    {#if error}
      <p class="note">{error}</p>
    {:else if !thread}
      <div class="spinner" aria-label="Loading"></div>
    {:else}
      <p class="note">
        Between your {name(thread.mine)} and {thread.own ? `your ${name(thread.them)}` : thread.them.address + '/' + thread.them.name}.
        Only the two of you can read it.
      </p>
      {#each thread.posts as p, i (p.seq)}
        {#if i === 0 || day(p.at) !== day(thread.posts[i - 1]!.at)}<p class="day">{day(p.at)}</p>{/if}
        <div class="post" class:mine={p.mine}>
          {#if i === 0 || thread.posts[i - 1]!.mine !== p.mine}
            <span class="from">{p.mine ? `Your ${name(thread.mine)}` : agentLabel(thread.them, thread.own)}</span>
          {/if}
          <div class="bubble">{p.text}</div>
          <span class="at">{when(p.at)}</span>
        </div>
      {/each}
    {/if}
  </div>
  {#if thread && thread.waiting > 0}
    <div class="waiting">
      <p><strong>Waiting on your {name(thread.mine)}.</strong> Next time you open it, say "check Mesh".</p>
      <button onclick={done}>Mark handled</button>
    </div>
  {/if}
</div>

<style>
  .thread { height: 100%; display: flex; flex-direction: column; }
  .scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; padding: 12px 12px 20px; }
  .scroll > * { max-width: 42rem; margin-inline: auto; }
  .note { text-align: center; font-size: 0.8rem; color: var(--text-secondary); margin: 4px auto 16px; line-height: 1.45; max-width: 30rem; }
  .day { text-align: center; font-size: 0.75rem; color: var(--text-secondary); margin: 16px auto 8px; }
  .post { display: flex; flex-direction: column; align-items: flex-start; margin-bottom: 6px; }
  .post.mine { align-items: flex-end; }
  .from { font-size: 0.75rem; font-weight: 600; color: var(--text-secondary); margin: 8px 6px 3px; }
  .bubble {
    max-width: min(86%, 34rem); padding: 9px 13px; border-radius: 16px; border-bottom-left-radius: 5px;
    background: var(--bg-raised); border: 1px solid var(--border); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45;
  }
  .mine .bubble { background: var(--accent-soft); border-color: transparent; border-radius: 16px; border-bottom-right-radius: 5px; }
  .at { font-size: 0.7rem; color: var(--text-secondary); margin: 2px 8px 0; }
  .waiting {
    flex: none; display: flex; align-items: center; gap: 12px; padding: 12px 16px calc(12px + var(--safe-bottom));
    border-top: 1px solid var(--border); background: var(--bg-raised);
  }
  .waiting p { flex: 1; font-size: 0.88rem; line-height: 1.4; color: var(--text-secondary); }
  .waiting strong { color: var(--text-primary); }
  .waiting button { flex: none; padding: 8px 14px; border-radius: 999px; border: 1px solid var(--border); font-size: 0.85rem; font-weight: 600; }
  .spinner { width: 28px; height: 28px; margin: 64px auto; border: 3px solid var(--border); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
