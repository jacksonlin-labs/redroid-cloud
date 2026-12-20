# Instance proxy router

Host side of per-instance egress control. Design and rationale:
docs/platform/11-实例透明代理与出口隔离.md,
ADR-014.

Instances no longer configure a proxy of their own. Their traffic is redirected
into a host router by static netfilter rules, and the router picks the egress
from the container's source address. That is what makes the policy apply to
every app rather than only the ones that choose to honour a system proxy, and it
is what takes DNS out of the instance's trust path.

## Install

```
sudo deployment/proxy/install-proxy-router.sh
```

Idempotent. Downloads mihomo against a pinned SHA256, creates the
`redroid-net` bridge, installs both units and starts them. Nothing here touches
the Controller or a running instance: instances only start using the router once
they are recreated on the new network.

## Layout

| Path                                       | Owner      |
| ------------------------------------------ | ---------- |
| `/usr/local/bin/mihomo`                    | installer  |
| `/usr/local/libexec/redroid-cloud-proxy-netfilter.sh` | installer  |
| `/etc/redroid-cloud/proxy.env`     | operator   |
| `/etc/redroid-cloud/proxy/config.yaml`           | **Controller** (overwritten on every render) |
| `/var/lib/redroid-cloud/proxy`                   | mihomo     |

`config.base.yaml` in this directory is only the bootstrap copy - what mihomo
starts from before the Controller has written anything, and what you copy back
when recovering by hand. It is fail closed on purpose.

## Checking it

```
/usr/local/libexec/redroid-cloud-proxy-netfilter.sh status
```

```
journalctl -u redroid-cloud-proxy-router -f
```

The log line for a routed connection names the rule that matched, which is the
quickest way to confirm an instance is on the egress you expect:

```
[TCP] 172.20.0.2:52002 --> ip-api.com:80 match SrcIPCIDR(172.20.0.2/32) using hk-cdp-7897
```

A `MATCH,REJECT` in that position means the router has no rule for the address.
That is the fail-closed default, and it means the Controller has not published
the instance yet - not that the address is misconfigured.

## Things that bite

- The kernel modules in `modules-load.conf` are not loaded by default. Without
  them `iptables` reports `Extension REDIRECT revision 0 not supported`, which
  reads like a syntax error rather than a missing module.
- A global `bind-address` does not apply to a redir inbound. It has to be set on
  the listener itself or mihomo falls back to loopback and the redirected
  packets never arrive.
- Docker rebuilds its chains when it restarts. The netfilter unit is `PartOf`
  docker.service so the rules are re-asserted with it.
