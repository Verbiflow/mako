#!/bin/bash
# Mako's own CI machines on AWS (docs/ci-runners.md): every resource it makes is tagged Project=mako-ci and
# Owner=mako-ci-agent, lives in a VPC of its own, takes no inbound traffic (SSM, never SSH) and runs as the mako-ci-runner
# role, which can read /mako-ci/* parameters and nothing else. It never touches anything without those tags.
#
#   tools/ci-runners/aws.sh setup                   the role, the VPC, the security group, the launch template, the budget
#   tools/ci-runners/aws.sh linux <count> [type]    that many Linux machines (spot), each with MAKO_CI_SLOTS runners
#   tools/ci-runners/aws.sh mac [type]              one Mac: a dedicated host (24 h minimum) and its instance
#   tools/ci-runners/aws.sh remove <instance>       one machine: its runners leave GitHub, it ends, a Mac's host is released
#   tools/ci-runners/aws.sh status                  every mako-ci machine and host, and the repository's runners
#   tools/ci-runners/aws.sh teardown                all of it
#
# MAKO_CI_REGION (us-east-1) is where Linux runs, MAKO_CI_MAC_REGION (the same) and MAKO_CI_MAC_AZ where a Mac does: Mac
# hosts are often out of capacity, and the first found on 2026-12-08 was mac-m4.metal in eu-west-1b.
set -euo pipefail
cd "$(dirname "$0")"
REPO=Verbiflow/mako
REGION=${MAKO_CI_REGION:-us-east-1}
MAC_REGION=${MAKO_CI_MAC_REGION:-$REGION}
SLOTS=${MAKO_CI_SLOTS:-8}
TAGS="Key=Project,Value=mako-ci Key=Owner,Value=mako-ci-agent"
spec() { echo "ResourceType=$1,Tags=[{Key=Project,Value=mako-ci},{Key=Owner,Value=mako-ci-agent}${2:+,{Key=Name,Value=$2\}}]"; }
ec2() { local region=$1; shift; aws ec2 --region "$region" "$@"; }

# A runner registration token, good for an hour, from GitHub straight into Parameter Store: never printed.
token() {
  gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token \
    | { read -r t; aws ssm put-parameter --region us-east-1 --name /mako-ci/registration-token --type SecureString --overwrite --value "$t" >/dev/null; }
}

vpc_of() { ec2 "$1" describe-vpcs --filters Name=tag:Project,Values=mako-ci --query 'Vpcs[0].VpcId' --output text; }
sg_of() { ec2 "$1" describe-security-groups --filters Name=tag:Project,Values=mako-ci Name=group-name,Values=mako-ci-runners "Name=vpc-id,Values=$(vpc_of "$1")" --query 'SecurityGroups[0].GroupId' --output text; }
subnet_of() { ec2 "$1" describe-subnets --filters Name=tag:Project,Values=mako-ci "Name=availability-zone,Values=$2" --query 'Subnets[0].SubnetId' --output text; }

# A VPC of the machines' own (the account's default VPC holds other systems), public subnets for their outbound
# traffic, and a security group with no inbound rule.
network() {
  local region=$1 vpc igw rt n=0
  vpc=$(vpc_of "$region")
  if [ "$vpc" = None ]; then
    vpc=$(ec2 "$region" create-vpc --cidr-block 10.77.0.0/16 --tag-specifications "$(spec vpc mako-ci)" --query Vpc.VpcId --output text)
    igw=$(ec2 "$region" create-internet-gateway --tag-specifications "$(spec internet-gateway mako-ci)" --query InternetGateway.InternetGatewayId --output text)
    ec2 "$region" attach-internet-gateway --vpc-id "$vpc" --internet-gateway-id "$igw"
    rt=$(ec2 "$region" create-route-table --vpc-id "$vpc" --tag-specifications "$(spec route-table mako-ci)" --query RouteTable.RouteTableId --output text)
    ec2 "$region" create-route --route-table-id "$rt" --destination-cidr-block 0.0.0.0/0 --gateway-id "$igw" >/dev/null
    for az in $(ec2 "$region" describe-availability-zones --query 'AvailabilityZones[?State==`available`].ZoneName' --output text); do
      local subnet
      subnet=$(ec2 "$region" create-subnet --vpc-id "$vpc" --availability-zone "$az" --cidr-block "10.77.$((n * 16)).0/20" --tag-specifications "$(spec subnet "mako-ci-$az")" --query Subnet.SubnetId --output text)
      ec2 "$region" modify-subnet-attribute --subnet-id "$subnet" --map-public-ip-on-launch
      ec2 "$region" associate-route-table --route-table-id "$rt" --subnet-id "$subnet" >/dev/null
      n=$((n + 1))
    done
  fi
  if [ "$(sg_of "$region")" = None ]; then
    local sg
    sg=$(ec2 "$region" create-security-group --group-name mako-ci-runners --description "Mako CI runners: no inbound, SSM only" --vpc-id "$vpc" --tag-specifications "$(spec security-group mako-ci-runners)" --query GroupId --output text)
    echo "security group $sg in $region"
  fi
}

