import { defineConfig } from 'astro/config'
import shiori from './integration'

/**
 * Standalone-mode Astro config.
 *
 * When this repo is checked out and used directly (Usage A in README), the
 * integration does all the heavy lifting — it loads `default-config.yaml`
 * (and any `shiori.config.yaml` placed alongside this file), wires up
 * UnoCSS / MDX / partytown (when Umami is configured) / sitemap / pagefind, sets the
 * top-level Astro config from the YAML, and injects every route.
 *
 * Package consumers (Usage B) should mirror this file — `integrations:
 * [shiori()]` is all they need.
 */
export default defineConfig({
  integrations: [shiori()],
})
