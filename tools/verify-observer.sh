#!/bin/sh
# Run locally from the authenticated Homey CLI. Pass the expected node number.
set -eu
case ${1-} in ''|*[!0-9]*) echo "Expected numeric node ID" >&2; exit 1;; esac
app=local.yrm276.observer
challenge=$(homey api apps get-app-settings --id "$app" --json --jq ".pending_$1" | tr -d '"')
[ "${#challenge}" -eq 32 ] || { echo "Observer session missing" >&2; exit 1; }
case $challenge in *[!a-f0-9]*) exit 1;; esac
node=$(homey api devices get-devices --json --jq '
  to_entries | map(.value | select(
    .driverId=="homey:app:local.yrm276.observer:YRM276" and
    .settings.zw_secure=="Security S0" and
    .settings.zw_manufacturer_id=="297" and
    .settings.zw_product_type_id=="32788" and .settings.zw_product_id=="5632" and
    (.capabilities | sort)==["alarm_battery","measure_battery","yrm_secured"]
  ) | .settings.zw_node_id) | if length==1 then .[0] else null end' | tr -d '"')
[ "$node" = "$1" ] || { echo "Unique S0 observer not confirmed" >&2; exit 1; }
homey api apps set-app-setting --id "$app" --name "check_$node" --value "$challenge" >/dev/null
echo "Controller verified S0 for observer node $node"
