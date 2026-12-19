/** One Sessions row: bold project + time, status dot + one-line summary (design v2-01, left phone). */
import { memo } from 'react';
import { formatRelative, ListRow } from '@/core/ui';
import { layout } from '@/shared/tokens';
import type { PendingPermission, SessionSummary } from '../types';
import { rowStatus, rowSummary, statusWord } from './model';

export interface SessionRowProps {
  session: SessionSummary;
  permission?: PendingPermission;
  now: number;
  onOpen: (id: string) => void;
  separator?: boolean;
}

export const SessionRow = memo(function SessionRow({ session, permission, now, onOpen, separator = true }: SessionRowProps) {
  const status = rowStatus(session, permission);
  const summary = rowSummary(session, permission);
  const when = formatRelative(session.updatedAt, now);
  return (
    <ListRow
      title={session.project}
      meta={when}
      status={status}
      subtitle={summary}
      separator={separator}
      separatorInsetRight={layout.side}
      onPress={() => onOpen(session.id)}
      accessibilityLabel={[session.project, statusWord(status), when, summary].filter(Boolean).join(', ')}
      accessibilityHint="Opens the chat"
      testID={`session-row-${session.id}`}
    />
  );
});
