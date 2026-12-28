# Dependabot delivery contract

Dependabot alerts and security PRs are enabled separately in GitHub settings.
The current project has no npm runtime dependencies; Docker and GitHub Actions
are covered by the existing weekly Dependabot config.

The `Dependabot merge` workflow runs from trusted `main`, after review completion
and periodically. It never checks out a PR or consumes its artifacts. It checks
same-repository Dependabot bot ID and verified signed commits, exact current
head and actual current-main ancestry, all CI jobs from the named latest CI
workflow with exact current-base PR association, and authentic completed Codex
review with findings resolved. It repeats actual evidence checks before merge. It requests a squash merge with the expected
head SHA, never admin/bypass. Native strict main protection remains mandatory.
No merge if required evidence is absent, stale or red. Currently auto-eligible
changes are limited to explicit, increasing patch versions with unchanged
major/minor for official checkout/setup-node pins and supported Node 22/24
Debian Bookworm-slim base images (including Node end-of-support cutoffs from the
Node Release Working Group schedule). Floating version labels/tags, unknown or
unsigned authorship, major/minor/other changes require review separately; no PR is closed or
ignored by the automation. An absent Codex review is not treated as approval. The review publisher uses
trusted default-branch `workflow_run` after successful CI for same-repository
human and Dependabot PRs, and authentic Codex summary comment creation/edits to
refresh the current exact SHA after a delayed review or rereview. Refresh hints
never supply approval: the publisher re-reads current PR/CI and authenticated
review evidence, ordered by genuine summary edit time. On a main transition
(push or bot-dispatched main CI completion), trusted invalidation publishes only
failure for open same-repository heads whose actual ancestry or exact-base CI
is stale, even if the PR API still reports an old base. It does not use `pull_request_target`, check out a PR, or consume
its artifacts. Fork PRs without an exact same-repository association fail closed.
The GitHub default public `pull_request_target` block remains the normal policy.
If a separately approved owner-only temporary policy is needed to bootstrap the
old protected check, remove that policy immediately after this migration.

The GitHub workflow token may suppress `push`-triggered workflows when it merges.
After verifying the merged PR's exact SHA is current main, the automation
explicitly dispatches CI with `expected_main_sha` and `delivery_pr`. A dedicated
CI job verifies the GitHub Actions actor, current main and actual merged
Dependabot PR; aggregate CI requires its success. Deployment permits the normal
successful main push CI path, or a successful bot-dispatched main CI with the
successful intent job. The existing deploy script performs its own main SHA
check immediately before the production operation. A later merge can supersede an
older SHA; it must never deploy stale main. The periodic run can recover a prior
missing dispatch, but does not duplicate an actual existing delivery CI run or
retry red CI. A completed unrelated bot dispatch with a skipped delivery-intent
job does not suppress recovery. A new automatic dependency merge requires the
latest real `Deploy` workflow for the exact current main SHA to have succeeded
(including the production deploy job), so a pending/failed deployment cannot
be overtaken by another dependency merge.

## Controlled activation

The one-time activation interlock is a concrete technical dependency of this
migration, not a feature flag or an extra approval for each dependency change.
The old production deploy accepted only push-triggered CI, but a merge by the
workflow token can suppress that event. The explicit dispatch route is now on
main; the owner-originated deployment has succeeded, while an eligible real
dependency bot merge and subsequent dispatch still need a live canary. A mock transaction and draft-branch CI
cannot establish the live dispatch actor, post-merge CI event, or production
deployment. Enabling the merger before that contract is exercised risks having
security patches in main without a deployed fix. Once the canary succeeds and
the variable is enabled, subsequent eligible PRs advance automatically, with no
per-PR approval. After a successful live canary verifies the full delivery path,
retire the temporary variable guard in a normal reviewed PR; keep the exact
SHA/CI/Codex/branch-protection and safe-update checks, with no permanent
additional activation requirement. Before rollout, confirm the
required main protection still includes **Required checks** and **Codex review
complete** with strict/up-to-date enforcement and no administrator bypass. After
owner accepts and merges the workflow code, run `Dependabot merge` manually with
`apply=false` to observe eligible candidates and absence of merge/deploy. No
credential or runner changes are required. If Codex does not review Dependabot
PRs automatically, leave the PR blocked and request an actual review; do not
synthesize a status. Verify a new real Dependabot PR triggers CI and review status
for its exact SHA. Only then enable repository variable
`WAYSTORY_DEPENDABOT_AUTOMERGE=true` with the owner's explicit approval and use one
eligible verified patch-only PR as a canary: inspect the merge commit, the bot-dispatched
CI and delivery-intent, and exact main production deployment/health. Stop by
removing the variable if any contract differs. Do not promote Node 25 or any
unsupported major as a canary. A draft PR or local fake GitHub tests are not
proof of live GitHub event behavior or production delivery.
