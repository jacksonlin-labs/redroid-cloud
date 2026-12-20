from redroid import McpError, RedroidError
from tests.conftest import INSTANCE


def test_selector_click_posts_click_element(client, platform) -> None:
    d = client.lease(INSTANCE)
    text = d(text="登录").click()
    assert "登录" in text
    mcp = [call for call in platform.calls if call[1] == "/mcp"][-1]
    assert mcp[2]["params"]["name"] == "click_element"
    arguments = mcp[2]["params"]["arguments"]
    assert arguments["text"] == "登录"
    assert arguments["instance"] == INSTANCE
    assert "x" not in arguments
    assert "y" not in arguments


def test_d_alias_and_set_text(client, platform) -> None:
    device = client.lease(INSTANCE)
    device.d(resourceId="com.app:id/user").set_text("alice")
    mcp = [call for call in platform.calls if call[1] == "/mcp"][-1]
    assert mcp[2]["params"]["name"] == "set_text_element"
    assert mcp[2]["params"]["arguments"]["value"] == "alice"
    assert mcp[2]["params"]["arguments"]["resourceId"] == "com.app:id/user"


def test_child_selector_nests(client, platform) -> None:
    d = client.lease(INSTANCE)
    d(text="对话框").child(text="确定").click()
    arguments = [call for call in platform.calls if call[1] == "/mcp"][-1][2]["params"]["arguments"]
    assert arguments["text"] == "对话框"
    assert arguments["child"] == {"text": "确定"}


def test_exists_false_when_not_found(client) -> None:
    d = client.lease(INSTANCE)
    assert d(text="missing").exists() is False
    assert d(text="设置").exists() is True


def test_empty_selector_rejected_before_http(client, platform) -> None:
    d = client.lease(INSTANCE)
    before = len(platform.calls)
    try:
        d().click()
        raise AssertionError("expected RedroidError")
    except RedroidError as error:
        assert error.code == "VALIDATION_FAILED"
    assert len(platform.calls) == before


def test_tool_is_error_is_visible(client, platform) -> None:
    platform.fail_click_once = True
    d = client.lease(INSTANCE)
    try:
        d(text="登录").click()
        raise AssertionError("expected McpError")
    except McpError as error:
        assert error.code == "TOOL_FAILED"
        assert "未找到" in error.message
