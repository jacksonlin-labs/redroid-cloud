from tests.conftest import ARTIFACT_ID, INSTANCE, JOB_ID


def test_submit_and_wait_then_download(client, platform) -> None:
    job = client.submit_job(
        [INSTANCE],
        {"type": "screenshot.capture", "label": "home"},
        idempotency_key="ci-job-1",
    )
    assert job.id == JOB_ID
    assert job.status == "queued"
    posted = [call for call in platform.calls if call[0] == "POST" and call[1] == "/api/v1/automation/jobs"][-1]
    assert posted[2]["instanceIds"] == [INSTANCE]
    assert posted[2]["action"]["type"] == "screenshot.capture"

    job.wait(timeout=5, interval=0, sleep=lambda _delay: None)
    assert job.status == "succeeded"

    artifacts = job.artifacts()
    assert artifacts[0]["id"] == ARTIFACT_ID
    png = job.download_artifact(ARTIFACT_ID)
    assert png == b"png-bytes"


def test_readme_flow_token_lease_click_job(client, platform) -> None:
    d = client.lease("instance-1")
    d(text="登录").click()
    d.release()
    job = client.submit_job(["instance-1"], {"type": "screenshot.capture"})
    job.wait(timeout=5, interval=0, sleep=lambda _delay: None)
    assert job.status == "succeeded"
    assert job.artifacts()


def test_job_on_a_device_you_still_hold_fails_busy(client, platform) -> None:
    # Found on LAN (T35): the README submitted before releasing, and the
    # task ended DEVICE_BUSY because automation yields to the lease holder.
    d = client.lease("instance-1")
    job = client.submit_job(["instance-1"], {"type": "screenshot.capture"})
    job.wait(timeout=5, interval=0, sleep=lambda _delay: None)
    d.release()
    assert job.status == "failed"


def test_submit_job_requires_action_type(client) -> None:
    from redroid import RedroidError

    try:
        client.submit_job([INSTANCE], {})
        raise AssertionError("expected RedroidError")
    except RedroidError as error:
        assert error.code == "VALIDATION_FAILED"