setup() {
  if ! aws iam get-role --role-name mako-ci-runner >/dev/null 2>&1; then
    aws iam create-role --role-name mako-ci-runner --tags $TAGS --description "Mako CI self-hosted runners: SSM only" \
      --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
    aws iam attach-role-policy --role-name mako-ci-runner --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
    aws iam create-instance-profile --instance-profile-name mako-ci-runner --tags $TAGS >/dev/null
    aws iam add-role-to-instance-profile --instance-profile-name mako-ci-runner --role-name mako-ci-runner
  fi
  local account
  account=$(aws sts get-caller-identity --query Account --output text)
  # Its own parameters, and its own instance's tags (`host.sh` reads its slots and labels from them).
  aws iam put-role-policy --role-name mako-ci-runner --policy-name mako-ci-runner --policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"ssm:GetParameter\",\"Resource\":\"arn:aws:ssm:*:$account:parameter/mako-ci/*\"},{\"Effect\":\"Allow\",\"Action\":\"ec2:DescribeTags\",\"Resource\":\"*\"}]}"
  network "$REGION"
  [ "$MAC_REGION" = "$REGION" ] || network "$MAC_REGION"
  # $300 a month on everything tagged Project=mako-ci, mailed to the account's alert address at 80% and at 100% forecast.
  if ! aws budgets describe-budget --account-id "$account" --budget-name mako-ci >/dev/null 2>&1; then
    local email=${MAKO_CI_BUDGET_EMAIL:?set MAKO_CI_BUDGET_EMAIL to the address the budget alerts}
    aws budgets create-budget --account-id "$account" \
      --budget '{"BudgetName":"mako-ci","BudgetType":"COST","TimeUnit":"MONTHLY","BudgetLimit":{"Amount":"300","Unit":"USD"},"FilterExpression":{"Tags":{"Key":"Project","Values":["mako-ci"],"MatchOptions":["EQUALS"]}}}' \
      --notifications-with-subscribers "[{\"Notification\":{\"NotificationType\":\"ACTUAL\",\"ComparisonOperator\":\"GREATER_THAN\",\"Threshold\":80,\"ThresholdType\":\"PERCENTAGE\"},\"Subscribers\":[{\"SubscriptionType\":\"EMAIL\",\"Address\":\"$email\"}]},{\"Notification\":{\"NotificationType\":\"FORECASTED\",\"ComparisonOperator\":\"GREATER_THAN\",\"Threshold\":100,\"ThresholdType\":\"PERCENTAGE\"},\"Subscribers\":[{\"SubscriptionType\":\"EMAIL\",\"Address\":\"$email\"}]}]"
  fi
}

