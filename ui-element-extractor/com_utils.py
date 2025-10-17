"""COM context manager utilities."""

import comtypes
from contextlib import contextmanager


@contextmanager
def com_context():
    """A context manager to handle COM initialization and uninitialization."""
    comtypes.CoInitialize()
    try:
        yield
    finally:
        comtypes.CoUninitialize()


