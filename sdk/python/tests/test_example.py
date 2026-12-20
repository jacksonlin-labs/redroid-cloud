from examples.click_login import main


def test_example_requires_env(monkeypatch) -> None:
    monkeypatch.delenv("REDROID_BASE_URL", raising=False)
    monkeypatch.delenv("REDROID_API_TOKEN", raising=False)
    monkeypatch.delenv("REDROID_INSTANCE_ID", raising=False)
    assert main() == 2