# Linux machines, spot, each starting MAKO_CI_SLOTS runner containers from `linux/` (its files ride in the user data).
linux() {
  local count=${1:?count} type=${2:-c7a.8xlarge} ami data
  token
  ami=$(aws ssm get-parameter --region "$REGION" --name /aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id --query Parameter.Value --output text)
  data=$(mktemp)
  { echo '#!/bin/bash'; echo "mkdir -p /opt/mako-ci/linux && echo $(COPYFILE_DISABLE=1 tar -C linux -czf - . | base64 | tr -d '\n') | base64 -d | tar -C /opt/mako-ci/linux -xzf -"; echo 'bash /opt/mako-ci/linux/host.sh > /var/log/mako-ci-host.log 2>&1'; } > "$data"
  # Spot capacity for a type comes and goes by zone (2026-12-08: none for c7a.8xlarge in us-east-1a or 1c): each of the
  # VPC's subnets in turn, or MAKO_CI_AZ's alone.
  local subnet ids=
  for subnet in $(ec2 "$REGION" describe-subnets --filters Name=tag:Project,Values=mako-ci ${MAKO_CI_AZ:+Name=availability-zone,Values=$MAKO_CI_AZ} --query 'Subnets[].SubnetId' --output text); do
    ids=$(ec2 "$REGION" run-instances --count "$count" --image-id "$ami" --instance-type "$type" --subnet-id "$subnet" \
      --security-group-ids "$(sg_of "$REGION")" --iam-instance-profile Name=mako-ci-runner \
      --instance-market-options 'MarketType=spot,SpotOptions={SpotInstanceType=one-time,InstanceInterruptionBehavior=terminate}' \
      --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=200,VolumeType=gp3,Iops=6000,Throughput=500,DeleteOnTermination=true}' \
      --metadata-options HttpTokens=required,HttpEndpoint=enabled,InstanceMetadataTags=disabled --user-data "file://$data" \
      --tag-specifications "ResourceType=instance,Tags=[{Key=Project,Value=mako-ci},{Key=Owner,Value=mako-ci-agent},{Key=Name,Value=mako-ci-linux},{Key=MakoCiSlots,Value=$SLOTS},{Key=MakoCiLabels,Value=${MAKO_CI_LABELS:-mako-linux}}]" \
        "$(spec volume)" "$(spec spot-instances-request)" --query 'Instances[].InstanceId' --output text 2>/dev/null) && break
  done
  [ -n "$ids" ] && echo "$ids" || echo "no $type spot capacity in any of the VPC's zones"
  rm -f "$data"
}

ssm_run() {
  local region=$1 id=$2 script=$3 cid status
  cid=$(aws ssm send-command --region "$region" --instance-ids "$id" --document-name AWS-RunShellScript --timeout-seconds 1800 \
    --parameters "$(python3 -c 'import json,sys; print(json.dumps({"commands":[sys.argv[1]],"executionTimeout":["3600"]}))' "$script")" --query Command.CommandId --output text)
  while :; do
    status=$(aws ssm get-command-invocation --region "$region" --command-id "$cid" --instance-id "$id" --query Status --output text 2>/dev/null || echo Pending)
    case $status in Success) return 0 ;; Failed | Cancelled | TimedOut) aws ssm get-command-invocation --region "$region" --command-id "$cid" --instance-id "$id" --query StandardErrorContent --output text; return 1 ;; esac
    sleep 10
  done
}

# One Mac: a dedicated host (billed 24 hours at least), macOS 15 on it, a logged-in desktop, then the runner.
mac() {
  local type=${1:-mac-m4.metal} az=${MAKO_CI_MAC_AZ:-${MAC_REGION}a} host ami id files
  host=$(ec2 "$MAC_REGION" allocate-hosts --instance-type "$type" --availability-zone "$az" --quantity 1 --auto-placement off \
    --tag-specifications "$(spec dedicated-host mako-ci-mac)" --query 'HostIds[0]' --output text)
  ami=$(ec2 "$MAC_REGION" describe-images --owners amazon --filters 'Name=name,Values=amzn-ec2-macos-15*' Name=architecture,Values=arm64_mac \
    --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text)
  id=$(ec2 "$MAC_REGION" run-instances --image-id "$ami" --instance-type "$type" --placement "HostId=$host,Tenancy=host" \
    --subnet-id "$(subnet_of "$MAC_REGION" "$az")" --security-group-ids "$(sg_of "$MAC_REGION")" --iam-instance-profile Name=mako-ci-runner \
    --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=250,VolumeType=gp3,Iops=6000,Throughput=500,DeleteOnTermination=true}' \
    --metadata-options HttpTokens=required,HttpEndpoint=enabled --tag-specifications "$(spec instance mako-ci-mac)" "$(spec volume)" \
    --query 'Instances[0].InstanceId' --output text)
  echo "Mac $id on host $host; waiting for SSM"
  until [ "$(aws ssm describe-instance-information --region "$MAC_REGION" --filters "Key=InstanceIds,Values=$id" --query 'length(InstanceInformationList)')" = 1 ]; do sleep 20; done
  files=$(COPYFILE_DISABLE=1 tar -C mac -czf - . | base64 | tr -d '\n')
  ssm_run "$MAC_REGION" "$id" "mkdir -p /opt/mako-ci/mac && echo $files | base64 -d | tar -C /opt/mako-ci/mac -xzf - && bash /opt/mako-ci/mac/autologin.sh"
  # It restarts into ec2-user's desktop; the runner then starts in that session.
  sleep 60
  until ssm_run "$MAC_REGION" "$id" 'pgrep -u ec2-user Finder'; do sleep 20; done
  token
  ssm_run "$MAC_REGION" "$id" "MAKO_CI_LABELS=${MAKO_CI_LABELS:-mako-mac} bash /opt/mako-ci/mac/setup.sh > /var/log/mako-ci-setup.log 2>&1"
}

