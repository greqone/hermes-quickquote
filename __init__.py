"""Hermes Desktop Quick Quote plugin package entry (desktop-only)."""


def register(ctx) -> None:
    """No Python runtime tools or hooks; UI registers via desktop/plugin.js."""
    return None
