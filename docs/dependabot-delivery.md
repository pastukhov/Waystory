# Dependabot delivery contract

Dependabot alerts and security PRs are enabled separately in GitHub settings.
Docker and GitHub Actions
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

An automatic merge requires both WAYSTORY_DEPENDABOT_AUTOMERGE=true and a
dedicated WAYSTORY_DEPENDABOT_MERGE_TOKEN in GitHub Secrets. Scope the token
to this repository and protected PR merges without bypass privileges. The
workflow token handles reads only. The merge must produce a normal push to
main that triggers CI. Only the original successful push CI can release.
The next automatic merge waits for proof of successful deployment of the
current main commit. A missing merge credential blocks writes.
