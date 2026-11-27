"""Authenticated historical readings for the solar dashboard."""
from __future__ import annotations

import asyncio
from time import monotonic
from datetime import date, datetime, time

from aiohttp import ClientError
try:
    import probatio as schema
except ImportError:  # Home Assistant versions using the voluptuous websocket schema.
    import voluptuous as schema

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .api import SAJApiError
from .const import DOMAIN
from .pv import integrate, number, sample_time


def compact_day(rows: list[dict], day: date) -> dict:
    """Project only electrical readings; keep missing values and skip duplicate times."""
    by_time = {}
    for row in rows:
        stamp = sample_time(row.get("datetimeStr"))
        if not stamp or stamp.date() != day:
            continue
        channels = row.get("pvChannelList") or []
        inputs = []
        for i in range(4):
            pv = channels[i] if i < len(channels) and isinstance(channels[i], dict) else {}
            inputs.append([number(pv.get(key)) for key in ("pvPower", "pvVolt", "pvCurr")])
        by_time[stamp] = {"time": stamp.strftime("%H:%M:%S"), "output": number(row.get("pac")),
                          "energy": number(row.get("todayPVEnergy")), "inputs": inputs}
    times = sorted(by_time)
    estimates = integrate([(stamp, [pv[0] for pv in by_time[stamp]["inputs"]]) for stamp in times])
    return {"day": day.isoformat(), "samples": [by_time[stamp] for stamp in times],
            "energy": by_time[times[-1]]["energy"] if times else None,
            "estimates": [estimates.get(i) for i in range(1, 5)]}


def day_key(entry_id: str, registry_id: str, day: date) -> str:
    return f"{DOMAIN}.day.{entry_id}.{registry_id}.{day.isoformat()}"


def closings_key(entry_id: str) -> str:
    return f"{DOMAIN}.closings.{entry_id}"


def resolve(hass, connection, msg, suffix):
    registry = er.async_get(hass)
    item = registry.async_get(msg["entity_id"])
    if not (item and item.platform == DOMAIN and item.unique_id.endswith(suffix)
            and connection.user.permissions.check_entity(item.entity_id, POLICY_READ)):
        connection.send_error(msg["id"], "not_allowed", "Entidade sem acesso.")
        return None
    coordinator = hass.data.get(DOMAIN, {}).get(item.config_entry_id)
    if not coordinator:
        connection.send_error(msg["id"], "not_ready", "Integração SAJ indisponível.")
        return None
    return coordinator, item


@websocket_api.websocket_command({
    schema.Required("type"): "saj_iop/closings",
    schema.Required("entity_id"): str,
})
@websocket_api.async_response
async def ws_closings(hass, connection, msg):
    resolved = resolve(hass, connection, msg, "_plant_today_energy")
    if not resolved:
        return
    coordinator, item = resolved
    archive = await Store(hass, 1, closings_key(item.config_entry_id)).async_load() or {}
    month = dt_util.now().strftime("%Y-%m")
    async with coordinator.history_lock:
        cached = coordinator.history_month_cache
        if not cached or cached[0] != month or monotonic() - cached[1] >= 300:
            try:
                plants = await coordinator.api.get_plant_list()
                plant = next((p for p in plants if p.get("plantUid") == coordinator.plant_uid), {})
                cached = (month, monotonic(), number(plant.get("monthEnergy")))
                coordinator.history_month_cache = cached
            except (SAJApiError, ClientError, asyncio.TimeoutError):
                cached = None
    connection.send_result(msg["id"], {"days": archive, "month": month,
                                       "month_kwh": cached[2] if cached else None})


@websocket_api.websocket_command({
    schema.Required("type"): "saj_iop/day_detail",
    schema.Required("entity_id"): str,
    schema.Required("day"): str,
})
@websocket_api.async_response
async def ws_day(hass, connection, msg):
    resolved = resolve(hass, connection, msg, "_power_now")
    if not resolved:
        return
    coordinator, item = resolved
    sn = item.unique_id.removesuffix("_power_now")
    registry = er.async_get(hass)
    # A request for one power entity also returns its four inputs and daily meter.
    for suffix in ("today_energy", *(f"pv{i}_power" for i in range(1, 5))):
        entity_id = registry.async_get_entity_id("sensor", DOMAIN, f"{sn}_{suffix}")
        if not entity_id or not connection.user.permissions.check_entity(entity_id, POLICY_READ):
            connection.send_error(msg["id"], "not_allowed", "Acesso aos sensores do inversor necessário.")
            return
    today = dt_util.now().date()
    try:
        day = date.fromisoformat(msg["day"])
        if day > today or day.isoformat() != msg["day"]:
            raise ValueError
    except ValueError:
        connection.send_error(msg["id"], "invalid_date", "Escolha uma data até hoje.")
        return
    store = Store(hass, 1, day_key(item.config_entry_id, item.id, day),
                  private=True, atomic_writes=True)
    try:
        async with coordinator.history_lock:
            result = await store.async_load() if day < today else None
            if result is None:
                cutoff = datetime.combine(day, time(23, 59, 59))
                raw = await coordinator.api.get_pv_history(sn, cutoff)
                result = compact_day(raw, day)
                if day < today and result["samples"]:
                    await store.async_save(result)
    except (SAJApiError, ClientError, asyncio.TimeoutError, OSError):
        connection.send_error(msg["id"], "history_unavailable", "Consulta à SAJ indisponível.")
        return
    connection.send_result(msg["id"], result)
