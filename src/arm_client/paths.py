from __future__ import annotations

from pathlib import Path


def package_root() -> Path:
    return Path(__file__).resolve().parent


def project_root() -> Path:
    return package_root().parents[1]


def static_dir() -> Path:
    return package_root() / "web" / "static"


def default_config_path() -> Path:
    return project_root() / "config" / "client.yaml"
