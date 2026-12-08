#!/bin/bash
# A Linux runner machine's boot (its EC2 user data runs this, `aws.sh` passes it): Docker, the runner image, and one
# container a slot, each registered as its own runner. Every value comes from the instance's tags and Parameter Store,
# so the same script serves every machine: MakoCiSlots (how many runners), MakoCiLabels (their labels) and the
# registration token `aws.sh` keeps at /mako-ci/registration-token for its hour.
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive
command -v docker >/dev/null || { apt-get update -q && apt-get install -yq docker.io jq unzip; systemctl enable --now docker; }
# AWS's own CLI: the snap's wrote nothing to a file its output was redirected to.
[ -x /usr/local/bin/aws ] || { curl -fsSL https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip -o /tmp/awscli.zip && unzip -q /tmp/awscli.zip -d /tmp && /tmp/aws/install && rm -rf /tmp/aws /tmp/awscli.zip; }
export PATH=/usr/local/bin:$PATH
# Chrome's sandbox makes user namespaces, which Ubuntu 24.04 refuses an unprivileged process by default.
sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
echo kernel.apparmor_restrict_unprivileged_userns=0 > /etc/sysctl.d/60-mako-ci.conf

imds() { curl -fsS -H "X-aws-ec2-metadata-token: $(curl -fsS -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token)" "http://169.254.169.254/latest/meta-data/$1"; }
id=$(imds instance-id)
region=$(imds placement/region)
tag() { aws ec2 describe-tags --region "$region" --filters "Name=resource-id,Values=$id" "Name=key,Values=$1" --query 'Tags[0].Value' --output text; }
slots=${MAKO_CI_SLOTS:-$(tag MakoCiSlots)}
labels=${MAKO_CI_LABELS:-$(tag MakoCiLabels)}
dir=/opt/mako-ci/linux

# The image, unless this machine has it.
docker image inspect mako-ci-runner >/dev/null 2>&1 || docker build -q -t mako-ci-runner "$dir"

install -d -m 700 /run/mako-ci
aws ssm get-parameter --region "$region" --name /mako-ci/registration-token --with-decryption --query Parameter.Value --output text > /run/mako-ci/token
for n in $(seq 1 "$slots"); do
  name="mako-${id#i-}-$n"
  docker inspect "$name" >/dev/null 2>&1 && continue
  # Privileged for Chrome's sandbox (its user namespaces) and the jobs' sudo; a shared memory as big as a desktop's.
  docker run -d --name "$name" --restart unless-stopped --privileged --init --shm-size 2g \
    -e RUNNER_URL=https://github.com/Verbiflow/mako -e RUNNER_NAME="$name" -e RUNNER_LABELS="$labels" \
    -v /run/mako-ci/token:/run/token:ro mako-ci-runner
done
