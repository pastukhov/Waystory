# Waystory production host

Only a successful first CI run for a push to the current main commit can
publish and deploy. GitHub-hosted Actions push the GHCR image, sign the digest
with keyless Cosign and verify the workflow identity. The dedicated
`waystory-nl` runner has no Docker access and no checkout. Its sole sudo
command is `/usr/bin/systemctl restart waystory.service`.

Install Compose v2 with raw env_file support, Docker Engine, jq, curl, Nginx
and Certbot. Keep /opt/waystory/compose.yaml, the system unit and Nginx site
root-owned. Install the latter two in /etc/systemd/system and the enabled
Nginx sites respectively. Use the webroot /var/www/waystory for ws.nayg.ru,
and reload Nginx on renewal. Keep /opt/waystory/runtime private to the runner
(mode 0700). The workflow writes 0600 files there. Only the application .env
enters the container. A temporary registry config uses a job-scoped read
token for Compose pull. Docker restart policy handles host reboot.

Before first deployment use SQLite online backup for waystory.sqlite and
sources.sqlite. Restore both into /var/lib/waystory/data (0700, UID/GID 1000,
files 0600), verify integrity and row counts. The owner authorized carrying
over the active session to keep Google login on the same origin. Avoid
writes to the old instance during cutover. Check /api/session and anonymous
POST rejection on each destination address before changing DNS.

Operations checks local TLS and auth after deployment. Use a reviewed revert
for releases. Historical VM operations and Loki streams refer to the old host.
