import { homiioCases } from '../homiioCases';
import { vibbrEvents } from '../vibbrEvents';

const mockCases = jest.fn();
const mockEvents = jest.fn();
const mockHomiioClient = jest.fn(() => ({ getPublicCases: mockCases }));
const mockVibbrClient = jest.fn(() => ({ getEventCards: mockEvents }));

jest.mock('@oxy.so/homiio-sdk/client', () => ({ HomiioClient: mockHomiioClient }));
jest.mock('@vibbr.co/sdk', () => ({ VibbrClient: mockVibbrClient }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it.each([
  [
    'Homiio',
    homiioCases,
    mockHomiioClient,
    mockCases,
    { items: [{ id: 'second' }], unavailableIds: [] },
  ],
  ['Vibbr', vibbrEvents, mockVibbrClient, mockEvents, [{ id: 'second' }]],
] as const)(
  'lazily reuses the %s client while isolating each visible batch',
  async (_, store, create, load, response) => {
    expect(create).not.toHaveBeenCalled();
    load.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(response);
    const leave = store.subscribe('first', jest.fn());
    await jest.advanceTimersByTimeAsync(16);
    expect(create).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(
      ['first'],
      expect.objectContaining({ signal: expect.anything() }),
    );
    const firstSignal = load.mock.calls[0][1].signal;
    expect(firstSignal.aborted).toBe(false);
    leave();
    expect(firstSignal.aborted).toBe(true);

    const leaveSecond = store.subscribe('second', jest.fn());
    await jest.advanceTimersByTimeAsync(16);
    expect(create).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls[1][1].signal.aborted).toBe(false);
    expect(store.getSnapshot('second')).toEqual({ status: 'ready', value: { id: 'second' } });
    leaveSecond();
  },
);
