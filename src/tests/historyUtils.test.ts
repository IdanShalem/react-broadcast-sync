import {
  MESSAGES_HISTORY_MESSAGE_MAX_BYTES,
  selectMessagesForHistoryResponse,
} from '../utils/historyUtils';
import { BroadcastMessage } from '../types/types';

const makeMessage = (id: string, content: string): BroadcastMessage =>
  ({
    id,
    type: 'chat',
    message: content,
    timestamp: Date.now(),
    source: 'tab-test',
  }) as BroadcastMessage;

describe('selectMessagesForHistoryResponse byte caps', () => {
  it('drops a non-ASCII message whose UTF-8 size exceeds the per-message byte cap', () => {
    // Each Hebrew character is 1 UTF-16 code unit but 2 UTF-8 bytes, so this
    // payload is under the cap by String.length yet over it in real bytes.
    const hebrew = 'א'.repeat(MESSAGES_HISTORY_MESSAGE_MAX_BYTES - 1000);
    const msg = makeMessage('big-hebrew', hebrew);
    expect(JSON.stringify(msg).length).toBeLessThanOrEqual(MESSAGES_HISTORY_MESSAGE_MAX_BYTES);
    expect(selectMessagesForHistoryResponse([msg], [])).toEqual([]);
  });

  it('keeps a non-ASCII message that fits the byte cap', () => {
    const msg = makeMessage('small-hebrew', 'שלום עולם');
    expect(selectMessagesForHistoryResponse([msg], [])).toHaveLength(1);
  });

  it('keeps an ASCII message just under the byte cap', () => {
    const msg = makeMessage('ascii', 'a'.repeat(MESSAGES_HISTORY_MESSAGE_MAX_BYTES - 1000));
    expect(selectMessagesForHistoryResponse([msg], [])).toHaveLength(1);
  });
});
