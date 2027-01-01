let initialized = false
let cleanup: (() => void) | undefined

function setupTimeline() {
  cleanup?.()
  const root = document.querySelector('[data-reading-list="timeline"]')
  const picker = root?.querySelector<HTMLElement>('[data-year-picker]')
  const select = picker?.querySelector('select')
  const years = root ? Array.from(root.querySelectorAll<HTMLElement>('[data-reading-year]')) : []
  if (!root || !picker || !select || !years.length)
    return
  const abort = new AbortController()
  let frame = 0
  picker.hidden = false
  const sync = () => {
    frame = 0
    const headingOffset = 100
    const current = years.filter(year => year.getBoundingClientRect().top <= headingOffset).at(-1) ?? years[0]!
    select.value = current.id
    for (const link of Array.from(root.querySelectorAll<HTMLAnchorElement>('.year-link'))) {
      if (link.hash === `#${current.id}`)
        link.setAttribute('aria-current', 'location')
      else
        link.removeAttribute('aria-current')
    }
  }
  const schedule = () => {
    if (!frame)
      frame = requestAnimationFrame(sync)
  }
  select.addEventListener('change', () => {
    const target = years.find(year => year.id === select.value)
    if (!target)
      return
    location.hash = target.id
    target.tabIndex = -1
    target.focus({ preventScroll: true })
    schedule()
  }, { signal: abort.signal })
  window.addEventListener('scroll', schedule, { passive: true, signal: abort.signal })
  window.addEventListener('resize', schedule, { passive: true, signal: abort.signal })
  sync()
  cleanup = () => {
    abort.abort()
    cancelAnimationFrame(frame)
  }
}

export function initTimeline() {
  if (initialized)
    return
  initialized = true
  document.addEventListener('astro:before-swap', () => cleanup?.())
  document.addEventListener('astro:page-load', setupTimeline)
  setupTimeline()
}
