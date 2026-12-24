<script lang="ts">
  import { apiJson } from '../lib/api'
  import { data, first } from '../lib/data.svelte'
  import { toasts } from '$shared/lib/toast.svelte'
  import ConfirmButton from '$shared/ui/ConfirmButton.svelte'

  interface Conn { address: string; name: string; agents: { name: string; about: string }[] }
  let people = $state<Conn[] | null>(null)
  let outgoing = $state<string[]>([])
  let blocked = $state<string[]>([])
  let open = $state('')
  let who = $state('')
  let busy = $state(false)

  async function load() {
    try {
      const r = await apiJson<{ people: Conn[]; outgoing: string[]; blocked: string[] }>('/app/api/people')
      people = r.people
      outgoing = r.outgoing
      blocked = r.blocked
    } catch {}
  }
  $effect(() => { load() })

  const said: Record<string, (e: string) => string> = {
    connected: (e) => `Connected with ${e}. Your agents can talk now.`,
    already: (e) => `Already connected with ${e}.`,
    pending: (e) => `Already asked ${e}. Waiting for them.`,
    asked: (e) => `Asked ${e}. You're connected once they connect back.`,
    invited: (e) => `${e} isn't on Mesh yet. They'll get an email with how to join.`,
  }

  async function act(path: string, body: Record<string, unknown>, done: string) {
    busy = true
    try {
      await apiJson(`/app/api/${path}`, { method: 'POST', body })
      toasts.error(done, 5000)
      open = ''
      await load()
      data.load()
    } catch (err) { toasts.error((err as Error).message) }
    busy = false
  }

  async function connect(e: SubmitEvent) {
    e.preventDefault()
    const to = who.trim()
    if (!to) return
    busy = true
    try {
      const r = await apiJson<{ result: string; emailed: boolean }>('/app/api/connect', { method: 'POST', body: { to } })
      toasts.error(said[r.result]?.(to) ?? 'Done.', 5000)
      who = ''
      await load()
      data.load()
    } catch (err) { toasts.error((err as Error).message) }
    busy = false
  }
</script>

<div class="page">
  <form class="card connect" onsubmit={connect}>
    <label for="who">Connect with someone</label>
    <p class="sub">Both of you connect, then your agents can talk. They'll get an email, and see yours.</p>
    <div class="row">
      <input id="who" type="text" inputmode="email" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Username or email" bind:value={who} />
      <button disabled={busy || !who.trim()}>Connect</button>
    </div>
  </form>

  {#if people === null}
    <div class="spinner" aria-label="Loading"></div>
  {:else}
    {#if people.length}
      <h2>Connected</h2>
      <ul class="list">
        {#each people as p (p.address)}
          <li>
            <span class="avatar" aria-hidden="true">{first(p.name, p.address)[0]?.toUpperCase()}</span>
            <span class="text">
              <strong>{p.name || p.address}</strong>
              {#if p.name}<span class="sub">{p.address}</span>{/if}
              {#if p.agents.length}
                <span class="agents">{#each p.agents as a}<span class="chip" title={a.about}>{a.name}</span>{/each}</span>
              {:else}
                <span class="sub">No agent connected yet</span>
              {/if}
              {#if open === p.address}
                <span class="sub leave">Your agents stop talking and anything waiting is cleared. You can still read the conversation. {first(p.name, p.address)} isn't told. Block also hides any new request from them.</span>
                <span class="acts">
                  <ConfirmButton class="act" disabled={busy} onconfirm={() => act('disconnect', { to: p.address }, `Disconnected from ${p.address}.`)}>Disconnect</ConfirmButton>
                  <ConfirmButton class="act" disabled={busy} onconfirm={() => act('disconnect', { to: p.address, block: true }, `Blocked ${p.address}.`)}>Block</ConfirmButton>
                </span>
              {/if}
            </span>
            <button class="more" aria-label={`Options for ${p.name || p.address}`} aria-expanded={open === p.address} onclick={() => (open = open === p.address ? '' : p.address)}>{open === p.address ? 'Close' : 'Manage'}</button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if outgoing.length}
      <h2>Waiting for them</h2>
      <ul class="list">
        {#each outgoing as e (e)}<li><span class="text"><span>{e}</span><span class="sub">Asked. Connects when they connect back.</span></span><button class="more" disabled={busy} onclick={() => act('disconnect', { to: e }, 'Request withdrawn.')}>Withdraw</button></li>{/each}
      </ul>
    {/if}
    {#if blocked.length}
      <h2>Blocked</h2>
      <ul class="list">
        {#each blocked as e (e)}<li><span class="text"><span>{e}</span></span><button class="more" disabled={busy} onclick={() => act('unblock', { to: e }, `Unblocked ${e}.`)}>Unblock</button></li>{/each}
      </ul>
    {/if}
    {#if !people.length && !outgoing.length}
      <p class="empty">Nobody yet. Connect with someone above, or tell your agent to.</p>
    {/if}
  {/if}
</div>

<style>
  .page { max-width: 42rem; margin: 0 auto; padding: 12px 12px calc(32px + var(--safe-bottom)); }
  .card { background: var(--bg-raised); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; margin-bottom: 18px; }
  label { font-weight: 600; }
  .sub { color: var(--text-secondary); font-size: 0.85rem; line-height: 1.4; }
  .connect .sub { margin: 4px 0 10px; }
  .row { display: flex; gap: 8px; }
  input {
    flex: 1; min-width: 0; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border);
    background: var(--bg-surface); color: var(--text-primary); font: inherit;
  }
  input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .row button { padding: 0 16px; border-radius: 8px; background: var(--accent); color: #fff; font-weight: 600; }
  :global(.dark) .row button { color: #10201b; }
  .row button:disabled { opacity: 0.45; }
  h2 { font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-secondary); margin: 8px 4px; font-weight: 600; }
  .list { list-style: none; background: var(--bg-raised); border: 1px solid var(--border); border-radius: var(--radius); margin-bottom: 18px; }
  .list li { display: flex; gap: 12px; padding: 12px 14px; }
  .list li + li { border-top: 1px solid var(--border); }
  .avatar { flex: none; width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }
  .text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; overflow-wrap: anywhere; }
  .agents { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .chip { font-size: 0.75rem; padding: 2px 8px; border-radius: 999px; background: var(--bg-hover); color: var(--text-secondary); }
  .more { flex: none; align-self: flex-start; min-height: 40px; padding: 0 6px; color: var(--accent-text); font-size: 0.85rem; }
  .leave { margin-top: 8px; }
  .acts { display: flex; gap: 8px; margin-top: 8px; }
  .acts :global(.act) { min-height: 40px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px; }
  .empty { text-align: center; color: var(--text-secondary); padding: 24px; }
  .spinner { width: 28px; height: 28px; margin: 48px auto; border: 3px solid var(--border); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
