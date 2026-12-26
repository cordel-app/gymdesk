#!/usr/bin/env bash
# Installs or updates the PRO job filter (pro-job-filter.sh) on an existing runner.
#
# Run it on each PRO host as the user `podman`, from a copy of infra/runner/ on `main`, while no
# job is running: it restarts the runner. No sudo and no token. It adds a drop-in and leaves the
# runner's unit and registration as they are. Running it again updates the filter.
#
# To undo: remove the drop-in printed at the end, then `systemctl --user daemon-reload` and
# `systemctl --user restart actions-runner.service`.
set -euo pipefail

UNIT=actions-runner.service
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Not inside ~/actions-runner: GitHub asks to keep hooks out of the runner's own directory.
TARGET="$HOME/runner-hooks/pro-job-filter.sh"
DROPIN="$HOME/.config/systemd/user/$UNIT.d/job-filter.conf"

if [ "$(id -u)" -eq 0 ]; then echo "Run as the 'podman' user, not root." >&2; exit 1; fi
systemctl --user cat "$UNIT" >/dev/null 2>&1 || { echo "$UNIT not found for $(id -un)." >&2; exit 1; }
if pgrep -u "$(id -u)" -x Runner.Worker >/dev/null; then echo "A job is running; try again when it ends." >&2; exit 1; fi

# The new filter must accept a real PRO deploy and refuse a branch before it goes live.
try() {
  env -u GITHUB_RUN_ID GITHUB_REPOSITORY=cordel-app/gymdesk GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF="$1" \
    GITHUB_WORKFLOW_REF="cordel-app/gymdesk/.github/workflows/deploy.yml@$1" bash "$HERE/pro-job-filter.sh"
}
try refs/heads/main || { echo "The filter refuses a deploy from main; not installed." >&2; exit 1; }
if try refs/heads/other; then echo "The filter accepts another branch; not installed." >&2; exit 1; fi

mkdir -p "$(dirname "$TARGET")" "$(dirname "$DROPIN")"
install -m 0555 "$HERE/pro-job-filter.sh" "$TARGET.new"
mv -f "$TARGET.new" "$TARGET"
printf '[Service]\nEnvironment=ACTIONS_RUNNER_HOOK_JOB_STARTED=%s\n' "$TARGET" > "$DROPIN"

systemctl --user daemon-reload
systemctl --user restart "$UNIT"
sleep 2
systemctl --user is-active "$UNIT"
systemctl --user show "$UNIT" -p Environment | grep -qF "ACTIONS_RUNNER_HOOK_JOB_STARTED=$TARGET" \
  || { echo "The runner is up but without the filter." >&2; exit 1; }
echo "PRO job filter installed: $TARGET (drop-in: $DROPIN)"
