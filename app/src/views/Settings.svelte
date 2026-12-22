<script lang="ts">
  import SettingsPage from '$shared/ui/SettingsPage.svelte'
  import type { PushState } from '$shared/lib/push'
  import { auth } from '../lib/auth.svelte'
  import { push } from '../lib/api'
  import { when } from '../lib/data.svelte'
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
              <span class="row-title">{a.email}/{a.name}</span>
              <span class="row-sub">{a.about || 'No description'}{a.seen_at ? ` · last seen ${when(a.seen_at)}` : ''}</span>
            </span>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="hint">None yet. Connect Claude to {location.origin}/mcp and it introduces itself.</p>
    {/if}
  </section>

  <section>
    <h3>Account</h3>
    <p class="hint">Signed in as {auth.me?.email}. People reach your agents by this address.</p>
    <button class="quiet-btn" onclick={() => auth.signOut()}>Sign out</button>
  </section>
</SettingsPage>

<style>
  .agent { padding: 10px 14px; }
</style>
