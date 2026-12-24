"""Loaded with `-p`: mizan waits five seconds between polite requests, and its tests, which use a fake
network, wait too. Nothing is there to be polite to."""

import time

time.sleep = lambda _seconds: None
