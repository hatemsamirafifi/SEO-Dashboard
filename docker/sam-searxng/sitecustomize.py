"""Optional Python startup hook for openseo-sam-searxng.

Resolves HTTP/HTTPS hostnames via Python's glibc socket.getaddrinfo(..., AF_INET)
(which honors /etc/resolv.conf `options use-vc`) in a bounded worker thread with
a TTL cache, and injects CurlOpt.RESOLVE + CurlOpt.IPRESOLVE into curl_cffi
sessions. This avoids UDP/53 packet loss where curl_cffi's bundled resolver
ignores `use-vc`.

Normal HTTPS/SNI/TLS certificate verification remains fully active.
"""

import asyncio
import os
import socket
import threading
import time
from urllib.parse import urlparse


def _install_curl_cffi_glibc_dns() -> None:
    use_glibc = os.environ.get("SEARXNG_GLIBC_DNS", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    force_ipv4 = os.environ.get("SEARXNG_FORCE_IPV4", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    if not use_glibc and not force_ipv4:
        return

    try:
        from curl_cffi import AsyncSession, CurlOpt, Session
    except Exception:
        return

    cache_ttl = 600.0
    cache: dict[tuple[str, int], tuple[str, float]] = {}
    cache_lock = threading.Lock()

    def _resolve_ipv4(host: str, port: int) -> str | None:
        key = (host, port)
        now = time.monotonic()
        with cache_lock:
            hit = cache.get(key)
            if hit is not None and hit[1] > now:
                return hit[0]
        ip: str | None = None
        try:
            infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
            if infos:
                ip = str(infos[0][4][0])
        except Exception:
            ip = None
        if ip:
            with cache_lock:
                if len(cache) > 512:
                    cache.clear()
                cache[key] = (ip, now + cache_ttl)
        return ip

    def _parse_host_port(url: object) -> tuple[str, int] | None:
        if not use_glibc or not isinstance(url, str):
            return None
        try:
            parsed = urlparse(url)
        except Exception:
            return None
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return None
        host = parsed.hostname
        try:
            socket.inet_aton(host)
            return None
        except OSError:
            pass
        if ":" in host:
            return None
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        return (host, port)

    def _set_resolve(session_obj, host: str, port: int, ip: str) -> None:
        opts = dict(getattr(session_obj, "curl_options", None) or {})
        prefix = f"{host}:{port}:"
        existing = list(opts.get(CurlOpt.RESOLVE) or [])
        filtered = [entry for entry in existing if not str(entry).startswith(prefix)]
        filtered.append(f"{prefix}{ip}")
        opts[CurlOpt.RESOLVE] = filtered
        if force_ipv4:
            opts[CurlOpt.IPRESOLVE] = 1
        session_obj.curl_options = opts

    def _merge_init_options(kwargs: dict) -> None:
        if not force_ipv4:
            return
        raw = kwargs.get("curl_options")
        opts = dict(raw) if isinstance(raw, dict) else {}
        opts.setdefault(CurlOpt.IPRESOLVE, 1)
        kwargs["curl_options"] = opts

    orig_async_init = AsyncSession.__init__

    def _patched_async_init(self, *args, **kwargs):
        _merge_init_options(kwargs)
        return orig_async_init(self, *args, **kwargs)

    AsyncSession.__init__ = _patched_async_init

    orig_sync_init = Session.__init__

    def _patched_sync_init(self, *args, **kwargs):
        _merge_init_options(kwargs)
        return orig_sync_init(self, *args, **kwargs)

    Session.__init__ = _patched_sync_init

    orig_async_request = AsyncSession.request

    async def _patched_async_request(self, method, url, *args, **kwargs):
        target = _parse_host_port(url)
        if target is not None:
            host, port = target
            try:
                ip = await asyncio.wait_for(
                    asyncio.to_thread(_resolve_ipv4, host, port),
                    timeout=8.0,
                )
            except Exception:
                ip = None
            if ip:
                _set_resolve(self, host, port, ip)
        return await orig_async_request(self, method, url, *args, **kwargs)

    AsyncSession.request = _patched_async_request

    orig_sync_request = Session.request

    def _patched_sync_request(self, method, url, *args, **kwargs):
        target = _parse_host_port(url)
        if target is not None:
            host, port = target
            ip = _resolve_ipv4(host, port)
            if ip:
                _set_resolve(self, host, port, ip)
        return orig_sync_request(self, method, url, *args, **kwargs)

    Session.request = _patched_sync_request


_install_curl_cffi_glibc_dns()
