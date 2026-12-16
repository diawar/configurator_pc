from unittest import TestCase

from app.customer_wishes import dialogue_record, visible_snapshot


class PreferenceTests(TestCase):
    def test_access_and_edit(self):
        request = {'conversation': [{'role': 'user', 'text': 'Без подсветки', 'secret': 'omit'}]}
        output = {'payload': {'wishAudit': {'composition': [['3', 2]]}}}
        record = dialogue_record(request, output)
        self.assertNotIn('secret', record['preferences']['turns'][0])
        snapshot = {'tracking': {'step': 'submitted', **record}, 'parts': [{'skuOver': '3', 'quantity': 2}]}
        self.assertEqual(visible_snapshot(snapshot)['tracking'], {'step': 'submitted'})
        self.assertFalse(visible_snapshot(snapshot, allow_dialogue=True)['tracking']['preferences']['changed'])
        snapshot['parts'][0]['quantity'] = 1
        self.assertTrue(visible_snapshot(snapshot, allow_dialogue=True)['tracking']['preferences']['changed'])

    def test_selected_replacement_in_second_group_is_not_a_manual_change(self):
        audit = {'composition': [['1', 1]], 'groups': [
            {'cases': [{'composition': [['1', 1]]}]},
            {'cases': [{'composition': [['2', 1]]}, {'composition': [['3', 2]]}]}]}
        snapshot = {'tracking': {'preferences': {'audit': audit}}, 'parts': [{'skuOver': '3', 'quantity': 2}]}
        self.assertFalse(visible_snapshot(snapshot, allow_dialogue=True)['tracking']['preferences']['changed'])

    def test_failure_and_old_orders(self):
        self.assertEqual(dialogue_record({}, None), {})
        self.assertEqual(visible_snapshot({}), {})
        result = dialogue_record({'conversation': [{'role': 'user', 'text': 'Тихий ПК'}]}, None)
        self.assertEqual(result['preferences']['turns'][0]['text'], 'Тихий ПК')
