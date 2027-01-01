/**
 * Pattern source matching Cloudflare AI Search crawler and common headless
 * browser crawler user agents. Used by `google-analytics.ts` when
 * `seo.filterGaCrawler` is enabled.
 */
export const GA_CRAWLER_UA_PATTERN_SOURCE = 'Cloudflare-AI-Search(?:-External)?|HeadlessChrome|PhantomJS|Puppeteer|Playwright'
