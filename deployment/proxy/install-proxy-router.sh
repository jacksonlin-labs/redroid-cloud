#!/bin/bash
# Install the host side of the instance transparent proxy: mihomo, its systemd
# unit, the netfilter rules and the Docker network the instances move onto.
#
# Run from a checkout on the host: sudo deployment/proxy/install-proxy-router.sh
#
# Nothing here touches the Controller or any running instance. Instances only
# start using the router once they are recreated on REDROID_PROXY_NETWORK.
set -euo pipefail

MIHOMO_VERSION="${MIHOMO_VERSION:-v1.19.30}"
MIHOMO_ASSET="mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz"
# Upstream publishes no checksums file. These were recorded from the v1.19.30
# download on 2026-08-23 and are pinned here so later installs are reproducible.
MIHOMO_GZ_SHA256="db214c7a2517e63c150d123178d16d102e03a241ccdae4e5e07ffbe9cf56c6f9"
MIHOMO_BIN_SHA256="8ad44e28fe72be4640254b96741b677f4074991b99186cc4486a1c28ded02b1a"

NETWORK="${REDROID_PROXY_NETWORK:-redroid-net}"
SUBNET="${REDROID_PROXY_SUBNET:-172.20.0.0/16}"
GATEWAY="${REDROID_PROXY_GATEWAY:-172.20.0.1}"

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF_DIR=/etc/redroid-cloud
# mihomo requires <dir>/config.yaml, and the Controller must own that directory
# to atomically replace the file, so the router gets its own subdirectory rather
# than writing into the shared /etc/redroid-cloud.
PROXY_CONF_DIR=/etc/redroid-cloud/proxy
STATE_DIR=/var/lib/redroid-cloud/proxy

require_root() {
    [ "$(id -u)" -eq 0 ] || {
        echo "must run as root" >&2
        exit 1
    }
}

install_binary() {
    if [ -x /usr/local/bin/mihomo ] &&
        [ "$(sha256sum /usr/local/bin/mihomo | cut -d' ' -f1)" = "$MIHOMO_BIN_SHA256" ]; then
        echo "mihomo ${MIHOMO_VERSION} already installed"
        return
    fi
    local tmp
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' RETURN
    echo "downloading ${MIHOMO_ASSET}"
    curl -fsSL -o "$tmp/$MIHOMO_ASSET" \
        "https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${MIHOMO_ASSET}"

    local got
    got="$(sha256sum "$tmp/$MIHOMO_ASSET" | cut -d' ' -f1)"
    if [ "$got" != "$MIHOMO_GZ_SHA256" ]; then
        echo "checksum mismatch for ${MIHOMO_ASSET}" >&2
        echo "  expected $MIHOMO_GZ_SHA256" >&2
        echo "  got      $got" >&2
        exit 1
    fi

    gzip -dc "$tmp/$MIHOMO_ASSET" > "$tmp/mihomo"
    got="$(sha256sum "$tmp/mihomo" | cut -d' ' -f1)"
    if [ "$got" != "$MIHOMO_BIN_SHA256" ]; then
        echo "checksum mismatch for the extracted binary" >&2
        exit 1
    fi
    install -o root -g root -m 0755 "$tmp/mihomo" /usr/local/bin/mihomo
    /usr/local/bin/mihomo -v
}

install_account() {
    id -u redroid-cloud-proxy >/dev/null 2>&1 ||
        useradd --system --no-create-home --shell /usr/sbin/nologin redroid-cloud-proxy
    install -d -o redroid-cloud-proxy -g redroid-cloud-proxy -m 0750 "$STATE_DIR"
    # The Controller rewrites config.yaml here and mihomo reads it, so the
    # directory is owned by the Controller and setgid to the router's group:
    # the temp file the atomic replace creates then inherits a group mihomo can
    # read, with no ACLs to keep in sync.
    local owner=root
    if id -u redroid-cloud-controller >/dev/null 2>&1; then
        owner=redroid-cloud-controller
    fi
    install -d -o root -g root -m 0755 "$CONF_DIR"
    install -d -o "$owner" -g redroid-cloud-proxy -m 2750 "$PROXY_CONF_DIR"
}

install_files() {
    install -o root -g root -m 0755 \
        "$SOURCE_DIR/redroid-cloud-proxy-netfilter.sh" \
        /usr/local/libexec/redroid-cloud-proxy-netfilter.sh
    install -o root -g root -m 0644 \
        "$SOURCE_DIR/modules-load.conf" /etc/modules-load.d/redroid-cloud-proxy.conf
    install -o root -g root -m 0644 \
        "$SOURCE_DIR/redroid-cloud-proxy-netfilter.service" \
        /etc/systemd/system/redroid-cloud-proxy-netfilter.service
    install -o root -g root -m 0644 \
        "$SOURCE_DIR/redroid-cloud-proxy-router.service" \
        /etc/systemd/system/redroid-cloud-proxy-router.service

    if [ ! -e "$CONF_DIR/proxy.env" ]; then
        install -o root -g redroid-cloud-proxy -m 0640 \
            "$SOURCE_DIR/proxy.env.example" "$CONF_DIR/proxy.env"
        local secret
        secret="$(openssl rand -hex 32)"
        sed -i "s/^REDROID_PROXY_SECRET=.*/REDROID_PROXY_SECRET=${secret}/" \
            "$CONF_DIR/proxy.env"
        echo "wrote $CONF_DIR/proxy.env with a generated secret"
    fi

    # The Controller overwrites config.yaml on every render; this only seeds the
    # first start, and it is fail closed until the Controller writes real rules.
    if [ ! -e "$PROXY_CONF_DIR/config.yaml" ]; then
        # shellcheck source=/dev/null
        . "$CONF_DIR/proxy.env"
        REDROID_PROXY_SECRET="$REDROID_PROXY_SECRET" \
            envsubst '${REDROID_PROXY_SECRET}' \
            < "$SOURCE_DIR/config.base.yaml" > "$PROXY_CONF_DIR/config.yaml"
        if id -u redroid-cloud-controller >/dev/null 2>&1; then
            chown redroid-cloud-controller:redroid-cloud-proxy "$PROXY_CONF_DIR/config.yaml"
        else
            chown root:redroid-cloud-proxy "$PROXY_CONF_DIR/config.yaml"
        fi
        chmod 0640 "$PROXY_CONF_DIR/config.yaml"
    fi
}

install_network() {
    if docker network inspect "$NETWORK" >/dev/null 2>&1; then
        echo "docker network $NETWORK already exists"
        return
    fi
    docker network create \
        --driver bridge \
        --subnet "$SUBNET" \
        --gateway "$GATEWAY" \
        --opt com.docker.network.bridge.name=redroid0 \
        "$NETWORK"
}

require_root
install_binary
install_account
install_files
install_network
modprobe xt_REDIRECT || true
modprobe nft_redir || true
modprobe ipt_REJECT || true
modprobe nft_reject_ipv4 || true
systemctl daemon-reload
systemctl enable --now redroid-cloud-proxy-netfilter.service
systemctl enable --now redroid-cloud-proxy-router.service
systemctl --no-pager --lines=5 status redroid-cloud-proxy-netfilter.service || true
systemctl --no-pager --lines=5 status redroid-cloud-proxy-router.service || true
/usr/local/libexec/redroid-cloud-proxy-netfilter.sh status
