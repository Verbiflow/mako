#!/bin/bash
# A slot's container: registers its runner the first time (with the registration token mounted at /run/token, good for
# an hour), then runs it, job after job, each one starting from a clean slot (`job-started.sh`).
set -euo pipefail
cd /actions-runner
if [ ! -f .runner ]; then
  ./config.sh --unattended --url "$RUNNER_URL" --token "$(cat /run/token)" --name "$RUNNER_NAME" --labels "$RUNNER_LABELS" \
    --work /actions-runner/_work --replace --disableupdate
fi
export ACTIONS_RUNNER_HOOK_JOB_STARTED=/actions-runner/job-started.sh
exec ./run.sh
