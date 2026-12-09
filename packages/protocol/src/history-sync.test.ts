import { describe, expect, it } from 'vitest';
import { describeHistory, hash53, parseHave, seqDigests, syncPlan } from './history-sync';

const ev = (seq: number, text: string) => ({ seq, kind: 'assistant_msg', text });

describe('history sync', () => {
  it('hashes the same on both sides and round-trips the description', () => {
    expect(hash53('abc')).toBe(hash53('abc'));
    expect(hash53('abc')).not.toBe(hash53('abd'));
    const events = [ev(1, 'a'), ev(2, 'b'), ev(2, 'b2'), ev(5, 'c')];
    const held = parseHave(describeHistory(events));
    expect([...held.keys()]).toEqual([1, 2, 5]);
    expect(held).toEqual(seqDigests(events));
    expect(parseHave('x,3.,4.ABC,5.zz,')).toEqual(new Map([[5, 'zz']]));
  });

  it('sends only what changed after the overlap', () => {
    const phone = [ev(10, 'a'), ev(11, 'b'), ev(12, 'working…')];
    const mac = [ev(10, 'a'), ev(11, 'b'), ev(12, 'done'), ev(13, 'new')];
    expect(syncPlan(parseHave(describeHistory(phone)), seqDigests(mac))).toEqual({ from: 12 });
  });

  it('says nothing changed when the copy is current', () => {
    const events = [ev(10, 'a'), ev(11, 'b'), ev(12, 'c')];
    expect(syncPlan(parseHave(describeHistory(events)), seqDigests(events))).toEqual({ from: 13 });
  });

  it('ignores a cut first seq and keeps older pages the phone loaded', () => {
    const phone = [ev(3, 'old'), ev(10, 'a'), ev(10, 'a2'), ev(11, 'b')];
    const mac = [ev(10, 'a2'), ev(11, 'b'), ev(12, 'c')];
    expect(syncPlan(parseHave(describeHistory(phone)), seqDigests(mac))).toEqual({ from: 12 });
  });

  it('resets a copy that does not reach the window', () => {
    const phone = [ev(1, 'a'), ev(2, 'b')];
    const mac = [ev(40, 'x'), ev(41, 'y'), ev(42, 'z')];
    expect(syncPlan(parseHave(describeHistory(phone)), seqDigests(mac))).toBe('reset');
    expect(syncPlan(new Map(), seqDigests(mac))).toBe('reset');
  });

  it('drops events the Mac no longer has', () => {
    const phone = [ev(10, 'a'), ev(11, 'b'), ev(12, 'c'), ev(13, 'd')];
    const mac = [ev(10, 'a'), ev(11, 'b'), ev(13, 'd')];
    expect(syncPlan(parseHave(describeHistory(phone)), seqDigests(mac))).toEqual({ from: 12 });
  });
});
