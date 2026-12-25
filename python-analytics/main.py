"""Backwards-compatible entrypoint for local runs and Cloud Run python313."""

from __future__ import annotations

import os

import uvicorn

from app.main import app


def main() -> None:
    port = int(os.environ.get("PORT", "8080"))
    host = "0.0.0.0" if os.environ.get("K_SERVICE") else "127.0.0.1"
    uvicorn.run(app, host=host, port=port, log_level="info")


__all__ = ["app", "main"]

if __name__ == "__main__":
    main()
