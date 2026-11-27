"""Run with Home Assistant dependencies installed; never touches a live hass."""
from datetime import date
import importlib
import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import AsyncMock, Mock, patch


@unittest.skipUnless(importlib.util.find_spec("homeassistant"), "Requires Home Assistant runtime")
class HomeAssistantContractTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        package = types.ModuleType("saj_runtime_test")
        package.__path__ = [str(Path(__file__).resolve().parents[1] / "custom_components/saj_iop")]
        sys.modules[package.__name__] = package
        cls.coordinator_module = importlib.import_module("saj_runtime_test.coordinator")
        cls.sensor_module = importlib.import_module("saj_runtime_test.sensor")
        cls.api_module = importlib.import_module("saj_runtime_test.api")

    def test_archived_day_order_gaps_and_channel_identity(self):
        history = importlib.import_module("saj_runtime_test.history")
        def row(t, value):
            return {"datetimeStr": "2026-11-01 " + t, "pac": 320, "todayPVEnergy": value,
                    "pv4Power": 1, "pvChannelList": [{"pvPower": w} for w in (10, 20, None, 80)]}
        first = row("05:05:00", 0)
        rows = [row("05:20:00", 1.2), first, row("05:10:00", 0.8), first,
                {"datetimeStr": "2026-10-31 17:00:00", "todayPVEnergy": 99}]
        result = history.compact_day(rows, date(2026, 11, 1))
        self.assertEqual(len(result["samples"]), 3)
        self.assertEqual(result["energy"], 1.2)
        self.assertEqual(result["samples"][0]["inputs"][3], [80.0, None, None])
        self.assertIsNone(result["estimates"][2])
        self.assertEqual(result["estimates"][3], {"day_kwh": 0.00667, "partial": True})
        self.assertIsNone(history.compact_day([], date(2026, 11, 1))["energy"])

    def test_history_is_bound_to_authorized_saj_entity(self):
        history = importlib.import_module("saj_runtime_test.history")
        item = Mock(platform="saj_iop", unique_id="a_power_now", config_entry_id="entry")
        hass = Mock(data={"saj_iop": {"entry": object()}})
        conn = Mock()
        msg = {"id": 1, "entity_id": "sensor.example"}
        with patch.object(history.er, "async_get") as reg:
            reg.return_value.async_get.return_value = item
            conn.user.permissions.check_entity.return_value = False
            self.assertIsNone(history.resolve(hass, conn, msg, "_power_now"))
            conn.user.permissions.check_entity.return_value = True
            self.assertIsNotNone(history.resolve(hass, conn, msg, "_power_now"))
            item.platform = "other"
            self.assertIsNone(history.resolve(hass, conn, msg, "_power_now"))

    def coordinator(self):
        coordinator = object.__new__(self.coordinator_module.SAJDataUpdateCoordinator)
        coordinator.plant_uid = "same-plant-id"
        coordinator.api = Mock()
        coordinator.api.get_plant_overview = AsyncMock(return_value={"totalEnergy": 12345.67})
        coordinator.api.get_energy_flow = AsyncMock(return_value={"totalPvPower": 1800})
        coordinator.api.get_device_list = AsyncMock(return_value=[
            {"deviceSn": "device-normal", "runningState": 1, "totalEnergy": 4000},
            {"deviceSn": "device-alarm", "runningState": 2, "totalEnergy": 5000},
            {"deviceSn": "device-offline", "runningState": 3, "totalEnergy": 3345.67},
        ])
        coordinator.api.get_device_info = AsyncMock(return_value={
            "deviceStatisticsData": {"powerNow": 900},
        })
        return coordinator

    async def test_startup_with_active_and_hidden_m2(self):
        module = self.coordinator_module
        api = self.coordinator().api
        api.get_device_list.return_value = [
            {"deviceSn": sn, "deviceModel": "M2-2.25K-S4"} for sn in ("active", "hidden")
        ]
        registry = [Mock(unique_id=f"{sn}_power_now", device_id=sn, hidden_by=hidden)
                    for sn, hidden in [("active", None), ("hidden", "user")]]
        entry = Mock(entry_id="entry", data={"plant_uid":"plant","username":"user","password":"pw"})
        with (patch.object(module.er, "async_get"),
              patch.object(module.er, "async_entries_for_config_entry", return_value=registry),
              patch.object(module, "async_get_clientsession"),
              patch.object(module, "SAJApi", return_value=api),
              patch.object(module.DataUpdateCoordinator, "__init__", return_value=None)):
            coordinator = module.SAJDataUpdateCoordinator(Mock(), entry)
            result = await coordinator._async_update_data()
        self.assertIn("panel_energy", result["devices"]["active"])
        self.assertNotIn("panel_energy", result["devices"]["hidden"])

    async def test_coordinator_preserves_devices_and_maps_live_power(self):
        result = await self.coordinator()._async_update_data()
        self.assertEqual(result["overview"], {"totalEnergy": 12345.67, "nowPower": 1800,
                                              "onlineDeviceNum": 2, "totalDeviceNum": 3})
        self.assertEqual(set(result["devices"]), {"device-normal", "device-alarm", "device-offline"})
        self.assertEqual(result["devices"]["device-offline"]["list_data"]["totalEnergy"], 3345.67)

    async def test_failed_detail_does_not_turn_power_into_zero(self):
        coordinator = self.coordinator()
        coordinator.api.get_device_info.side_effect = self.api_module.SAJApiError("temporary failure")
        result = await coordinator._async_update_data()
        detail = result["devices"]["device-normal"]
        power = next(s for s in self.sensor_module.DEVICE_SENSORS if s.key == "power_now")
        self.assertIsNone(power.value_fn(detail["list_data"], detail["detail_data"], {}))
        energy = next(s for s in self.sensor_module.DEVICE_SENSORS if s.key == "total_energy")
        self.assertEqual(energy.value_fn(detail["list_data"], detail["detail_data"], {}), 4000)

    async def test_missing_plant_values_do_not_reset_energy_statistics(self):
        for description in self.sensor_module.PLANT_SENSORS:
            with self.subTest(sensor=description.key):
                self.assertIsNone(description.value_fn({}))

    async def test_device_and_plant_entity_ids_remain_unchanged(self):
        coordinator = Mock(config_entry=None, hass=Mock(), data={})
        for description in self.sensor_module.DEVICE_SENSORS:
            sensor = self.sensor_module.SAJDeviceSensor(coordinator, description, "existing-device")
            self.assertEqual(sensor.unique_id, f"existing-device_{description.key}")
        for description in self.sensor_module.PLANT_SENSORS:
            sensor = self.sensor_module.SAJPlantSensor(coordinator, description, "existing-plant", "Plant")
            self.assertEqual(sensor.unique_id, f"existing-plant_{description.key}")


if __name__ == "__main__":
    unittest.main()
