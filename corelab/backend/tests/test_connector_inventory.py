import pytest

from app.connector_inventory import normalize_connector_inventory
from app.property_engine import RuleDefinition, normalize


@pytest.mark.parametrize('code,value,kind,count', [
    ('motherboard_cpu_power_connectors', ['1 x CPU 8-pin'], 'cpu_8', 1),
    ('psu_cpu_connectors', ['2 x CPU 4+4-pin'], 'cpu_4plus4', 2),
    ('gpu_power_connectors', ['1 x 8-pin'], 'pcie_8', 1),
    ('psu_pcie_connectors', ['2 x 6+2-pin'], 'pcie_8', 2),
    ('motherboard_internal_usb_headers', ['1 x USB 5Gb/s 19-pin'], 'usb3_19pin', 1),
    ('motherboard_internal_usb_headers', ['1 x USB 5 Gbps 19-pin'], 'usb3_19pin', 1),
    ('motherboard_internal_usb_headers', ['1 x USB 5 Gbit/s 19-pin'], 'usb3_19pin', 1),
    ('case_front_usb_headers', ['2 x USB 3.0'], 'usb3_19pin', 1),
    ('case_fan_connector', ['4-pin PWM 0.2 A'], 'fan_pwm_4pin', 1),
])
def test_all_connector_properties_share_the_write_and_feed_format(code, value, kind, count):
    rule = RuleDefinition(code=code, label=code, value_type='list', level='required')
    canonical = normalize(value, rule)
    assert canonical == normalize_connector_inventory(code, value)
    assert canonical[0]['kind'] == kind
    assert canonical[0]['count'] == count
    assert normalize(canonical, rule) == canonical


@pytest.mark.parametrize('code,value', [
    ('case_fan_connector', [{'kind': 'argb_3pin_5v', 'count': 1, 'raw': '3-pin ARGB'}]),
    ('motherboard_cpu_power_connectors', [{'kind': 'cpu_8', 'count': True, 'raw': 'CPU 8-pin'}]),
    ('psu_pcie_connectors', ['none', '1 x 8-pin']),
])
def test_connector_normalization_does_not_invent_voltage_control_or_capacity(code, value):
    with pytest.raises(ValueError):
        normalize(value, RuleDefinition(code=code, label=code, value_type='list', level='required'))


def test_fan_context_distinguishes_standard_dc_motor_and_proprietary_lighting():
    assert normalize_connector_inventory('case_fan_connector', ['3-pin'])[0]['kind'] == 'fan_dc_3pin'
    assert normalize_connector_inventory('case_fan_connector', ['4-pin NZXT RGB'])[0]['kind'] == 'proprietary_nzxt_rgb'
    assert normalize_connector_inventory('motherboard_internal_usb_headers', ['USB internal connector'])[0]['kind'] == 'unresolved'
