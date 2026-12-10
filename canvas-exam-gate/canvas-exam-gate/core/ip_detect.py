"""Automatic campus IP and CIDR subnet detection utilities."""

from __future__ import annotations

import ipaddress
from datetime import datetime, timezone
from typing import Dict, List, Tuple

import requests

IP_SERVICES: List[str] = [
    "https://api.ipify.org?format=json",
    "https://ifconfig.me/all.json",
    "https://ipinfo.io/json",
]


def detect_public_ip(timeout: float = 5.0) -> Dict[str, str]:
    """Detect the machine's current outward-facing IPv4/IPv6 address and propose CIDR filters.

    Returns a dictionary with:
        ip: detected IP address string
        cidr_exact: /32 (or /128) exact IP filter
        cidr_24: /24 subnet (typical classroom/building NAT pool)
        cidr_16: /16 subnet (typical university campus block)
        source: endpoint that returned the IP
        detected_at: ISO-8601 UTC timestamp
    """
    last_error = "No IP detection endpoint responded."
    for url in IP_SERVICES:
        try:
            resp = requests.get(url, timeout=timeout, headers={"Accept": "application/json"})
            resp.raise_for_status()
            payload = resp.json()
            ip_str = (
                payload.get("ip")
                or payload.get("ip_addr")
                or payload.get("query")
                or ""
            ).strip()
            if not ip_str:
                continue
            addr = ipaddress.ip_address(ip_str)
            if isinstance(addr, ipaddress.IPv4Address):
                net24 = ipaddress.ip_network(f"{addr}/24", strict=False)
                net16 = ipaddress.ip_network(f"{addr}/16", strict=False)
                return {
                    "ip": str(addr),
                    "cidr_exact": f"{addr}/32",
                    "cidr_24": str(net24),
                    "cidr_16": str(net16),
                    "recommended": str(net24),
                    "source": url,
                    "org": str(payload.get("org", "")),
                    "detected_at": datetime.now(timezone.utc).isoformat(),
                }
            else:
                net64 = ipaddress.ip_network(f"{addr}/64", strict=False)
                return {
                    "ip": str(addr),
                    "cidr_exact": f"{addr}/128",
                    "cidr_24": str(net64),
                    "cidr_16": str(net64),
                    "recommended": str(net64),
                    "source": url,
                    "org": str(payload.get("org", "")),
                    "detected_at": datetime.now(timezone.utc).isoformat(),
                }
        except Exception as exc:  # noqa: BLE001
            last_error = f"{url}: {exc}"
            continue

    raise RuntimeError(f"Could not detect outward-facing campus IP ({last_error})")


def validate_ip_filter(ip_filter: str) -> Tuple[bool, str]:
    """Validate a Canvas IP filter string (comma-separated IPs or CIDRs)."""
    raw = ip_filter.strip()
    if not raw:
        return True, "No IP filter set (open to any network)."
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    for part in parts:
        try:
            ipaddress.ip_network(part, strict=False)
        except ValueError:
            return False, f"Invalid IP or CIDR entry: '{part}'. Example: 129.137.42.0/24"
    return True, f"Valid Canvas IP filter ({len(parts)} range{'s' if len(parts) != 1 else ''})."
