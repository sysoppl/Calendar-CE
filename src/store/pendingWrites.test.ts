import { beforeEach, describe, expect, it } from 'vitest';
import { beginWrite, trackWrite, tracked, usePendingWrites, writesUnderWay } from './pendingWrites';

const count = () => usePendingWrites.getState().count;

beforeEach(() => usePendingWrites.setState({ count: 0 }, true));

describe('writes under way', () => {
  it('are counted from their start until they settle, rejected ones too', async () => {
    let finish!: () => void;
    const first = trackWrite(() => new Promise<void>((resolve) => (finish = resolve)));
    const second = trackWrite(async () => {
      throw new Error('Refused');
    });
    expect(count()).toBe(2);
    expect(writesUnderWay()).toBe(true);
    await expect(second).rejects.toThrow('Refused');
    expect(count()).toBe(1);
    finish();
    await first;
    expect(count()).toBe(0);
    expect(writesUnderWay()).toBe(false);
  });

  it('end once however often their end is called', () => {
    const end = beginWrite();
    const other = beginWrite();
    end();
    end();
    expect(count()).toBe(1);
    other();
    expect(count()).toBe(0);
  });

  it('count every call of a tracked action, with its arguments and answer as they are', async () => {
    const add = tracked(async (a: number, b: number) => {
      expect(count()).toBe(1);
      return a + b;
    });
    await expect(add(2, 3)).resolves.toBe(5);
    expect(count()).toBe(0);
  });
});
