<!-- pwa-kit: shell/src/App.svelte v15 -->
<script lang="ts">
  import TopBar from '$shared/ui/TopBar.svelte'
  import Drawer from '$shared/ui/Drawer.svelte'
  import ResetButton from '$shared/ui/ResetButton.svelte'
  import AccountMenu from '$shared/ui/AccountMenu.svelte'
  import Icon from '$shared/ui/Icon.svelte'
  import Toast from '$shared/ui/Toast.svelte'
  import InstallBanner from '$shared/ui/InstallBanner.svelte'
  import PushBanner from '$shared/ui/PushBanner.svelte'
  import { isDark, setDarkMode } from '$shared/lib/theme'
  import { auth } from './lib/auth.svelte'
  import { router } from './lib/router.svelte'
  import { push } from './lib/api'
  import { data } from './lib/data.svelte'
  import SignIn from './views/SignIn.svelte'
  import Home from './views/Home.svelte'
  import Thread from './views/Thread.svelte'
  import People from './views/People.svelte'
  import Settings from './views/Settings.svelte'

  router.start()
  auth.init().then(() => { if (auth.signedIn) push.keepPush() })
  auth.onChange(() => { if (auth.signedIn) push.keepPush() })
  data.start()

  let menuOpen = $state(false)
  router.onChange(() => (menuOpen = false))
  let dark = $state(isDark())
  let installShowing = $state(false)
  let threadTitle = $state('')

  const view = $derived(router.route.view)
  const entries = $derived([
    { label: 'Conversations', hash: '/', current: view === 'home' || view === 'thread', count: data.waiting || undefined },
    { label: 'People', hash: '/people', current: view === 'people' },
  ])
  const title = $derived(view === 'thread' ? threadTitle : view === 'people' ? 'People' : view === 'settings' ? 'Settings' : 'Mesh')
  // Ask for notifications once there's something to be notified about.
  const engaged = $derived(Boolean(auth.me?.push && auth.me.agents.length))
</script>

{#if auth.status === 'out'}
  <SignIn />
{:else if auth.status === 'in'}
  <div class="shell">
    <TopBar leading={view === 'thread' || view === 'settings' ? 'back' : 'menu'} {title}
      onleading={() => (view === 'thread' || view === 'settings' ? router.back() : (menuOpen = true))} />
    <div class="body" class:fixed={view === 'thread'}>
      {#if view === 'thread'}
        {@const id = (router.route as { id: string }).id}
        {#key id}<Thread {id} ontitle={(t) => (threadTitle = t)} />{/key}
      {:else if view === 'people'}
        <People />
      {:else if view === 'settings'}
        <Settings />
      {:else}
        <Home />
      {/if}
    </div>
  </div>

  <InstallBanner when={engaged} bind:visible={installShowing} text="Install Mesh?" />
  <PushBanner {push} storageKey="mesh.pushask.v1" when={engaged && !installShowing} text="Get a nudge when an agent is waiting on you?" />

  <Drawer open={menuOpen} onclose={() => (menuOpen = false)} {entries}>
    {#snippet brand()}
      <span class="brand"><img src="/app/icons/icon-192.png" alt="" width="28" height="28" /><strong>Mesh</strong></span>
    {/snippet}
    {#snippet footer()}
      <div class="footer-row">
        <AccountMenu name={auth.me?.name || auth.me?.email || ''} tabindex={menuOpen ? 0 : -1}>
          {#snippet menu(close)}
            <button role="menuitem" onclick={() => { close(); auth.signOut() }}>Sign out</button>
          {/snippet}
        </AccountMenu>
        <button class="icon-btn" aria-label={dark ? 'Light mode' : 'Dark mode'} tabindex={menuOpen ? 0 : -1}
          onclick={() => { dark = !dark; setDarkMode(dark) }}>
          <Icon name={dark ? 'light_mode' : 'dark_mode'} size={20} />
        </button>
        <button class="icon-btn" aria-label="Settings" tabindex={menuOpen ? 0 : -1} onclick={() => router.go('/settings')}>
          <Icon name="settings" size={20} />
        </button>
        <ResetButton tabindex={menuOpen ? 0 : -1} />
        <span class="build">v{__BUILD__}</span>
      </div>
    {/snippet}
  </Drawer>
{/if}
<Toast />

<style>
  .shell { display: flex; flex-direction: column; height: 100%; }
  .body { flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-y: contain; }
  .body.fixed { overflow: hidden; }
  @media (min-width: 768px) {
    .shell { margin-inline-start: min(78vw, 300px); }
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand img { border-radius: 7px; }
  .footer-row { display: flex; align-items: center; gap: 4px; }
  .icon-btn { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 50%; color: var(--text-secondary); }
  .icon-btn:hover { background: var(--bg-hover); }
  .build { font-size: 0.7rem; color: var(--text-secondary); opacity: 0.7; font-variant-numeric: tabular-nums; margin-inline-start: 4px; }
</style>
