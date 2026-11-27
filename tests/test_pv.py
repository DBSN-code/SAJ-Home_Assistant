"""Regression coverage for SAJ M2 daily input energy."""
import asyncio
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest import TestCase
from unittest.mock import AsyncMock

spec = spec_from_file_location("pv", Path(__file__).resolve().parents[1] / "custom_components/saj_iop/pv.py")
pv = module_from_spec(spec)
spec.loader.exec_module(pv)


class PanelDayTests(TestCase):
    def test_identity_repeats_gaps_and_rollover(self):
        def stats(stamp, watts):
            return {"dataTime": stamp, "pvList": [
                {"pvNo": index, "pvpower": watts[index-1]} for index in (4, 2, 1, 3)
            ]}

        day = pv.PanelDay()
        api = AsyncMock()
        api.get_pv_history.return_value = [
            {"datetimeStr": "2026-11-27 05:00:00", "pvChannelList": [{"pvPower": 0}]*4},
            {"datetimeStr": "2026-11-27 05:05:00", "pv4Power": 120,
             "pvChannelList": [{"pvPower": p} for p in (120, 60, 30, 12)]},
        ]
        sample = stats("27/11/2026 05:05:00", [120, 60, 30, 12])
        read = lambda value: asyncio.run(day.update(api, "sn", value))
        self.assertEqual(read(sample)[4], {"day_kwh": 0.0005, "partial": False})
        self.assertEqual(read(sample)[1]["day_kwh"], 0.005)
        self.assertEqual(read(stats("27/11/2026 05:10:00", [120,60,30,12]))[1]["day_kwh"], 0.015)
        api.get_pv_history.assert_awaited_once()
        self.assertTrue(read(stats("27/11/2026 05:25:00", [120,60,30,12]))[1]["partial"])
        api.get_pv_history.return_value = []
        self.assertEqual(read(stats("28/11/2026 05:00:00", [0]*4)), {})

    def test_missing_values(self):
        self.assertIsNone(pv.number("N/A"))
        self.assertIsNone(pv.number("nan"))
        self.assertEqual(pv.number("0.00"), 0)
        self.assertEqual(pv.channels({"pvList": None}), {})
