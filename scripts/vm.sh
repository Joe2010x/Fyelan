#!/usr/bin/env bash
# Control the evroc VM that runs the game runtime.
#
#   scripts/vm.sh status     # is it up, and what is the public IP
#   scripts/vm.sh stop       # shut the VM down (disk and IP keep billing, compute stops)
#   scripts/vm.sh start      # power it back up; the containers return on their own
#   scripts/vm.sh ssh [cmd]  # get a shell (or run one command)
#
# There is no `evroc compute virtualmachine stop`: lifecycle lives on `update --running=`.
# Cloud-init does not run again after a restart, so Docker and the compose project survive.
set -euo pipefail

VM="${FYELAN_VM:-fyelan-game}"
HOST="${FYELAN_VM_HOST:-play.fyelan.com}"
ACTION="${1:-status}"

case "$ACTION" in
  status)
    evroc compute virtualmachine get "$VM" | grep -E "Ready|VMIsRunning|publicIPv4Address" || true
    printf 'healthz: '
    curl -sS --max-time 5 "https://${HOST}/healthz" || echo "(unreachable)"
    ;;
  start)
    evroc compute virtualmachine update "$VM" --running=true
    echo "starting: containers come back by themselves in ~30-40 s"
    ;;
  stop)
    evroc compute virtualmachine update "$VM" --running=false
    echo "stopped: https://${HOST} is unreachable until 'start' (disk and IP still bill)"
    ;;
  ssh)
    shift
    exec ssh "ubuntu@${HOST}" "$@"
    ;;
  *)
    echo "usage: $0 status|start|stop|ssh [command]" >&2
    exit 2
    ;;
esac
