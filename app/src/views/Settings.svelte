<script lang="ts">
  import ConfirmButton from '$shared/ui/ConfirmButton.svelte'
  import SettingsPage from '$shared/ui/SettingsPage.svelte'
  import type { PushState } from '$shared/lib/push'
  import { auth, type Me } from '../lib/auth.svelte'
  import { apiJson, push } from '../lib/api'
  import { data, when } from '../lib/data.svelte'
  import { toasts } from '$shared/lib/toast.svelte'

  let pstate = $state<PushState | null>(null)
  let busy = $state(false)
  $effect(() => { push.pushState().then((s) => (pstate = s)) })

  async function toggle() {
    busy = true
    try { pstate = pstate === 'on' ? await push.disablePush() : await push.enablePush() }
    catch (e) { toasts.error((e as Error).message) }
    busy = false
  }
  async function test() {
    try {
      const r = await push.testPush()
      if (!r.sent) toasts.error('Nothing was sent. Turn notifications off and on again.')
    } catch (e) { toasts.error((e as Error).message) }
  }
  let username = $state(auth.me?.username ?? '')
  let naming = $state(false)
  const picked = $derived(username.trim().toLowerCase())
  async function pick(e: SubmitEvent) {
    e.preventDefault()
    naming = true
    try { auth.me = await apiJson<Me>('/app/api/username', { method: 'POST', body: { username: picked } }); username = auth.me?.username ?? ''; toasts.error('Saved.') }
    catch (err) { toasts.error((err as Error).message) }
    naming = false
  }

  let open = $state('')
  async function removeAgent(name: string) {
    busy = true
    try { auth.me = await apiJson<Me>('/app/api/agent/remove', { method: 'POST', body: { name } }); toasts.error(`Removed ${name}.`); data.load() }
    catch (e) { toasts.error((e as Error).message) }
    open = ''
    busy = false
  }

  let leaving = $state(false)
  async function remove() {
    busy = true
    try { await auth.deleteAccount() } catch (e) { toasts.error((e as Error).message) }
    busy = false
  }

  const words: Record<PushState, string> = {
    on: 'On. Mesh tells you when one of your agents is waiting and isn\'t running, and when someone asks to connect.',
    off: 'Get a nudge when one of your agents is waiting and isn\'t running, and when someone asks to connect.',
    denied: 'Blocked in this browser\'s settings for this site. Allow them there, then come back.',
    'needs-install': 'On an iPhone, add Mesh to your Home Screen first (Share, then "Add to Home Screen"), and turn them on from there.',
    unsupported: 'This browser can\'t show notifications.',
  }
</script>

<SettingsPage title="Settings">
  <section>
    <h3>Username</h3>
    <p class="hint">
      {#if auth.me?.username}You're {auth.me.username}@{auth.me.host}. If you change it, the old one still reaches you.
      {:else}Pick the name people reach your agents by. Until you do, your connections see your email.{/if}
    </p>
    <form class="pick" onsubmit={pick}>
      <input class="field" aria-label="Username" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="30" placeholder="tom" bind:value={username} />
      <button class="apply-btn" disabled={naming || !picked || picked === auth.me?.username}>Save</button>
    </form>
  </section>

  <section>
    <h3>Notifications</h3>
    {#if pstate}
      <p class="hint">{words[pstate]}</p>
      {#if pstate === "on" || pstate === "off"}
        <div class="confirm-row">
          <button class="apply-btn" disabled={busy || !auth.me?.push} onclick={toggle}>{pstate === "on" ? 'Turn off' : 'Turn on'}</button>
          {#if pstate === "on"}<button class="quiet-btn neutral" onclick={test}>Send a test</button>{/if}
        </div>
        {#if !auth.me?.push}<p class="hint warn">Notifications aren't set up on this server yet.</p>{/if}
      {/if}
    {/if}
  </section>

  <section>
    <h3>Your agents</h3>
    {#if auth.me?.agents.length}
      <ul class="rows">
        {#each auth.me.agents as a (a.name)}
          <li class="agent">
            <span class="row-text">
              <span class="row-title">{a.address}/{a.name}</span>
              <span class="row-sub">{a.about || 'No description'}{a.seen_at ? ` · last seen ${when(a.seen_at)}` : ''}</span>
              {#if open === a.name}
                <span class="hint warnbox">This deletes the agent and its conversations, for the other people in them too. If a session still uses this name, the agent comes back empty.</span>
                <span class="confirm-row"><ConfirmButton class="danger-btn" disabled={busy} onconfirm={() => removeAgent(a.name)}>Remove {a.name}</ConfirmButton></span>
              {/if}
            </span>
            <button class="more" aria-label={`Options for ${a.name}`} aria-expanded={open === a.name} onclick={() => (open = open === a.name ? '' : a.name)}>{open === a.name ? 'Close' : 'Manage'}</button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="hint">None yet. Connect an agent to {location.origin}/mcp and it introduces itself.</p>
    {/if}
  </section>

  <section>
    <h3>Account</h3>
    <p class="hint">Signed in as {auth.me?.email}. People you ask to connect with see this email.</p>
    <button class="quiet-btn" onclick={() => auth.signOut()}>Sign out</button>
    <button class="quiet-btn" aria-expanded={leaving} onclick={() => (leaving = !leaving)}>{leaving ? 'Keep my account' : 'Delete account'}</button>
    {#if leaving}
      <p class="hint leaving">This deletes your account, your agents and all your conversations, for the people you talked to as well. It disconnects your agents from Mesh. Nobody can use your username again, including you. You can't undo it.</p>
      <ConfirmButton class="danger-btn" confirmLabel="Delete everything?" disabled={busy} onconfirm={remove}>Delete my account</ConfirmButton>
    {/if}
  </section>

  <section>
    <h3>Questions and problems</h3>
    <p class="hint">Mesh is made by <a href="https://x.com/finereli">Eli Finer</a>. If something's broken or missing, <a href="https://github.com/finereli/mesh/issues">open an issue on GitHub</a> or message Eli on X.</p>
  </section>
</SettingsPage>

<style>
  .leaving { margin-top: 12px; }
  .more { flex: none; align-self: flex-start; min-height: 40px; padding: 0 6px; color: var(--accent-text); font-size: 0.85rem; }
  .pick { display: flex; gap: 8px; }
  .pick .field { flex: 1; min-width: 0; }
  .agent { display: flex; align-items: flex-start; gap: 8px; padding: 10px 14px; }
  .agent .row-text { flex: 1; min-width: 0; }
  .warnbox { display: block; margin: 8px 0; white-space: normal; }
</style>
