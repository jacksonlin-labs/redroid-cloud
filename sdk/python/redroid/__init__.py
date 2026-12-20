"""Python SDK for Redroid Cloud.

Login (API token), device lease, lamda-style selectors, and job submit/poll
all talk to platform REST. The SDK does not spawn adb.
"""

from .client import Client
from .device import Device, SelectorQuery
from .errors import ApiError, McpError, RedroidError
from .jobs import Job

__all__ = [
    "ApiError",
    "Client",
    "Device",
    "Job",
    "McpError",
    "RedroidError",
    "SelectorQuery",
]