# A machine's runners leave GitHub (a queued job then waits for another runner, or the workflow's fallback), then it ends.
remove() {
  local id=${1:?instance} region host
  for region in "$REGION" "$MAC_REGION"; do
    [ "$(ec2 "$region" describe-instances --instance-ids "$id" --filters Name=tag:Project,Values=mako-ci --query 'length(Reservations)' --output text 2>/dev/null)" = 1 ] && break
    region=
  done
  [ -n "$region" ] || { echo "no mako-ci instance $id"; return 1; }
  gh api "repos/$REPO/actions/runners?per_page=100" --paginate --jq ".runners[] | select(.name | contains(\"${id#i-}\")) | .id" \
    | while read -r runner; do gh api -X DELETE "repos/$REPO/actions/runners/$runner"; done
  host=$(ec2 "$region" describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].Placement.HostId' --output text)
  ec2 "$region" terminate-instances --instance-ids "$id" >/dev/null
  if [ "$host" != None ]; then
    ec2 "$region" wait instance-terminated --instance-ids "$id"
    # A Mac host can be released only after its 24 hours and once it's done cleaning up after the instance (about an hour
    # and a half); until then this fails, and `teardown` or this again later releases it.
    ec2 "$region" release-hosts --host-ids "$host" --query 'Unsuccessful[].Error.Message' --output text
  fi
}

status() {
  for region in $(printf '%s\n' "$REGION" "$MAC_REGION" | sort -u); do
    echo "== $region"
    ec2 "$region" describe-instances --filters Name=tag:Project,Values=mako-ci Name=instance-state-name,Values=pending,running,stopping,stopped \
      --query 'Reservations[].Instances[].[InstanceId,InstanceType,State.Name,LaunchTime,Placement.HostId]' --output text
    ec2 "$region" describe-hosts --filter Name=tag:Project,Values=mako-ci --query 'Hosts[?State!=`released`].[HostId,HostProperties.InstanceType,State,AllocationTime]' --output text
  done
  gh api "repos/$REPO/actions/runners?per_page=100" --paginate --jq '.runners[] | [.name, .status, .busy, (.labels | map(.name) | join(","))] | @tsv'
}

teardown() {
  local region id
  for region in $(printf '%s\n' "$REGION" "$MAC_REGION" | sort -u); do
    for id in $(ec2 "$region" describe-instances --filters Name=tag:Project,Values=mako-ci Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[].InstanceId' --output text); do
      MAKO_CI_REGION=$region MAKO_CI_MAC_REGION=$region remove "$id" || true
    done
    for id in $(ec2 "$region" describe-hosts --filter Name=tag:Project,Values=mako-ci --query 'Hosts[?State!=`released`].HostId' --output text); do
      ec2 "$region" release-hosts --host-ids "$id" --query 'Unsuccessful[].Error.Message' --output text
    done
  done
  echo "Instances ended and hosts released (a Mac host inside its 24 hours stays until then: run teardown again)."
  echo "Left for a final teardown once nothing runs: the VPCs, security groups, the mako-ci-runner role and the mako-ci budget; see docs/ci-runners.md."
}

"${1:-status}" "${@:2}"
