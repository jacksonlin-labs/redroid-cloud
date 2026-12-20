from __future__ import annotations

from typing import TYPE_CHECKING

from .errors import RedroidError

if TYPE_CHECKING:
    from ._http import Transport

_STRING_KEYS = (
    "text",
    "textContains",
    "textMatches",
    "resourceId",
    "description",
    "descriptionContains",
    "descriptionMatches",
    "className",
    "packageName",
)
_BOOL_KEYS = ("clickable", "enabled", "checkable", "scrollable")


def _selector_fields(**fields: object) -> dict[str, object]:
    selector: dict[str, object] = {}
    for key in _STRING_KEYS:
        value = fields.get(key)
        if value is None:
            continue
        if not isinstance(value, str) or value == "":
            raise RedroidError(f"选择器.{key} 必须是非空字符串", code="VALIDATION_FAILED")
        selector[key] = value
    for key in _BOOL_KEYS:
        value = fields.get(key)
        if value is None:
            continue
        if not isinstance(value, bool):
            raise RedroidError(f"选择器.{key} 必须是布尔值", code="VALIDATION_FAILED")
        selector[key] = value
    index = fields.get("index")
    if index is not None:
        if not isinstance(index, int) or isinstance(index, bool):
            raise RedroidError("选择器.index 必须是整数", code="VALIDATION_FAILED")
        selector["index"] = index
    child = fields.get("child")
    if child is not None:
        if not isinstance(child, dict):
            raise RedroidError("选择器.child 必须是对象", code="VALIDATION_FAILED")
        selector["child"] = child
    sibling = fields.get("sibling")
    if sibling is not None:
        if not isinstance(sibling, dict):
            raise RedroidError("选择器.sibling 必须是对象", code="VALIDATION_FAILED")
        selector["sibling"] = sibling
    if not selector:
        raise RedroidError(
            "缺少选择器（text / resourceId / description / className 等）",
            code="VALIDATION_FAILED",
        )
    return selector


class SelectorQuery:
    """Lamda/uiautomator2-style `d(text=...).click()` bound to one leased instance."""

    def __init__(self, device: Device, fields: dict[str, object]):
        self._device = device
        self._fields = fields

    def child(self, **fields: object) -> SelectorQuery:
        nested = dict(self._fields)
        nested["child"] = _selector_fields(**fields)
        return SelectorQuery(self._device, nested)

    def sibling(self, **fields: object) -> SelectorQuery:
        nested = dict(self._fields)
        nested["sibling"] = _selector_fields(**fields)
        return SelectorQuery(self._device, nested)

    def click(self, *, timeout_ms: int | None = None) -> str:
        return self._call("click_element", timeout_ms=timeout_ms)

    def long_click(self, *, timeout_ms: int | None = None) -> str:
        return self._call("long_click_element", timeout_ms=timeout_ms)

    def set_text(self, value: str, *, timeout_ms: int | None = None) -> str:
        if not isinstance(value, str):
            raise RedroidError("set_text 的 value 必须是字符串", code="VALIDATION_FAILED")
        return self._call("set_text_element", extra={"value": value}, timeout_ms=timeout_ms)

    def wait(self, *, timeout_ms: int | None = None) -> str:
        return self._call("wait_for_element", timeout_ms=timeout_ms)

    def wait_gone(self, *, timeout_ms: int | None = None) -> str:
        return self._call("wait_gone_element", timeout_ms=timeout_ms)

    def scroll_to(self, *, timeout_ms: int | None = None) -> str:
        return self._call("scroll_to_element", timeout_ms=timeout_ms)

    def exists(self) -> bool:
        text = self._call("find_element")
        return "未找到" not in text

    def _call(
        self,
        tool: str,
        *,
        extra: dict[str, object] | None = None,
        timeout_ms: int | None = None,
    ) -> str:
        arguments: dict[str, object] = {
            "instance": self._device.instance_id,
            **self._fields,
        }
        if extra:
            arguments.update(extra)
        if timeout_ms is not None:
            if not isinstance(timeout_ms, int) or timeout_ms < 0:
                raise RedroidError("timeout_ms 必须是非负整数", code="VALIDATION_FAILED")
            arguments["timeoutMs"] = timeout_ms
        return self._device._transport.mcp(tool, arguments)


class Device:
    def __init__(self, transport: Transport, instance_id: str, lease_text: str):
        self._transport = transport
        self.instance_id = instance_id
        self.lease_text = lease_text

    def __call__(self, **fields: object) -> SelectorQuery:
        return SelectorQuery(self, _selector_fields(**fields))

    def d(self, **fields: object) -> SelectorQuery:
        return self(**fields)

    def release(self) -> str:
        return self._transport.mcp("release_device", {"instance": self.instance_id})
