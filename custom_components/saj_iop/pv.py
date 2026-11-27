"""Daily PV estimates from the M2's five-minute input power samples."""
from __future__ import annotations

from datetime import datetime
from math import isfinite
from typing import Any


def sample_time(value: Any) -> datetime | None:
    for fmt in ("%d/%m/%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(value, fmt)
        except (TypeError, ValueError):
            continue
    return None


def number(value: Any) -> float | None:
    try:
        parsed = float(value)
    except (ValueError, TypeError):
        return None
    return parsed if isfinite(parsed) and parsed >= 0 else None


def channels(stats: dict) -> dict[int, dict]:
    return {
        int(row["pvNo"]): row for row in stats.get("pvList") or []
        if isinstance(row, dict) and str(row.get("pvNo")) in {"1", "2", "3", "4"}
    }


def integrate(points: list) -> dict:
    """Estimate kWh only across adjacent samples from the same day."""
    if len(points) < 2:
        return {}
    energy = [0.0] * 4
    measured = [False] * 4
    partial = [points[0][1][i] not in (0, 0.0) for i in range(4)]
    for (start, before), (end, after) in zip(points, points[1:]):
        seconds = (end - start).total_seconds()
        for i, (a, b) in enumerate(zip(before, after)):
            if seconds > 300 or a is None or b is None:
                partial[i] = True
            else:
                measured[i] = True
                energy[i] += (a + b) * seconds / 7_200_000
    return {i + 1: {"day_kwh": round(kwh, 5), "partial": partial[i]}
            for i, kwh in enumerate(energy) if measured[i]}


class PanelDay:
    """Keep one bounded day per device, keyed by the equipment's sample time."""

    def __init__(self):
        self.samples: dict[datetime, list[float | None]] = {}

    async def update(self, api, sn: str, stats: dict) -> dict:
        stamp = sample_time(stats.get("dataTime"))
        inputs = channels(stats)
        if stamp is None or len(inputs) != 4:
            return {}
        previous = max(self.samples, default=None)
        if previous is None or previous.date() != stamp.date() or not 0 <= (stamp - previous).total_seconds() <= 300:
            rows = await api.get_pv_history(sn, stamp)
            samples = {}
            for row in rows:
                when = sample_time(row.get("datetimeStr"))
                pv = row.get("pvChannelList") or []
                if when and when.date() == stamp.date() and when <= stamp and len(pv) == 4:
                    samples[when] = [number(channel.get("pvPower")) for channel in pv]
            if not samples:
                return {}
            self.samples = samples
        # For historical rows the SAJ channel list is authoritative. Some
        # flattened pv4Power values repeat PV1 instead of reporting PV4.
        self.samples.setdefault(stamp, [number(inputs[i].get("pvpower")) for i in range(1, 5)])
        points = sorted(self.samples.items())
        return integrate(points)
