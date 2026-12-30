# Global web discovery

Production uses [Treg sponsored search](https://treg.to/free) for selected places and tours.
Text generation and speech keep their existing provider.

## Credentials and deployment

Set the repository Actions secret `TREG_TOKEN` and enable
`GLOBAL_SOURCE_DISCOVERY_ENABLED=true`. Automatic deployment selects
`WEB_SEARCH_PROVIDER_ORDER=treg` and writes the token to the private runtime
environment. The server sends it only to fixed HTTPS endpoints on treg.to.
Redirects are disabled. The query contains place names, locality, country and
an optional research theme. No coordinates or session identifiers are appended.

## Fallback, deadlines, and budgets

Only the following route IDs are allowed in Treg mode.

- `treg.google.serp.maps:free` for places with coordinates during initial discovery or history research
- `treg.web.search:free`
- `treg.google.serp.organic:free`
- `treg.bing.serp.organic:free`

A verified match ends the search. Empty or ambiguous results, transient failures
and HTTP 422 allow the next free route within the deadline. HTTP 429 pauses
all Treg routes for 60 seconds. HTTP 401, 402, 403 or a reported nonzero cost
stops the search and pauses them for 15 minutes. Cooldowns are process-local.
Requests set `X-Treg-Route-Max-Cost` to zero and always use the sponsored suffix.

SQLite reserves each attempt before sending it, including failed attempts.
Production sets `WEB_SEARCH_MAX_CALLS_PER_DAY=120` across all routes, with a
limit of 30 per route per UTC day and 12 per tour research run. Treg may apply
lower or shared hourly limits. Zero disables search. The default deadlines are
15000 ms overall and 6000 ms per attempt, controlled by `WEB_SEARCH_TIMEOUT_MS`
and `WEB_SEARCH_PROVIDER_TIMEOUT_MS`. Caller cancellation stops fallback.

## Content permissions and status

Treg titles, snippets and map coordinates help verify place identity and find
links. The discovery policy grants no right to reuse snippets as evidence,
input to the model, narration or cached source text. Linked materials must
qualify separately. Diagnostic outcomes use `global-web` and the engine names
`tregMaps`, `treg`, `tregGoogle` and `tregBing`.

Legacy local configurations can select Tavily and Brave only with Treg mode
off and no Treg token. Production supplies neither legacy key. Selecting Treg
without a token disables search. Tavily-specific content permissions do not
apply to Treg.

## Direct official materials

Official discovery runs for a selected place even when Wikipedia already supplies
its story. It uses OSM/Wikidata identity websites (including Wikidata P856), or an
explicit official-website template on the linked Wikipedia page. Arbitrary external
references are not trusted as official websites. There is no per-country host list.

The server reads at most four public HTTPS pages, at most 512 KiB each, within eight
seconds. DNS answers are checked for private/special-use addresses and pinned to the
connection; redirects are revalidated, limited to two and kept on the same site.
Only static HTML links are inspected. Exhibition details are prioritized over nested
activities; linked external audio platforms are offered without fetching their audio.

The response provides `officialLinks`, `searchLinks`, and `discoveryStatus` separately
from generated story text. The UI fetches these independently, so AI rejection does
not hide a museum's original guide. Link labels do not assert that an exhibition is
current: visitors should check its official dates. This release links to original
museum texts/audio; it does not ingest whole copyrighted guides or automatically
turn them into new AI narration. JavaScript-only sites and PDF content parsing are
not implemented.

If useful official materials exist, paid search is skipped. Otherwise discovery can
use search even when historical Wikipedia evidence exists. Existing story evidence
is retained when search fails. Successful acquisition is cached within source policy
limits (up to six hours); unavailable web discovery is retried after a short cache
interval, still subject to engine cooldowns. The `tavily_daily_calls_*` metric names
remain for dashboard compatibility but report the shared multi-engine budget.

`Operations → official-source-test` performs a no-search-credit production probe of
the Zotov Wikipedia identity → official site → exhibition/audio links. No arbitrary
URLs or shell commands are accepted by that operation. A missing Brave secret is
reported by `diagnose` as `braveKeyConfigured:false`; no secret values are logged.
