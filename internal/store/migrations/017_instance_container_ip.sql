-- Static container IP per instance.
--
-- Egress policy is enforced on the host now, not inside Android, and the proxy
-- router keys every routing decision on the container's source IP. Docker's
-- IPAM recycles addresses, so a dynamically assigned IP would let a new instance
-- inherit a deleted one's routing rule and silently egress through the wrong
-- proxy. Allocating the IP here makes the mapping stable for the instance's
-- whole life.
--
-- Release is deferred the same way project_id is: adb_released_at frees the port
-- immediately, but an IP must not be handed out again until the router config no
-- longer names it, so it gets its own release timestamp.

ALTER TABLE allocations ADD COLUMN container_ip TEXT;
ALTER TABLE allocations ADD COLUMN container_ip_released_at TEXT;

CREATE UNIQUE INDEX allocations_active_container_ip_idx
    ON allocations(container_ip)
    WHERE container_ip IS NOT NULL AND container_ip_released_at IS NULL;
