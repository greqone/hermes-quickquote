import { createRoot } from 'react-dom/client'
import { useEffect, useRef } from 'react'

// The SHIPPED artifact, byte-for-byte (its '@hermes/plugin-sdk' import is aliased to the shim).
import plugin from 'qq-dist/plugin.js'
import {
  $locale,
  bindComposer,
  clipboardLog,
  ComposerSessionProvider,
  registerPluginBundles,
  TooltipProvider,
  translatePlugin
} from '@hermes/plugin-sdk'

type Contribution = { id: string; area: string; render?: () => unknown; data?: any }
const contributions: Contribution[] = []
const settingsPages: Array<{ render: () => unknown }> = []
const disposers: Array<() => void> = []
const storage = new Map<string, unknown>()

plugin.register({
  source: 'plugin:hermes-quickquote',
  register(c: Contribution) {
    contributions.push(c)
    return () => {}
  },
  registerMany(cs: Contribution[]) {
    contributions.push(...cs)
    return () => {
      for (const c of cs) {
        const i = contributions.indexOf(c)
        if (i >= 0) contributions.splice(i, 1)
      }
    }
  },
  registerSettingsPage(p: { render: () => unknown }) {
    settingsPages.splice(0, settingsPages.length, p)
    return () => {}
  },
  onDispose(fn: () => void) {
    disposers.push(fn)
  },
  onEvent() {
    return () => {}
  },
  setTimeout(fn: () => void, ms: number) {
    const id = window.setTimeout(fn, ms)
    return () => window.clearTimeout(id)
  },
  setInterval(fn: () => void, ms: number) {
    const id = window.setInterval(fn, ms)
    return () => window.clearInterval(id)
  },
  addEventListener(t: EventTarget, type: string, l: EventListener, o?: AddEventListenerOptions) {
    t.addEventListener(type, l, o)
    return () => t.removeEventListener(type, l, o)
  },
  storage: {
    get: (k: string, f: unknown) => (storage.has(k) ? storage.get(k) : f),
    set: (k: string, v: unknown) => storage.set(k, v),
    remove: (k: string) => storage.delete(k)
  },
  i18n: {
    register: (b: any) => {
      registerPluginBundles('hermes-quickquote', b)
      return () => {}
    },
    t: (k: string, ...a: unknown[]) => translatePlugin('hermes-quickquote', k, ...a),
    onLocaleChange: () => () => {}
  }
} as any)

;(window as any).__qq = { contributions, clipboardLog, setLocale: (l: string) => $locale.set(l) }

function Composer() {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => bindComposer('s-main', ref.current), [])
  const top = contributions.find((c) => c.area === 'composer.top')!
  return (
    <div className="mx-auto w-full max-w-[44rem] px-4 pb-4">
      <ComposerSessionProvider value={{ sessionId: 's-main', storedSessionId: 's-main' }}>
        {top.render!() as any}
      </ComposerSessionProvider>
      <div
        className="rounded-2xl border border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) px-3 py-2 shadow-sm"
        data-harness="composer-shell"
      >
        <textarea
          className="min-h-24 w-full resize-none bg-transparent text-sm leading-relaxed text-foreground outline-none"
          data-harness="composer"
          placeholder="Reply to Hermes…"
          ref={ref}
        />
      </div>
    </div>
  )
}

function Thread() {
  // Mirrors the real assistant-message.tsx DOM contract: data-role root + aui content slot
  // (core CSS re-enables user-select ONLY inside [data-slot=aui_*-message-*]).
  return (
    <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-5 px-4 pt-10 pb-6">
      <div className="self-end" data-role="user" data-slot="aui_user-message-root">
        <div className="rounded-2xl bg-(--ui-bg-quaternary) px-3.5 py-2 text-sm text-foreground">
          The nightly sync started timing out after we added retries.
        </div>
      </div>
      <div className="flex w-full min-w-0 flex-col" data-role="assistant" data-slot="aui_assistant-message-root">
        <div
          className="wrap-anywhere min-w-0 text-[length:var(--conversation-text-font-size)] leading-(--dt-line-height) text-foreground"
          data-slot="aui_assistant-message-content"
        >
          <p className="mb-3" id="p0">
            The retries are not failing on their own: every failed attempt waits longer than the one before, so a few
            slow upstream calls are enough to push the whole job past its window.
          </p>
        </div>
      </div>
      <div className="self-end" data-role="user" data-slot="aui_user-message-root" id="question">
        <div className="rounded-2xl bg-(--ui-bg-quaternary) px-3.5 py-2 text-sm text-foreground">
          Why does the retry policy keep doubling the backoff?
        </div>
      </div>
      <div className="flex w-full min-w-0 flex-col" data-role="assistant" data-slot="aui_assistant-message-root" id="assistant">
        <div
          className="wrap-anywhere min-w-0 text-[length:var(--conversation-text-font-size)] leading-(--dt-line-height) text-foreground"
          data-slot="aui_assistant-message-content"
        >
          <p className="mb-3" id="p1">
            The retry wrapper multiplies the delay on every attempt, but the base delay is read from the config on each
            call. When the config reload races the retry, you get the doubled backoff you are seeing in the logs.
          </p>
          <p className="mb-3" id="p2">
            Verify the exact failure mode before patching the retry policy, otherwise you will hide the real race.
          </p>
          <pre className="overflow-x-auto rounded-lg bg-(--ui-bg-secondary) p-3 font-mono text-xs" id="pre">
            <code className="language-ts" id="code">{'const delay = base * 2 ** attempt\nawait sleep(delay)'}</code>
          </pre>
        </div>
      </div>
    </div>
  )
}

function App() {
  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex h-screen w-full bg-(--ui-bg-chrome)">
        <main className="flex min-w-0 flex-1 flex-col" data-chat-surface="" data-composer-target="main">
          <div className="min-h-0 flex-1 overflow-y-auto" id="viewport">
            <Thread />
          </div>
          <Composer />
        </main>
        <aside
          className="@container w-[26rem] shrink-0 overflow-y-auto border-l border-(--ui-stroke-tertiary) bg-(--ui-bg-chrome) px-4 py-6"
          id="settings-panel"
        >
          <h2 className="mb-3 text-sm font-semibold text-foreground">Settings → Plugins → Quick Quote</h2>
          {settingsPages[0]?.render() as any}
        </aside>
      </div>
    </TooltipProvider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
