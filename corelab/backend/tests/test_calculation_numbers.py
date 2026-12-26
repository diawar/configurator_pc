from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from app.calculation_tracking import AUTOMATIC_CALCULATION, record_calculation


@patch('app.calculation_tracking.calculation_key', return_value='a' * 64)
class CalculationNumberTests(TestCase):
    def test_retry_and_result_do_not_allocate_more_numbers(self, _key):
        row = SimpleNamespace(organization_id=2, snapshot={}, consent_version=AUTOMATIC_CALCULATION, status='build_running')
        db = Mock()
        db.scalar.side_effect = [None, row, row, row, row, row, row]
        request = {'calculationAttempt': 1}
        record_calculation(db, 1, request, 'start')
        record_calculation(db, 1, request, 'result', output={'status': 503})
        self.assertEqual(row.status, 'build_error')
        request['calculationAttempt'] = 2
        result = {'status': 200, 'payload': {'build': {'total': 100000, 'parts': [{'skuOver': '1'}]}}}
        for event in ['start', 'start', 'result', 'result']:
            record_calculation(db, 1, request, event, output=result)
        self.assertEqual(row.status, 'build_ready')
        db.execute.assert_called_once()
        self.assertIn('ON CONFLICT', str(db.execute.call_args.args[0]))

    def test_missing_start_still_allows_result(self, _key):
        row = SimpleNamespace(organization_id=2, snapshot={}, consent_version=AUTOMATIC_CALCULATION, status='build_running')
        db = Mock()
        db.scalar.side_effect = [None, row]
        record_calculation(db, 1, {'calculationAttempt': 1}, 'result', output={'status': 503})
        db.execute.assert_called_once()
        self.assertEqual(row.status, 'build_error')
