#!/usr/bin/env bash
# Decides whether a job may run on a PRO runner. The runner calls it before the job's first
# step (ACTIONS_RUNNER_HOOK_JOB_STARTED), installed by install-job-filter.sh.
#
# A job passes only when all of this is true:
#   - it belongs to this repository;
#   - it was dispatched by hand (every workflow that reaches PRO is);
#   - it runs from `main`, and so does its workflow file;
#   - its workflow file is in ALLOWED_WORKFLOWS.
#
# A refused job is stopped by killing the runner's worker process, not only by failing: the
# runner treats this script as one more step, so after a plain failure it would still run the
# job's `if: always()` steps. The listener reports the job as failed and takes the next one.
#
# The copy on the host is the one that counts. After changing this file, run
# install-job-filter.sh again on both PRO hosts; until then a new workflow is refused.
set -u
export PATH=/usr/bin:/bin

REPOSITORY='cordel-app/gymdesk'
# Kept in step with the workflows by api/src/test/pro-job-filter.unit.test.ts.
ALLOWED_WORKFLOWS='
db-compare.yml
deploy-admin.yml
deploy-member.yml
deploy-payment.yml
deploy.yml
runner-smoke.yml
'

# The runner's worker: the nearest ancestor of this script running that program.
worker_pid() {
  local pid=$PPID stat
  while [ "${pid:-0}" -gt 1 ]; do
    case "$(readlink "/proc/$pid/exe" 2>/dev/null)" in */Runner.Worker) echo "$pid"; return;; esac
    stat="$(cat "/proc/$pid/stat" 2>/dev/null)" || return
    stat="${stat##*) }"        # after the program name, which may hold spaces
    set -- $stat; pid="${2:-0}"
  done
}

refuse() {
  echo "Refused by the PRO job filter: $1"
  # No run id: called by hand or by the installer's own check, so there is nothing to stop.
  if [ -n "${GITHUB_RUN_ID:-}" ]; then
    sleep 3                    # lets the runner send the line above to the job's log
    local pid; pid="$(worker_pid)"
    kill -KILL "${pid:-$PPID}"
  fi
  exit 1
}

[ "${GITHUB_REPOSITORY:-}" = "$REPOSITORY" ] || refuse 'the job is from another repository'
[ "${GITHUB_EVENT_NAME:-}" = 'workflow_dispatch' ] || refuse 'the job was not dispatched by hand'
[ "${GITHUB_REF:-}" = 'refs/heads/main' ] || refuse 'the job does not run from main'
for workflow in $ALLOWED_WORKFLOWS; do
  if [ "${GITHUB_WORKFLOW_REF:-}" = "$REPOSITORY/.github/workflows/$workflow@refs/heads/main" ]; then
    echo "Allowed by the PRO job filter: $workflow"
    exit 0
  fi
done
refuse 'the workflow is not in the list of PRO workflows'
