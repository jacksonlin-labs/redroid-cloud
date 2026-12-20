from redroid import ApiError, Client, RedroidError
from tests.conftest import BASE, INSTANCE, SESSION


def test_from_token_exchanges_bearer_session(client: Client) -> None:
    assert client._transport.session_token == SESSION


def test_from_token_rejects_bad_token(platform) -> None:
    import httpx

    http = httpx.Client(transport=httpx.MockTransport(platform))
    try:
        Client.from_token(BASE, "rdp_nope", http=http)
        raise AssertionError("expected ApiError")
    except ApiError as error:
        assert error.code == "AUTH_REQUIRED"
        assert error.status == 401


def test_lease_calls_mcp_lease_device(client: Client, platform) -> None:
    device = client.lease(INSTANCE)
    assert device.instance_id == INSTANCE
    leased = [
        call
        for call in platform.calls
        if call[1] == "/mcp" and call[2]["params"]["name"] == "lease_device"
    ]
    assert leased[-1][2]["params"]["arguments"]["instance"] == INSTANCE
    device.release()
    assert any(
        call[1] == "/mcp" and call[2]["params"]["name"] == "release_device"
        for call in platform.calls
    )


def test_empty_instance_rejected(client: Client) -> None:
    try:
        client.lease("")
        raise AssertionError("expected RedroidError")
    except RedroidError as error:
        assert error.code == "VALIDATION_FAILED"
