#!/bin/bash
# A Mac runner machine's setup, run once as root over SSM (`aws.sh add-mac`) after `autologin.sh` gave ec2-user a
# logged-in desktop: the runner, registered with the token `aws.sh` keeps at /mako-ci/registration-token, started as
# ec2-user's launch agent so the windows the UI suites open have a screen. MAKO_CI_LABELS names its labels.
set -euxo pipefail
export PATH=/opt/homebrew/bin:$PATH
version=2.338.2
home=$(sudo -u ec2-user -H sh -c 'echo $HOME')
dir=$home/actions-runner
labels=${MAKO_CI_LABELS:-mako-mac}
id=$(curl -fsS -H "X-aws-ec2-metadata-token: $(curl -fsS -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token)" http://169.254.169.254/latest/meta-data/instance-id)
name=mako-mac-${id#i-}
as_user() { sudo -u ec2-user -H "$@"; }
if [ ! -f "$dir/.runner" ]; then
  as_user mkdir -p "$dir"
  as_user bash -c "cd '$dir' && curl -fsSL https://github.com/actions/runner/releases/download/v$version/actions-runner-osx-arm64-$version.tar.gz | tar xz"
  token=$(aws ssm get-parameter --region us-east-1 --name /mako-ci/registration-token --with-decryption --query Parameter.Value --output text)
  as_user bash -c "cd '$dir' && ./config.sh --unattended --url https://github.com/Verbiflow/mako --token '$token' --name '$name' --labels '$labels' --work _work --replace --disableupdate" >/dev/null
  unset token
fi
# What GitHub's macos-15 image names itself (the dependency cache's key), and the job hook that cleans the machine.
install -o ec2-user -m 755 "$(dirname "$0")/job-started.sh" "$dir/job-started.sh"
as_user bash -c "cd '$dir' && grep -q ACTIONS_RUNNER_HOOK_JOB_STARTED .env || printf 'ImageOS=macos15-ec2\nACTIONS_RUNNER_HOOK_JOB_STARTED=$dir/job-started.sh\n' >> .env"
# The runner as ec2-user's launch agent, in the logged-in desktop session.
as_user bash -c "cd '$dir' && ./svc.sh install" || true
plist=$(ls "$home"/Library/LaunchAgents/actions.runner.*.plist)
launchctl bootout gui/501 "$plist" 2>/dev/null || true
launchctl bootstrap gui/501 "$plist"
