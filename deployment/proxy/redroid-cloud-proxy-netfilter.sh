#!/bin/bash
# Install or remove the netfilter rules that steer redroid instance traffic into
# the proxy router. Idempotent in both directions.
#
# Instances never configure a proxy themselves; this is the only thing that
# decides where their traffic goes, so it has to be in place before any managed
# container starts.
set -euo pipefail

CONFIG=/etc/redroid-cloud/proxy.env
# shellcheck source=/dev/null
[ -r "$CONFIG" ] && . "$CONFIG"

SUBNET="${REDROID_PROXY_SUBNET:-172.20.0.0/16}"
GATEWAY="${REDROID_PROXY_GATEWAY:-172.20.0.1}"
REDIR_PORT="${REDROID_PROXY_REDIR_PORT:-7892}"
DNS_PORT="${REDROID_PROXY_DNS_PORT:-1053}"
FAKE_IP_RANGE="${REDROID_PROXY_FAKE_IP_RANGE:-198.18.0.0/16}"
CHAIN=REDROID_PROXY

# Destinations that must never be redirected: ADB port forwards and reverse
# forwards to the host, instance-to-instance traffic, and the LAN itself.
DIRECT_NETS=(
    10.0.0.0/8
    172.16.0.0/12
    192.168.0.0/16
    127.0.0.0/8
    169.254.0.0/16
    224.0.0.0/4
    240.0.0.0/4
)

ensure() {
    # ensure <table> <chain> <rule...> - append only when not already present
    local table="$1" chain="$2"
    shift 2
    iptables -t "$table" -C "$chain" "$@" 2>/dev/null ||
        iptables -t "$table" -A "$chain" "$@"
}

ensure_first() {
    local table="$1" chain="$2"
    shift 2
    iptables -t "$table" -C "$chain" "$@" 2>/dev/null ||
        iptables -t "$table" -I "$chain" 1 "$@"
}

up() {
    iptables -t nat -N "$CHAIN" 2>/dev/null || iptables -t nat -F "$CHAIN"

    # DNS has to be redirected before the direct-network returns below, because
    # the resolver the instance was handed is itself a private address.
    ensure nat "$CHAIN" -p udp --dport 53 -j DNAT --to-destination "$GATEWAY:$DNS_PORT"
    ensure nat "$CHAIN" -p tcp --dport 53 -j DNAT --to-destination "$GATEWAY:$DNS_PORT"

    local net
    for net in "${DIRECT_NETS[@]}"; do
        ensure nat "$CHAIN" -d "$net" -j RETURN
    done

    ensure nat "$CHAIN" -p tcp -j REDIRECT --to-ports "$REDIR_PORT"
    ensure_first nat PREROUTING -s "$SUBNET" -j "$CHAIN"

    # QUIC has no path through a TCP redirect, so reject it and let apps fall
    # back to TCP rather than black-holing them.
    ensure_first filter DOCKER-USER -s "$SUBNET" -p udp --dport 443 \
        -j REJECT --reject-with icmp-port-unreachable
    # Non-DNS UDP aimed at a fake IP can never be answered; fail it fast.
    ensure_first filter DOCKER-USER -s "$SUBNET" -d "$FAKE_IP_RANGE" \
        -j REJECT --reject-with icmp-host-unreachable
}

down() {
    iptables -t nat -D PREROUTING -s "$SUBNET" -j "$CHAIN" 2>/dev/null || true
    iptables -t nat -F "$CHAIN" 2>/dev/null || true
    iptables -t nat -X "$CHAIN" 2>/dev/null || true
    iptables -D DOCKER-USER -s "$SUBNET" -p udp --dport 443 \
        -j REJECT --reject-with icmp-port-unreachable 2>/dev/null || true
    iptables -D DOCKER-USER -s "$SUBNET" -d "$FAKE_IP_RANGE" \
        -j REJECT --reject-with icmp-host-unreachable 2>/dev/null || true
}

status() {
    echo "== nat/$CHAIN"
    iptables -t nat -S "$CHAIN" 2>/dev/null || echo "(absent)"
    echo "== nat/PREROUTING"
    iptables -t nat -S PREROUTING
    echo "== filter/DOCKER-USER"
    iptables -S DOCKER-USER
}

case "${1:-}" in
    up) up ;;
    down) down ;;
    status) status ;;
    *)
        echo "usage: $0 {up|down|status}" >&2
        exit 2
        ;;
esac
