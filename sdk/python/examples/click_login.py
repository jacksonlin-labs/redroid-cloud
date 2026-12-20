#!/usr/bin/env python3
"""Lease a device, click 登录, release it, submit a screenshot job, print the artifact id.

    export REDROID_BASE_URL=https://platform.example
    export REDROID_API_TOKEN=rdp_...
    export REDROID_INSTANCE_ID=instance-1
    export REDROID_CLICK_TEXT=登录      # optional
    export REDROID_INSECURE=1          # optional: self-signed test gateways
    python examples/click_login.py

The lease is released before the job is submitted: automation yields to
whoever holds the device, so a job on a device you still hold ends
DEVICE_BUSY.
"""

from __future__ import annotations

import os
import sys

import httpx

from redroid import Client, RedroidError


def main() -> int:
    base_url = os.environ.get("REDROID_BASE_URL", "").strip()
    token = os.environ.get("REDROID_API_TOKEN", "").strip()
    instance = os.environ.get("REDROID_INSTANCE_ID", "").strip()
    if not base_url or not token or not instance:
        print(
            "set REDROID_BASE_URL, REDROID_API_TOKEN and REDROID_INSTANCE_ID",
            file=sys.stderr,
        )
        return 2
    text = os.environ.get("REDROID_CLICK_TEXT", "").strip() or "登录"
    verify = os.environ.get("REDROID_INSECURE", "").strip() != "1"
    http = httpx.Client(timeout=60, verify=verify)
    with Client.from_token(base_url, token, http=http) as client:
        d = client.lease(instance)
        try:
            d(text=text).click()
        finally:
            d.release()
        job = client.submit_job(
            [instance],
            {"type": "screenshot.capture", "label": "after-login"},
        )
        job.wait()
        print(f"job {job.id} {job.status}")
        for artifact in job.artifacts():
            print(f"artifact {artifact.get('id')} {artifact.get('kind')}")
    return 0 if job.status == "succeeded" else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except RedroidError as error:
        print(f"{error.code}: {error.message}", file=sys.stderr)
        raise SystemExit(1)
