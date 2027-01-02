import { Suspense } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DatePicker, TimeField } from '../CalendarFields.web';
import { RadioGroup } from '../RadioGroup.web';
import { withCalendar, withChoices } from '../formChunks.web';

const mockDates = jest.fn();
const mockRadio = jest.fn();
jest.mock('@oxy.so/bloom/date-picker', () => {
  mockDates();
  return { DatePicker: 'Day', TimeField: 'Time' };
});
jest.mock('@oxy.so/bloom/radio', () => {
  mockRadio();
  return { RadioGroup: 'Options' };
});

it('loads controls alongside each screen once and mounts complete fields without hiding the form', async () => {
  expect(mockDates).not.toHaveBeenCalled();
  expect(mockRadio).not.toHaveBeenCalled();
  let finish!: (screen: string) => void;
  const waiting = withCalendar(
    new Promise<string>((resolve) => {
      finish = resolve;
    }),
  );
  const other = withCalendar(Promise.resolve('event'));
  await expect(other).resolves.toBe('event');
  expect(mockDates).toHaveBeenCalledTimes(1);
  expect(mockRadio).not.toHaveBeenCalled();
  finish('schedule');
  await expect(waiting).resolves.toBe('schedule');
  const failed = new Error('unable to load the choice controls');
  mockRadio.mockImplementationOnce(() => {
    throw failed;
  });
  await expect(withChoices(Promise.resolve('appeal'))).rejects.toBe(failed);
  await expect(withChoices(Promise.resolve('playlist'))).resolves.toBe('playlist');
  expect(mockRadio).toHaveBeenCalledTimes(2);
  const change = jest.fn();
  let tree!: ReactTestRenderer;
  const fallback = jest.fn(() => null);
  const Pending = fallback;
  act(() => {
    tree = create(
      <Suspense fallback={<Pending />}>
        <DatePicker testID="date" onChange={change} />
        <TimeField value={null} testID="time" onChange={change} />
        <RadioGroup
          testID="visibility"
          label="Visibility"
          value="private"
          onValueChange={change}
          options={[
            { value: 'private', label: 'Private' },
            { value: 'public', label: 'Public' },
          ]}
        />
      </Suspense>,
    );
  });
  expect(fallback).not.toHaveBeenCalled();
  const field = (type: string) => tree.root.find((node) => String(node.type) === type).props;
  expect(field('Day')).toMatchObject({ testID: 'date', onChange: change });
  expect(field('Time')).toMatchObject({ testID: 'time', onChange: change });
  expect(field('Options')).toMatchObject({ label: 'Visibility', value: 'private' });
  field('Options').onValueChange('public');
  expect(change).toHaveBeenCalledWith('public');
  act(() => tree.unmount());
  const error = new Error('unable to load the editor');
  await expect(withCalendar(Promise.reject(error))).rejects.toBe(error);
});
