/**
 * The chat's approval dock: answers the oldest question of the session through POST /api/claude/permissions/:id,
 * with haptics (success on allow, a firm tap on deny, error on failure) and toasts for what went wrong.
 */
import { useState } from 'react';
import { errorMessage, haptic, toast } from '@/core/ui';
import { useConnection } from '@/shared/events';
import type { PendingPermission } from '../types';
import { ApprovalPanel } from './ApprovalPanel';
import { isGone, type Decision } from './model';
import { useAnswerPermission } from './useAnswerPermission';

export interface ApprovalProps {
  permission: PendingPermission;
  more: number;
  bottomInset: number;
}

export function Approval({ permission, more, bottomInset }: ApprovalProps) {
  const { pcName } = useConnection();
  const answer = useAnswerPermission();
  const [answering, setAnswering] = useState<Decision | null>(null);

  const onAnswer = (decision: Decision) => {
    if (answering) return;
    haptic(decision === 'deny' ? 'medium' : 'light');
    setAnswering(decision);
    // mutateAsync, not mutate's callbacks: a success unmounts this panel, and the feedback must still play.
    answer.mutateAsync({ permission, decision }).then(
      () => {
        setAnswering(null);
        if (decision !== 'deny') haptic('success');
      },
      (err: unknown) => {
        setAnswering(null);
        if (isGone(err)) {
          toast.info('Already answered', 'That question isn’t waiting any more.');
          return;
        }
        haptic('error');
        toast.error(decision === 'deny' ? 'Couldn’t deny it' : 'Couldn’t allow it', errorMessage(err, pcName));
      },
    );
  };

  return <ApprovalPanel permission={permission} more={more} answering={answering} onAnswer={onAnswer} bottomInset={bottomInset} />;
}
