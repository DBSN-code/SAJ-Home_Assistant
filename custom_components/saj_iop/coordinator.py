"""DataUpdateCoordinator for SAJ IOP Solar."""
from __future__ import annotations

import asyncio
from datetime import timedelta
import logging
from typing import Any

from aiohttp import ClientError

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_PASSWORD, CONF_USERNAME, CONF_SCAN_INTERVAL
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .pv import PanelDay
from .api import SAJApi, SAJApiError, SAJAuthError
from .const import DOMAIN, CONF_PLANT_UID, DEFAULT_SCAN_INTERVAL

_LOGGER = logging.getLogger(__name__)


class SAJDataUpdateCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Coordinator to fetch data from SAJ IOP API."""

    config_entry: ConfigEntry

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Initialize the coordinator."""
        self.history_month_cache = None
        self.history_lock = asyncio.Lock()
        self._panel_days: dict[str, PanelDay] = {}
        existing = er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id)
        visible_devices = {item.device_id for item in existing if item.hidden_by is None}
        self._hidden_inverters = {
            item.unique_id.removesuffix("_power_now") for item in existing
            if item.unique_id.endswith("_power_now") and item.device_id not in visible_devices
        }
        self.plant_uid: str = entry.data[CONF_PLANT_UID]
        scan_interval = entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL)

        session = async_get_clientsession(hass)
        self.api = SAJApi(
            username=entry.data[CONF_USERNAME],
            password=entry.data[CONF_PASSWORD],
            session=session,
        )

        super().__init__(
            hass,
            _LOGGER,
            name=DOMAIN,
            update_interval=timedelta(seconds=scan_interval),
            config_entry=entry,
        )

    def monitors_inputs(self, sn: str, device: dict) -> bool:
        """Keep instruments intentionally hidden as a group out of new PV discovery."""
        return (str(device.get("deviceModel", "")).upper().startswith("M2")
                and sn not in self._hidden_inverters)

    async def _async_update_data(self) -> dict[str, Any]:
        """Fetch data from SAJ API."""
        try:
            # Fetch plant overview
            overview = await self.api.get_plant_overview(self.plant_uid)

            # Fetch energy flow
            energy_flow = await self.api.get_energy_flow(self.plant_uid)

            # Fetch device list with basic data
            devices = await self.api.get_device_list(self.plant_uid)

            # The v2 plant endpoints split energy statistics and live power.
            # Keep the established sensor keys and device identities.
            overview.update({
                "nowPower": energy_flow.get("totalPvPower"),
                "onlineDeviceNum": sum(
                    device.get("runningState") in (1, 2) for device in devices
                ),
                "totalDeviceNum": len(devices),
            })

            # Fetch detailed info for each device
            device_details: dict[str, dict[str, Any]] = {}
            for device in devices:
                sn = device.get("deviceSn", "")
                if sn:
                    try:
                        detail = await self.api.get_device_info(sn)
                        device_details[sn] = {
                            "list_data": device,
                            "detail_data": detail,
                        }
                        if self.monitors_inputs(sn, device):
                            stats = detail.get("deviceStatisticsData") or {}
                            if sn not in self._panel_days:
                                self._panel_days[sn] = PanelDay()
                            try:
                                device_details[sn]["panel_energy"] = await self._panel_days[sn].update(
                                    self.api, sn, stats
                                )
                            except (SAJApiError, TimeoutError, ValueError, TypeError, KeyError, ClientError) as err:
                                _LOGGER.warning("Daily PV estimates unavailable (%s)", type(err).__name__)
                    except SAJApiError as err:
                        _LOGGER.warning(
                            "Failed to get details for device %s: %s", sn, err
                        )
                        device_details[sn] = {
                            "list_data": device,
                            "detail_data": {},
                        }

            return {
                "overview": overview,
                "energy_flow": energy_flow,
                "devices": device_details,
            }

        except SAJAuthError as err:
            raise UpdateFailed(f"Authentication failed: {err}") from err
        except SAJApiError as err:
            raise UpdateFailed(f"Error communicating with SAJ API: {err}") from err
        except Exception as err:
            raise UpdateFailed(f"Unexpected error: {err}") from err
